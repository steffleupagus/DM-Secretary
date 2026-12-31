///
/// What Approve, Reject and Undo do on a scene's approval post that has an award file. cmd_EndScene.js sends the clicks here.
/// Works like approval.js and undo.js do for duels: one click at a time, the file read fresh, and the decision saved in it.
///
/// Approving first gives everything: it counts the scene against the daily cap (capTracker.js), on the day the scene was closed, and pays the RPP
/// (payout.js), also for exp that doesn't fit under the cap. Only then does the live bot's code (sendPlayerAwardLog in funcsScene.js) make the exp log
/// post, which gives nothing itself.
/// An approval keeps a rewardStatus record (statusRecordDB.js) while it runs. If it is cut off, the next click on Approve carries on, because nothing is
/// counted or paid twice. Undo takes back the RPP and gives the cap back, and so does rejecting a scene whose approval was cut off.
/// A rejection gives nothing, so it can simply be clicked again.
/// Approving gives nothing yet for an NPC or a Level 20, whose player first chooses who gets the exp. It marks them in the file (reassign) and with a waiting note in the cap record.
/// What the player then chooses, exp or RPP, is given in assignExp.js. Undo takes that back as well, but the choice stays in the file, and approving
/// again gives it again (choices.js). A scene that is approved after the deadline for choosing gives RPP for them at once.
/// The Note button is in notes.js, the same as for duels, and Edit in edit.js. DEV posts also have Day Back, Break and Unknown (in edit.js), for testing.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const Mutex = require('../../../mutexUtils.js');
const SceneUtils = require('../../../funcsScene.js');
const { askRejectionReason } = require('../../approvalPrompts.js');
const { PREFIX, STATUS, THUMB } = require('../../constants.js');
const { createLedger } = require('../../capTracker.js');
const { getNote, placeNote, setNote } = require('../../notes.js');
const { getRppUndoId, payAwardRpp, takeBackDecidedRpp, takeBackNotedRpp } = require('../../payout.js');
const { buildLogRewardsField, deleteMessage, fetchMessage, sendClickReply } = require('../../posts.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const time = require('../../time.js');
const { DEV_ROWS, SCENE_NOTE_BUTTON, getSceneFromAward, placeAssigned } = require('./award.js');
const { calcCappedExp, calcOverCapRpp } = require('./calc.js');
const { getWaitingNote, giveKeptChoices, giveRppToWaiting, isAutomatic, isPastDeadline, isWaiting, needsChoice } = require('./choices.js');
const { buildSceneLogPost } = require('./logPost.js');

/// What the button that decides is called in the file and in a rewardStatus record, and how the post shows the decision
const APPROVE = { id: 'approve', status: STATUS.APPROVED, title: '✅ Scene Approved' };
const REJECT = { id: 'decline', status: STATUS.REJECTED, title: '❌ Scene Rejected' };

/// The post's last field while it waits for a DM. A decision takes its place
const PENDING_FIELD = { name: 'Approval', value: '*Pending*', inline: true };

/// The row that a decided post gets below its own buttons
const SCENE_UNDO_ROW = { type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Primary, emoji: { name: '↩️' }, label: 'Undo', custom_id: 'scene.undo' }] };

/// Tell the clicking DM something, with the scenes' picture
const sendSceneClickReply = (interaction, text) => sendClickReply(interaction, text, THUMB.SCENE);

///
/// Run an action on a post: one click at a time, with its award read fresh. A fault is reported in the debug channel, and the DM told.
/// @interaction: The click, already answered privately (deferReply)
/// @step: What is being done, for the error report
/// @action: Does the work. Gets the award, and gives back what to tell the DM, or nothing if the post says enough
/// @onFault: Optionally, what to tell the DM after a fault, besides that there was one
///
async function runLocked(interaction, step, action, onFault = '')
{
	const { message, client } = interaction;
	if (Mutex.test(message.id))
		return await sendSceneClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		const text = await action(award);
		await (text ? sendSceneClickReply(interaction, text) : interaction.deleteReply());
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step, award });
		await sendSceneClickReply(interaction, `${CLICK_REPLY.COMMON.FAILED}\n${onFault}`);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Approve a scene.
