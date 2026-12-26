///
/// What Approve, Reject and Undo do on a scene's approval post that has an award file. cmd_EndScene.js sends the clicks here.
/// Works like approval.js and undo.js do for duels: one click at a time, the file read fresh, and the decision saved in it.
///
/// Approving first gives everything: it counts the scene against the daily cap (capTracker.js), on the day the scene was closed, and pays the RPP
/// (payout.js). Only then does the live bot's code (sendPlayerAwardLog in funcsScene.js) make the exp log post, which gives nothing itself.
/// An approval keeps a rewardStatus record (statusRecordDB.js) while it runs. If it is cut off, the next click on Approve carries on, because nothing is
/// counted or paid twice. Undo takes back the RPP and gives the cap back, and so does rejecting a scene whose approval was cut off. Once the
/// cap record is cleared (LEDGER.DAYS_KEPT), RPP has to be taken back by hand, and only a Builder can undo the scene (lateUndo.js).
/// A rejection gives nothing, so it can simply be clicked again.
/// The exp of an NPC that a player gives to a character afterwards (assignNPC in funcsScene.js) is counted here too (countNPCAgainstCap), and Undo gives
/// that cap back as well. RPP that a player takes for an NPC there is still paid by the live bot's code, and Undo doesn't take it back yet (Scene 4 part 2).
/// The Note button is in notes.js, the same as for duels, and Edit in edit.js. DEV posts also have Day Back and Break, for testing.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const Mutex = require('../../../mutexUtils.js');
const SceneUtils = require('../../../funcsScene.js');
const { askRejectionReason } = require('../../approvalPrompts.js');
const { CAP, PREFIX, STATUS, THUMB } = require('../../constants.js');
const { createLedger } = require('../../capTracker.js');
const { getNote, placeNote, setNote } = require('../../notes.js');
const { payAwardRpp, takeBackAwardRpp } = require('../../payout.js');
const { buildDailyCapField, deleteMessage, fetchMessage, sendClickReply } = require('../../posts.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { roundToStep } = require('../../rules/round.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const time = require('../../time.js');
const { DEV_ROWS, SCENE_NOTE_BUTTON, getSceneFromAward } = require('./award.js');
const { askLateUndo, buildManualSteps, canUndoLate, getRppToFixByHand, postManualSteps } = require('./lateUndo.js');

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
		// Assign NPC XP finds this post again by the id in the exp log post's footer
		const log = await SceneUtils.sendPlayerAwardLog(interaction, live, message.id, (embed) => placeCapReset(placeNote(embed, award), award));
		await status.updateStatus(message.id, { log: { channel: log.channelId, id: log.id } });
		await saveSceneDecisionToPost(message, paid, APPROVE, { by, at, log });
		await deleteSceneStatus(interaction, award);
	}, CLICK_REPLY.SCENE_DECISION.CLICK_APPROVE_AGAIN);
}

///
/// Give everyone in a scene what they earned: count the exp against the daily caps, then pay the RPP. Doing it again changes nothing and gives the
/// same result, so an approval that was cut off can carry on. Throws if a payment fails.
/// @message: The approval post. Everything is kept under its id
/// → { paid, live }, as for countSceneAgainstCap. Here, paid also has the RPP that was paid (reward.rpp.paid), and live says so with isRppPaid
///
async function giveSceneRewards(message, award)
{
	const { paid, live } = await countSceneAgainstCap(message, award);
	const entries = award.participants.map(({ user, char, reward }) => ({ user, char, amount: reward.rpp.calc })).filter(({ amount }) => amount > 0);
	await payAwardRpp({ awardId: message.id, type: 'scene', closedAt: award.loggedAt, entries });

	const participants = paid.participants.map(p =>
		(p.reward.rpp.calc > 0 ? { ...p, reward: { ...p.reward, rpp: { ...p.reward.rpp, paid: p.reward.rpp.calc } } } : p));
	return { paid: { ...paid, participants }, live: live.map(data => ({ ...data, isRppPaid: true })) };
}

