///
/// What Approve, Reject and Undo do on a scene's approval post that has an award file. cmd_EndScene.js sends the clicks here.
/// Works like approval.js and undo.js do for duels: one click at a time, the file read fresh, and the decision saved in it.
///
/// The live bot's code (sendExpLog in funcsScene.js) still makes the exp log post, and pays the RPP and uses up the daily cap while it
/// does. Neither can be repeated or given back yet, so:
///   - an approval keeps a rewardStatus record (statusStore.js) while it runs. If it is cut off, the next click never pays again
///   - Undo gives nothing back, as before. The cap record changes that in Scene 3, and paying on approval in Scene 4
/// A rejection pays nothing, so it can simply be clicked again.
/// The Note button is in notes.js, the same as for duels.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const Mutex = require('../../../mutexUtils.js');
const SceneUtils = require('../../../funcsScene.js');
const { askRejection } = require('../../ask.js');
const { STATUS, THUMB } = require('../../constants.js');
const { noteOf, placeNote, setNote } = require('../../notes.js');
const { REFUSAL: COMMON, deleteMessage, fetchMessage, tell: tellDM } = require('../../posts.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('../../statusStore.js');
const { readAward, saveAward } = require('../../store.js');
const { DEV_ROWS, NOTE_BUTTON } = require('./award.js');

/// What the button that decides is called in the file and in a rewardStatus record, and how the post shows the decision
const APPROVE = { id: 'approve', status: STATUS.APPROVED, title: '✅ Scene Approved' };
const REJECT = { id: 'decline', status: STATUS.REJECTED, title: '❌ Scene Rejected' };

/// The post's last field while it waits for a DM. A decision takes its place
const WAITING = { name: 'Approval', value: '*Pending*', inline: true };

/// The row that a decided post gets below its own buttons
const UNDO_ROW = { type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Primary, emoji: { name: '↩️' }, label: 'Undo', custom_id: 'scene.undo' }] };

/// What the clicking DM is told when a click can't go through. Only they see it
const REFUSAL =
{
	...COMMON,
	DECIDED: 'This scene has already been decided.',
	NOT_DECIDED: 'This scene isn\'t decided, so there is nothing to undo.',
	NOT_REJECTED: 'Nothing was rejected.',
	NOTE_CHANGED: 'Someone else changed the note while you were writing. Click Reject again to see it.',
	FINISHED: 'This scene had already been approved, but the bot was cut off before it could say so here. That is finished now, and nothing was given twice.',
	CUT_OFF: 'This scene was cut off while it was being approved, so some of its exp or RPP may have been given already. Check the exp log '
		+ 'and the players\' balances first.\nTo give the rest by hand, reject the scene. To approve it again in full, reject it, click Undo, and approve it.',
	UNDO_AGAIN: 'Click Undo again to finish undoing it.',
};

/// Tell the clicking DM something, with the scenes' picture
const tell = (interaction, text) => tellDM(interaction, text, THUMB.SCENE);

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
		return await tell(interaction, REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		const text = await action(award);
		await (text ? tell(interaction, text) : interaction.deleteReply());
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step, award });
		await tell(interaction, `${REFUSAL.FAILED}\n${onFault}`);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Approve a scene.
/// Works in four steps: start a rewardStatus record, send the exp log post (which pays), note that post in the record, then save the
/// decision on the approval post and delete the record.
/// @interaction: The click on Approve, already answered privately (deferReply)
///
async function approveScene(interaction)
{
	const { message, user } = interaction;
	await runLocked(interaction, 'approve', async (award) =>
	{
		if (award.status !== STATUS.PENDING)
			return REFUSAL.DECIDED;
		const status = StatusStore.mongoStatus();
		const record = await status.get(message.id);
		if (record)
			return await finishApproval(interaction, award, record) ? REFUSAL.FINISHED : REFUSAL.CUT_OFF;

		const at = Date.now();
		await status.start({ awardId: message.id, action: APPROVE.id, by: user.id, at });
		// Assign NPC XP finds this post again by the id in the exp log post's footer
		const log = await SceneUtils.sendExpLog(interaction, toLiveData(award), message.id, showNote(award));
		await status.note(message.id, { log: { channel: log.channelId, id: log.id } });
		await saveDecision(message, award, APPROVE, { by: user.id, at, log });
		await forget(interaction, award);
	}, 'Click Approve again to see whether it went through. Nothing is given twice.');
}