/// Works in five steps: start a rewardStatus record, give the exp and the RPP (giveSceneRewards), send the exp log post, note that post in the record,
/// then save the decision on the approval post and delete the record. Every step can be done again, so a click after a cut-off carries on.
/// @interaction: The click on Approve, already answered privately (deferReply)
///
async function approveScene(interaction)
{
	const { message, user } = interaction;
	await runLocked(interaction, 'approve', async (award) =>
	{
		if (award.status !== STATUS.PENDING)
			return CLICK_REPLY.COMMON.ALREADY_DECIDED('scene');
		const status = StatusRecordDB.awardStatusDB();
		const record = await status.loadStatus(message.id);
		if (record && await finishSceneDecision(interaction, award, record))
			return CLICK_REPLY.SCENE_DECISION.APPROVAL_FINISHED;

		// An approval that carries on is still the first DM's
		const { by, at } = record ?? await status.startStatus({ awardId: message.id, action: APPROVE.id, by: user.id, at: Date.now() });
		const { paid, live } = await giveSceneRewards(message, award);
		// Assign XP finds this post again by the id in the exp log post's footer
		const log = await SceneUtils.sendPlayerAwardLog(interaction, live, message.id, (embed) =>
		{
			// The characters come from the award, because the live bot's code doesn't know about choices that were made before an Undo
			const [withChoices] = buildSceneLogPost({ embeds: [embed] }, paid).embeds;
			return placeCapReset(placeNote(withChoices, award), award);
		});
		await status.updateStatus(message.id, { log: { channel: log.channelId, id: log.id } });
		await saveApproval(message, paid, { by, at, log });
		await deleteSceneStatus(interaction, award);
	}, CLICK_REPLY.SCENE_DECISION.CLICK_APPROVE_AGAIN);
}

/// The RPP that someone gets as soon as a scene is approved: for exp over the daily cap, or an NPC's that needs no choice. @p: A character with what
/// was counted for them (countSceneAgainstCap). Only those who earned exp have a cap
const getRppOnApproval = ({ mult, cap, reward }) => (cap ? calcOverCapRpp(mult, cap) : reward.rpp.calc);

///
/// Give everyone in a scene what they earned: count the exp against the daily caps, then pay the RPP, also for exp over the cap. An NPC or Level 20 whose
/// player still has to choose is only marked as waiting, or gets RPP if the deadline has passed. One with a choice from before an Undo gets that. Doing it again changes nothing and
/// gives the same result, so an approval that was cut off can carry on. Throws if a payment fails.
/// @message: The approval post. Everything is kept under its id
/// → { paid, live }, as for countSceneAgainstCap. Here, paid also has the RPP that was paid (reward.rpp.paid) and who waits for a choice (reassign),
///   and live says that the RPP was paid with isRppPaid
///
async function giveSceneRewards(message, award)
{
	const { paid, live } = await countSceneAgainstCap(message, award);
	const id = { awardId: message.id, type: 'scene', closedAt: award.loggedAt };
	const entries = paid.participants.map(p => ({ user: p.user, char: p.char, amount: getRppOnApproval(p) })).filter(({ amount }) => amount > 0);
	await payAwardRpp({ ...id, entries });

	// A copy all the way down, so that the award itself stays as it is on the post
	const given = structuredClone(paid);
	for (const p of given.participants)
	{
		if (needsChoice(p))
			p.reassign ??= null;
		else if (getRppOnApproval(p) > 0)
			p.reward.rpp.paid = getRppOnApproval(p);
	}
	await giveKeptChoices(message, given);
	if (isPastDeadline(given))
		await giveRppToWaiting(message, given);
	return { paid: given, live: live.map(data => ({ ...data, isRppPaid: true })) };
}