///
/// Count a scene against its characters' daily caps, on the day it was closed, and work out what each one gets. Counting the same scene
/// again changes nothing and gives the same result, so an approval that was cut off can carry on.
/// @message: The approval post. The scene is counted under its id
/// → { paid, live }
///     paid   a copy of the award with the exp that each character gets (reward.xp.applied)
///     live   the characters for sendPlayerAwardLog. The ones who earned exp have capped: { xp, total, cap }: what they get, what their day comes
///            to with it, and the most a day can give
///
async function countSceneAgainstCap(message, award)
{
	// NPCs, skipped characters and levels 0-2 earn no exp, so they use none of the cap
	const earners = award.participants.filter(p => p.reward.xp.calc > 0);
	const entries = earners.map(({ user, char, mult }) => ({ user, char, earned: mult }));
	const counted = await createLedger().countAwardAgainstCap({ awardId: message.id, type: 'scene', closedAt: award.loggedAt, entries });

	const capped = new Map(earners.map((p, i) => [p, calcCappedExp(p.level, p.reward.xp.calc, p.mult, counted[i])]));

	const participants = award.participants.map(p =>
		({ ...p, reward: { ...p.reward, xp: { ...p.reward.xp, applied: capped.get(p)?.xp ?? 0 } } }));
	const live = getSceneFromAward(award).map((data, i) => ({ ...data, capped: capped.get(award.participants[i]) }));
	return { paid: { ...award, participants }, live };
}

///
/// What someone gets of the exp they earned, for the exp log post.
/// @xp, @mult: The exp they earned before the daily cap, and its multiplier
/// @counted: What countAwardAgainstCap gave back for it: { prevMult, appliedMult }
/// → capped, as for countSceneAgainstCap
///
function calcCappedExp(level, xp, mult, { prevMult, appliedMult })
{
	const { EXP, DAY_MULT, ROUND_TO } = CAP.SCENE;
	const limit = EXP[level];
	// The exp is scaled by how much of what they earned fitted under the cap
	return { xp: mult > 0 ? roundToStep(xp * appliedMult / mult, ROUND_TO) : 0, total: roundToStep((prevMult + appliedMult) * limit, ROUND_TO), cap: limit * DAY_MULT };
}