///
/// Finish an approval that was cut off after its exp log post was sent: everything was given by then, so only the approval post is left.
/// @record: Its rewardStatus record
/// → whether it was finished. false if there is no exp log post, so that nobody knows what was given
///
async function finishApproval(interaction, award, { by, at, log: where })
{
	const log = where ? await fetchMessage(interaction.client, where) : null;
	if (!log)
		return false;
	await saveDecision(interaction.message, award, APPROVE, { by, at, log });
	await forget(interaction, award);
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
		note = noteOf(award) ?? null;
		return isWaiting ? 'One moment…' : REFUSAL.DECIDED;
	});
	if (!isWaiting)
		return;
	const answer = await askRejection(interaction, 'scene', note?.text ?? null);
	if (!answer)
		return await tell(interaction, REFUSAL.NOT_REJECTED);

	// A typed reason that isn't used is given back, so it isn't lost
	const giveBack = answer.reason ? `\n${REFUSAL.COPY('reason', answer.reason)}` : '';
	await runLocked(interaction, 'reject', async (award) =>
	{
		if (award.status !== STATUS.PENDING)
			return `${REFUSAL.DECIDED}\n${giveBack}`;
		// An approval that was cut off, but had given everything, is finished instead. Any other may be rejected, as CUT_OFF says
		const record = await StatusStore.mongoStatus().get(message.id);
		if (record && await finishApproval(interaction, award, record))
			return `${REFUSAL.FINISHED}\n${giveBack}`;

		// The typed reason replaces the note, which must still be the one the pop-up showed. Otherwise it would be lost unseen
		if (answer.reason && noteOf(award)?.at !== note?.at)
			return `${REFUSAL.NOTE_CHANGED}\n${giveBack}`;

		const at = Date.now();
		if (answer.reason)
			setNote(award, { user: user.id, text: answer.reason, at });
		const log = answer.silent ? null
			: await SceneUtils.sendExpLog(interaction, toLiveData(award), null, showNote(award));
		await saveDecision(message, award, REJECT, { by: user.id, at, log });
		if (record)
			await forget(interaction, award);
	}, giveBack);
}

///
/// Take a decision back: delete its exp log post, and put the approval post back as it was, waiting for a DM. Exp and RPP that were given
/// are not taken back (see the top of this file). Every step does nothing the second time, so Undo can be clicked again after a fault.
/// @interaction: The click on Undo, already answered privately (deferReply)
///
async function undoScene(interaction)
{
	const { message, client } = interaction;
	await runLocked(interaction, 'undo', async (award) =>
	{
		if (award.status === STATUS.PENDING)
			return REFUSAL.NOT_DECIDED;
		// One left over from the approval would keep the scene from being approved again
		await StatusStore.mongoStatus().remove(message.id);
		if (award.decision.log)
			await deleteMessage(client, award.decision.log);
		award.status = STATUS.PENDING;
		delete award.decision;
		await saveAward(message, award, makeView(message, award, WAITING, [buttons(message, false), ...DEV_ROWS]));
	}, REFUSAL.UNDO_AGAIN);
}

/// DEV only: break on purpose, to see what a real fault posts in the debug channel. Changes nothing
async function breakScene(interaction)
{
	await runLocked(interaction, 'break', async () => { throw new Error('Broken on purpose with the Break (DEV) button'); });
}

///
/// Save a decision: the file and the post in one edit, so the two can't disagree.
/// @decision: APPROVE or REJECT
/// @by, @at: Who clicked, and when
/// @log: The exp log post, or null for a silent rejection
///
async function saveDecision(message, award, { id, status, title }, { by, at, log })
{
	// Written on a copy, so that if the edit fails, an error report still shows the award as it is on the post
	const decided = { ...award, status, decision: { button: `scene.${id}`, by, at, log: log ? { channel: log.channelId, id: log.id } : null } };
	const field = { name: title, value: `<@${by}>${log ? ` [Link](${log.url})` : ''}` };
	await saveAward(message, decided, makeView(message, decided, field, [buttons(message, true), UNDO_ROW]));
}

/// Delete a finished approval's record. The scene is decided and saved by then, so a failure is only reported. Undo deletes a leftover
async function forget({ message, client }, award)
{
	await StatusStore.mongoStatus().remove(message.id).catch(error =>
		reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step: 'tidy', award }));
}

/// Puts the award's note in the exp log post before it is sent
const showNote = (award) => (embed) => placeNote(embed, award);

/// The approval post with the note as it is in the award, another last field, and other rows of buttons. The ping above it goes once a
/// DM has clicked
function makeView(message, award, lastField, components)
{
	const embed = message.embeds[0].toJSON();
	const changed = new EmbedBuilder({ ...embed, fields: [...embed.fields.slice(0, -1), lastField] });
	return { content: '', embeds: [placeNote(changed, award)], components };
}

/// The post's first row of buttons, with Approve, Reject and Edit greyed out or not. Note and Travel always stay clickable
function buttons(message, disabled)
{
	const row = message.components[0].toJSON();
	const isDeciding = ({ custom_id: id }) => id.startsWith('scene.') && id !== NOTE_BUTTON.custom_id;
	return { ...row, components: row.components.map(button => ({ ...button, disabled: disabled && isDeciding(button) })) };
}

/// The award's characters in the shape that the live bot's code works with, the same as in the post's Data links
function toLiveData(award)
{
	return award.participants.map(({ user, char, names, level, rp: { posts, length, days, dates }, mult, reward }) => ({
		name: names.join('\u200B'), char, user, level, rp: { length, posts, days }, daily: [...dates], xp: mult,
		// Only an NPC that gets RPP has it. Without it, an NPC waits for the player's choice
		...(reward.rpp.calc > 0 ? { rpp: reward.rpp.calc } : {}),
	}));
}

module.exports = { approveScene, rejectScene, undoScene, breakScene };