///
/// Count a scene against its characters' daily caps, on the day it was closed, and work out what each one gets. Counting the same scene
/// again changes nothing and gives the same result, so an approval that was cut off can carry on.
/// @message: The approval post. The scene is counted under its id
/// → { paid, live }
///     paid   a copy of the award with the exp that each character gets (reward.xp.applied), and what was counted for it (cap)
///     live   the characters for sendPlayerAwardLog. The ones who earned exp have capped: { xp, total, cap }: what they get, what their day comes
///            to with it, and the most a day can give. It is 0 for a Level 20, whose player chooses first. hasChoice says who has a choice
///
async function countSceneAgainstCap(message, award)
{
	// NPCs, skipped characters and levels 0-2 earn no exp, so they use none of the cap. The exp of a Level 20 is only counted once it was chosen for
	const earners = award.participants.filter(p => p.reward.xp.calc > 0 && !needsChoice(p));
	const entries = earners.map(({ user, char, mult }) => ({ user, char, earned: mult }));
	const counted = await createLedger().countAwardAgainstCap({ awardId: message.id, type: 'scene', closedAt: award.loggedAt, entries });

	const capped = new Map(earners.map((p, i) => [p, calcCappedExp(p.level, p.reward.xp.calc, p.mult, counted[i])]));
	const caps = new Map(earners.map((p, i) => [p, { cap: counted[i] }]));

	const participants = award.participants.map(p =>
		({ ...p, ...caps.get(p), reward: { ...p.reward, xp: { ...p.reward.xp, applied: capped.get(p)?.xp ?? 0 } } }));
	const live = getSceneFromAward(award).map((data, i) =>
	{
		const p = award.participants[i], hasChoice = needsChoice(p);
		// Without capped, the live bot's code would count the exp of a Level 20 in the old daily cap
		return { ...data, hasChoice, capped: hasChoice && p.level > 0 ? { xp: 0, total: 0, cap: 0 } : capped.get(p) };
	});
	return { paid: { ...award, participants }, live };
}

///
/// Take back what a scene gave: the RPP and the daily cap it used, also for what players chose. Does nothing if nothing was given.
/// @by: The DM who clicked
///
async function takeBackSceneRewards(message, award, by)
{
	const awardId = message.id, users = award.participants.map(p => p.user);
	// The RPP goes first, because the notes of its payments go with the cap
	if (award.decision)
	{
		// The notes say what was paid last. The file can be behind, if the bot was cut off while a choice was given or changed. But the notes are cleared
		// after a while, and then only the file has it
		const noted = await createLedger().getRppPaid({ awardId, users, withTakenBack: true });
		const isNoted = (p) => noted.some(note => note.user === p.user && note.char === p.char);
		const inFile = award.participants.filter(p => p.reward.rpp.paid > 0 && !isNoted(p)).map(({ user, char, reward }) => ({ user, char, amount: reward.rpp.paid }));
		await takeBackDecidedRpp({ awardId, by, decidedAt: award.decision.at, entries: [...noted, ...inFile] });
	}
	else	// An approval that was cut off isn't in the file yet, so only the notes say what was paid
		await takeBackNotedRpp({ awardId, type: 'scene', closedAt: award.loggedAt, users });
	await createLedger().refundAwardCap({ awardId, users });
}

///
/// Finish an approval that was cut off after its exp log post was sent: everything was given by then, so only the approval post is left.
/// @record: Its rewardStatus record
/// → whether it was finished. false if there is no exp log post, so that something may not have been given yet
///
async function finishSceneDecision(interaction, award, { by, at, log: where })
{
	const log = where ? await fetchMessage(interaction.client, where) : null;
	if (!log)
		return false;
	// Given already, so this only works out the amounts again, for the file
	const { paid } = await giveSceneRewards(interaction.message, award);
	// The deadline may have passed since it was sent, and then it still says that someone waits
	if (paid.participants.some(isAutomatic))
		await log.edit(buildSceneLogPost(log, paid));
	await saveApproval(interaction.message, paid, { by, at, log });
	await deleteSceneStatus(interaction, award);
	return true;
}