///
/// Count the exp of an NPC against the daily cap of the character that a player gave it to (assignNPC in funcsScene.js), on the day the scene
/// was closed. It is counted under the NPC's name, next to what the character may have earned in the scene. Undo frees both.
/// The approval post is locked meanwhile, so that a DM can't undo the scene halfway.
/// @message: The approval post
/// @logId: The exp log post that was clicked
/// @npc: The NPC's name in the award
/// @to: Who gets the exp, and how much the NPC adds for them: { user, char, level, mult }
/// @markStarted: Called just before anything is counted, to note that it started
/// → capped, as for countSceneAgainstCap. null if the scene was undone, or a DM is changing it right now: then nothing was counted
///
async function countNPCAgainstCap(message, logId, npc, { user, char, level, mult }, markStarted)
{
	if (Mutex.test(message.id))
		return null;
	Mutex.lock(message.id);
	try
	{
		// An undone scene has no decision, and one that was approved again has another exp log post
		const award = await readAwardForChange(message);
		if (award.decision?.log?.id !== logId)
			return null;
		await markStarted();
		// Levels 0-2 can't earn exp, so they use none of the cap
		const xp = calcSceneExp(level, mult), earned = xp > 0 ? mult : 0;
		const [counted] = await createLedger().countAwardAgainstCap({ awardId: message.id, type: 'scene', closedAt: award.loggedAt,
			entries: [{ user, char, earned, pid: `${user}:${npc}` }] });
		return calcCappedExp(level, xp, earned, counted);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Take back what a scene gave: the RPP that approving paid, and the daily cap it used, also for the exp of NPCs. Does nothing if nothing was given.
/// @isByHand: Whether a Builder takes the RPP back by hand, so that the bot must not
///
async function takeBackSceneRewards(message, award, isByHand = false)
{
	const given = { awardId: message.id, users: award.participants.map(p => p.user) };
	// The RPP goes first, because the cap record is where its payment is noted
	if (!isByHand)
		await takeBackAwardRpp({ ...given, type: 'scene', closedAt: award.loggedAt });
	await createLedger().refundAwardCap(given);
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
	await saveSceneDecisionToPost(interaction.message, paid, APPROVE, { by, at, log });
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
			await takeBackSceneRewards(message, award);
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
/// The Undo button. A scene whose RPP can't be taken back by the bot any more (lateUndo.js) is only undone for a Builder, who is shown what to do by
/// hand and asked first. The post isn't locked while they are asked, so it is checked again afterwards.
/// @interaction: The click on Undo, already answered privately (deferReply)
///
async function undoScene(interaction)
{
	// The award as the Builder is asked about it, or null when there is nothing to ask
	let asked = null;
	await runLocked(interaction, 'undo', async (award) =>
	{
		if (award.status === STATUS.PENDING)
			return CLICK_REPLY.SCENE_DECISION.NOT_DECIDED;
		if (getRppToFixByHand(award).length === 0)
			return await reverseSceneDecision(interaction, award);
		if (!canUndoLate(interaction.member))
			return CLICK_REPLY.SCENE_LATE_UNDO.BUILDERS_ONLY;
		asked = award;
		return 'One moment…';
	}, CLICK_REPLY.COMMON.CLICK_UNDO_AGAIN);
	if (!asked)
		return;
	if (!await askLateUndo(interaction, asked))
		return await sendSceneClickReply(interaction, CLICK_REPLY.SCENE_LATE_UNDO.NOTHING_UNDONE);

	await runLocked(interaction, 'undo', async (award) =>
	{
		// Undone meanwhile, and maybe decided again
		if (award.decision?.at !== asked.decision.at)
			return CLICK_REPLY.SCENE_LATE_UNDO.CHANGED_MEANWHILE;
		// Written first, because the Undo takes the amounts out of the award
		const steps = buildManualSteps(award);
		await reverseSceneDecision(interaction, award, true);
		await postManualSteps(interaction, steps);
		return `**The scene is undone.**\n${steps}`;
	}, CLICK_REPLY.COMMON.CLICK_UNDO_AGAIN);
}

///
/// Take a decision back: take back the RPP that approving paid, free the daily cap the scene and its NPCs used, delete its exp log post, and put the
/// approval post back as it was, waiting for a DM. Every step does nothing the second time, so Undo can be clicked again after a fault.
/// @interaction: The click on Undo, with the post locked
/// @award: The decided award. It is changed
/// @isByHand: As for takeBackSceneRewards
///
async function reverseSceneDecision({ message, client }, award, isByHand = false)
{
	// One left over from the approval would keep the scene from being approved again
	const status = StatusRecordDB.awardStatusDB();
	await status.deleteStatus(message.id);
	await takeBackSceneRewards(message, award, isByHand);
	if (award.decision.log)
	{
		await deleteMessage(client, award.decision.log);
		// Assign NPC XP keeps one for the exp log post, which nobody can click any more
		await status.deleteStatus(award.decision.log.id);
	}
	award.status = STATUS.PENDING;
	delete award.decision;
	for (const p of award.participants)
	{
		delete p.reward.xp.applied;
		delete p.reward.rpp.paid;
	}
	await saveAwardToPost(message, award, buildSceneApprovalPost(message, award, PENDING_FIELD, [buildSceneButtons(message, false), ...DEV_ROWS]));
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

/// Delete a finished approval's record. The scene is decided and saved by then, so a failure is only reported. Undo deletes a leftover
async function deleteSceneStatus({ message, client }, award)
{
	await StatusRecordDB.awardStatusDB().deleteStatus(message.id).catch(error =>
		reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step: 'tidy', award }));
}

/// Adds when the cap of the scene's day resets to its exp log post, as the last field
const placeCapReset = (embed, award) => embed.addFields([buildDailyCapField(Math.floor(time.getNextCapReset(award.loggedAt) / 1000))]);

/// The approval post with the note as it is in the award, another last field, and other rows of buttons. The ping above it goes once a
/// DM has clicked
function buildSceneApprovalPost(message, award, lastField, components)
{
	const embed = message.embeds[0].toJSON();
	const changed = new EmbedBuilder({ ...embed, fields: [...embed.fields.slice(0, -1), lastField] });
	return { content: '', embeds: [placeNote(changed, award)], components };
}

/// The post's first row of buttons, with Approve, Reject and Edit greyed out or not. Note and Travel always stay clickable
function buildSceneButtons(message, disabled)
{
	const row = message.components[0].toJSON();
	const isDeciding = ({ custom_id: id }) => id.startsWith(PREFIX.SCENE) && id !== SCENE_NOTE_BUTTON.custom_id;
	return { ...row, components: row.components.map(button => ({ ...button, disabled: disabled && isDeciding(button) })) };
}

module.exports = { approveScene, rejectScene, undoScene, backdateScene, breakScene, countNPCAgainstCap, runLocked, sendSceneClickReply };