///
/// Reject a scene. The DM is asked how to explain it before the post is locked, so a pop-up left open holds up nobody. A typed reason
/// is saved as the award's note, as for duels, and stays there when the rejection is undone, so that the pop-up starts with it.
/// @interaction: The click on Reject, already answered privately (deferReply)
///
async function rejectScene(interaction)
{
	const { message, user } = interaction;
	// Don't let a DM type a reason for a scene that is decided already, or being decided
	let isWaiting = false, note = null;
	await runLocked(interaction, 'reject', async (award) =>
	{
		isWaiting = award.status === STATUS.PENDING;
		note = getNote(award) ?? null;
		return isWaiting ? 'One moment…' : CLICK_REPLY.COMMON.ALREADY_DECIDED('scene');
	});
	if (!isWaiting)
		return;
	const answer = await askRejectionReason(interaction, 'scene', note?.text ?? null);
	if (!answer)
		return await sendSceneClickReply(interaction, CLICK_REPLY.COMMON.NOTHING_REJECTED);

	// A typed reason that isn't used is given back, so it isn't lost
	const giveBack = answer.reason ? `\n${CLICK_REPLY.COMMON.RETURN_TYPED_TEXT('reason', answer.reason)}` : '';
	await runLocked(interaction, 'reject', async (award) =>
	{
		if (award.status !== STATUS.PENDING)
			return `${CLICK_REPLY.COMMON.ALREADY_DECIDED('scene')}\n${giveBack}`;
		// An approval that was cut off, but had given everything, is finished instead. Any other may be rejected
		const record = await StatusRecordDB.awardStatusDB().loadStatus(message.id);
		if (record && await finishSceneDecision(interaction, award, record))
			return `${CLICK_REPLY.SCENE_DECISION.APPROVAL_FINISHED}\n${giveBack}`;

		// The typed reason replaces the note, which must still be the one the pop-up showed. Otherwise it would be lost unseen
		if (answer.reason && getNote(award)?.at !== note?.at)
			return `${CLICK_REPLY.COMMON.NOTE_CHANGED('Reject')}\n${giveBack}`;

		// One that was cut off without an exp log post may have given something already
		if (record)
			await takeBackSceneRewards(message, award, user.id);
		const at = Date.now();
		if (answer.reason)
			setNote(award, { user: user.id, text: answer.reason, at });
		const log = answer.silent ? null
			: await SceneUtils.sendPlayerAwardLog(interaction, getSceneFromAward(award), null, (embed) => placeNote(embed, award));
		await saveSceneDecisionToPost(message, award, REJECT, { by: user.id, at, log });
		if (record)
			await deleteSceneStatus(interaction, award);
	}, giveBack);
}

///
/// The Undo button. Take a decision back: delete its exp log post, take back the RPP that was paid, free the daily cap the scene used, and put the
/// approval post back as it was, waiting for a DM. The exp log post goes first, so that no player can choose anything on
/// it while the rest is taken back, also not if the Undo is cut off. The file is saved once, at the end. Every step does nothing the second time,
/// so Undo can be clicked again after a fault.
/// @interaction: The click on Undo, already answered privately (deferReply)
///
async function undoScene(interaction)
{
	const { message, client, user } = interaction;
	await runLocked(interaction, 'undo', async (award) =>
	{
		if (award.status === STATUS.PENDING)
			return CLICK_REPLY.SCENE_DECISION.NOT_DECIDED;

		// One left over from the approval would keep the scene from being approved again
		const status = StatusRecordDB.awardStatusDB();
		await status.deleteStatus(message.id);
		if (award.decision.log)
		{
			await deleteMessage(client, award.decision.log);
			// Assign XP keeps one for the exp log post of an older scene, which nobody can click any more
			await status.deleteStatus(award.decision.log.id);
		}
		await takeBackSceneRewards(message, award, user.id);
		award.status = STATUS.PENDING;
		delete award.decision;
		for (const p of award.participants)
		{
			delete p.cap;
			// A choice stays, but not what it gave. Approving again works that out
			if (isWaiting(p))
				delete p.reassign;
			for (const amount of p.reassign ? ['mult', 'xp', 'cap'] : [])
				delete p.reassign[amount];
			delete p.reward.xp.applied;
			delete p.reward.rpp.paid;
		}
		await saveAwardToPost(message, award, buildSceneApprovalPost(message, award, PENDING_FIELD, [buildSceneButtons(message, false), ...DEV_ROWS]));
		// The file is saved, so the list of whose RPP was taken back isn't needed any more
		await deleteSceneStatus(interaction, award, getRppUndoId(message.id));
	}, CLICK_REPLY.COMMON.CLICK_UNDO_AGAIN);
}

///
/// DEV only (cmd_EndScene.js checks): move a waiting scene's close time in its file back one day, so that it counts on the day before.
/// Approving it then works as a late approval does. Each click goes back another day.
/// @interaction: The click on Day Back, already answered privately (deferReply)
///
async function backdateScene(interaction)
{
	const { message } = interaction;
	await runLocked(interaction, 'backdate', async (award) =>
	{
		// Once a DM has clicked, it may already be counted on its day
		if (award.status !== STATUS.PENDING || await StatusRecordDB.awardStatusDB().loadStatus(message.id))
			return CLICK_REPLY.COMMON.ALREADY_DECIDED('scene');
		award.loggedAt -= time.DAY_MS;
		await saveAwardToPost(message, award, {});
		return `Moved back a day: this scene now counts on ${time.formatCapDay(time.getDayKey(award.loggedAt))}.`;
	});
}

/// DEV only: break on purpose, to see what a real fault posts in the debug channel. Changes nothing
async function breakScene(interaction)
{
	await runLocked(interaction, 'break', async () => { throw new Error('Broken on purpose with the Break (DEV) button'); });
}

///
/// Save an approval. Those who wait for a choice first get a waiting note in the cap record, which needs the exp log post. The notes go before the file, so
/// that nobody ever waits without one.
/// @paid: The award with what each character gets (giveSceneRewards)
/// @click: As for saveSceneDecisionToPost
///
async function saveApproval(message, paid, click)
{
	const entries = paid.participants.filter(isWaiting).map(p => getWaitingNote(p, click.log.id));
	await createLedger().saveWaitingNotes({ awardId: message.id, type: 'scene', closedAt: paid.loggedAt, entries });
	await saveSceneDecisionToPost(message, paid, APPROVE, click);
}

///
/// Save a decision: the file and the post in one edit, so the two can't disagree.
/// @award: The award, still waiting. For an approval, with what each character gets (giveSceneRewards)
/// @decision: APPROVE or REJECT
/// @click: { by, at, log }: who clicked, when, and the exp log post, or null for a silent rejection
///
async function saveSceneDecisionToPost(message, award, decision, click)
{
	const decided = buildDecidedScene(award, decision, click);
	const { by, log } = click;
	const field = { name: decision.title, value: `<@${by}>${log ? ` [Link](${log.url})` : ''}` };
	await saveAwardToPost(message, decided, buildSceneApprovalPost(message, decided, field, [buildSceneButtons(message, true), SCENE_UNDO_ROW]));
}

///
/// Make a copy of the award with the decision in it. Nothing is saved or posted here (saveSceneDecisionToPost does that). A copy, so that if
/// the edit fails, an error report still shows the award as it is on the post.
/// @decision, @click: As for saveSceneDecisionToPost
/// → the copy
///
function buildDecidedScene(award, { id, status }, { by, at, log })
{
	return { ...award, status, decision: { button: PREFIX.SCENE + id, by, at, log: log ? { channel: log.channelId, id: log.id } : null } };
}

///
/// Delete the record of an approval or an Undo that has finished. The file is saved by then, so a failure is only reported. One left over does no harm:
/// Undo deletes an approval's, and takeBackDecidedRpp (payout.js) an Undo's.
/// @id: What the record is kept under: the post, or for an Undo getRppUndoId
///
async function deleteSceneStatus({ message, client }, award, id = message.id)
{
	await StatusRecordDB.awardStatusDB().deleteStatus(id).catch(error =>
		reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step: 'tidy', award }));
}

/// Adds when the cap of the scene's day resets to its exp log post, in the field that says how to log the exp. → a new embed
function placeCapReset(embed, award)
{
	const json = embed.toJSON(), withReset = buildLogRewardsField(Math.floor(time.getNextCapReset(award.loggedAt) / 1000));
	return new EmbedBuilder({ ...json, fields: json.fields.map(field => (field.name === withReset.name ? withReset : field)) });
}

/// The approval post with the note and the players' choices as they are in the award, another last field, and other rows of buttons. The ping above it
/// goes once a DM has clicked
function buildSceneApprovalPost(message, award, lastField, components)
{
	const embed = message.embeds[0].toJSON();
	const changed = new EmbedBuilder({ ...embed, fields: [...embed.fields.slice(0, -1), lastField] });
	return { content: '', embeds: [placeNote(placeAssigned(changed, award), award)], components };
}

/// The post's first row of buttons, with Approve, Reject and Edit greyed out or not. Note and Travel always stay clickable
function buildSceneButtons(message, disabled)
{
	const row = message.components[0].toJSON();
	const isDeciding = ({ custom_id: id }) => id.startsWith(PREFIX.SCENE) && id !== SCENE_NOTE_BUTTON.custom_id;
	return { ...row, components: row.components.map(button => ({ ...button, disabled: disabled && isDeciding(button) })) };
}

module.exports = { approveScene, rejectScene, undoScene, backdateScene, breakScene, runLocked, sendSceneClickReply };
