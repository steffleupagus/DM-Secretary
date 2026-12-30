///
/// The DM approval post of a duel, with its award in a file:
///   sending    funcsDuel.js sends the post with the file on it
///   deciding   cmd_EndDuel.js sends a click here. The daily cap is counted in the cap record (capTracker.js), and the decision's
///              progress kept in a rewardStatus record (statusRecordDB.js) until the file is saved. What the DM is told is in replies.js
///   testing    DEV only: the Day Back button moves a waiting duel back a day, for trying a late approval, and the Break button
///              breaks on purpose, for trying the error report
/// Undo and Reopen, which take a decision back, are in undo.js, the Note button in notes.js, and the Edit button in edit.js.
///
const { ButtonStyle, ComponentType } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, NOTE, PREFIX, STATUS } = require('./constants.js');
const { askRejectionReason } = require('./approvalPrompts.js');
const { placeEditedMark, placeLevelReminder } = require('./edit.js');
const { createLedger } = require('./capTracker.js');
const { getNote, placeNote, setNote } = require('./notes.js');
const { addReaction, fetchMessage, sendClickReply } = require('./posts.js');
const { getRewardBeforeCap } = require('./record.js');
const { CLICK_REPLY } = require('./replies.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('./statusRecordDB.js');
const { createJsonAttachment, hasAwardFile, readAwardForChange, saveAwardToPost } = require('./awardFile.js');
const time = require('./time.js');

/// The Reject button. The other button that decides a duel is Approve
const REJECT_BUTTON = `${PREFIX.DUEL}decline`;

/// The buttons a decided duel's post gets: one to take the decision back (undo.js), Undo for an approved duel and Reopen for a
/// rejected one, and Note (notes.js)
const DUEL_UNDO_ROW = buildDecidedRow('Undo', 'duel.undo');
const DUEL_REOPEN_ROW = buildDecidedRow('Reopen', 'duel.reopen');

/// A row with one ↩️ button, and the Note button
function buildDecidedRow(label, custom_id)
{
	return { type: ComponentType.ActionRow,
			 components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, emoji: { name: '↩️' }, label, custom_id }, NOTE.BUTTON] };
}

///
/// Send the approval post with the award file on it. Never throws: a failure is reported in the debug channel.
/// @dmChannel: The DMs' channel
/// @post: The post as funcsDuel.js wrote it
/// @channel: The id of the duel's mechanics channel, for the report
/// @award: The award, from createDuelAward in types/duel/award.js
/// → the sent message, or null if it couldn't be sent. The duel then stays open
///
async function sendDuelApprovalPost(dmChannel, post, { client, channel, award })
{
	try
	{
		return await dmChannel.send({ ...post, files: [createJsonAttachment(award)] });
	}
	catch (error)
	{
		// For example, the bot isn't allowed to attach files in that channel
		await reportFault(error, { client, type: 'duel', channel, step: 'send', award });
		return null;
	}
}

///
/// A click on Approve or Reject. Reject first asks how to explain it (askDuelRejection). Asking happens before the lock, so it holds up
/// nobody, even if the DM leaves the pop-up open. Then the duel is decided (applyDuelDecision).
/// @interaction: The click, already answered privately (deferReply)
///
async function decideDuel(interaction)
{
	if (interaction.customId !== REJECT_BUTTON)
		return await applyDuelDecision(interaction);
	const asked = await askDuelRejection(interaction);
	if (asked)
		await applyDuelDecision(interaction, asked);
}

///
/// Ask the DM who clicked Reject how to explain it (askRejectionReason in approvalPrompts.js). Changes nothing, so Cancel or no answer leaves the duel
/// as it was. Nothing is asked if the duel is decided already, or a decision was cut off part way: applyDuelDecision deals with those.
/// @interaction: The click on Reject
/// → { answer, seenAt }: the DM's answer, or null if nothing was asked, and when the note shown in the pop-up was saved, or null if
///   there was none. null if there is nothing left to do, and the DM has been told why
///
async function askDuelRejection(interaction)
{
	const { message, client } = interaction;
	// Don't let a DM type a reason while another click is deciding the duel
	if (Mutex.test(message.id))
	{
		await sendClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
		return null;
	}
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		const note = getNote(award);
		const seenAt = note?.at ?? null;
		if (award.status !== STATUS.PENDING || await StatusRecordDB.awardStatusDB().loadStatus(message.id))
			return { answer: null, seenAt };

		const answer = await askRejectionReason(interaction, 'duel', note?.text ?? null);
		if (answer)
			return { answer, seenAt };
		await sendClickReply(interaction, CLICK_REPLY.COMMON.NOTHING_REJECTED);
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'reject', award });
		await sendClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
	return null;
}

///
/// Approve or reject a duel from the award file on its post. approveDuel in funcsDuel.js makes the exp log post and the reaction.
/// This adds what the file needs: one click at a time, the file read fresh, a rejection's reason as the duel's note (notes.js), the
/// daily cap from the cap record, and the decision saved, with an Undo button on an approved duel.
/// Works in four steps: check that the duel is still waiting, start a rewardStatus record with this button's action (for Reject,
/// with the DM's answer), decide it, then save the result in the post's last edit (saveDuelDecisionToPost) and delete the record. The file
/// is edited only that once. Once the exp log post is sent, the record notes it, so if it is cut off, for example by a restart, the
/// next click carries it on with the same button and doesn't post twice. A rejection already has its answer. That is safe because
/// the cap record counts a duel only once.
/// @interaction: The click, already answered privately (deferReply)
/// @answer, @seenAt: For Reject, what askDuelRejection gave back
///
async function applyDuelDecision(interaction, { answer = null, seenAt = null } = {})
{
	const { message, client } = interaction;
	// Whether the record is this click's own. If not, a reason the DM typed isn't used, so they get it back to copy
	let isOwn = false;
	const reply = (text) => sendClickReply(interaction, answer?.reason && !isOwn ? `${text}\n\n${CLICK_REPLY.COMMON.RETURN_TYPED_TEXT('reason', answer.reason)}` : text);
	// One click on a post at a time. Two quick clicks would otherwise count the exp twice
	if (Mutex.test(message.id))
		return await reply(CLICK_REPLY.COMMON.BUSY);
	Mutex.lock(message.id);
	const status = StatusRecordDB.awardStatusDB();
	// Kept outside the try, so that an error report can attach the award, and the DM can be told whether a record was started
	let award = null, record = null;
	try
	{
		award = await readAwardForChange(message);
		record = await status.loadStatus(message.id);
		// Decided already. A record left over means the bot stopped after the last edit, so what came after it is finished first
		if (award.status !== STATUS.PENDING)
		{
			if (record)
				await finishDuelDecision(client, award, record, status);
			return await reply(CLICK_REPLY.COMMON.ALREADY_DECIDED('duel'));
		}
		// Started before anything happens, so that a restart can't leave a half-approved duel looking untouched
		if (!record)
		{
			// The decision that kept askDuelRejection from asking has just been finished or undone, so another click can start afresh
			if (interaction.customId === REJECT_BUTTON && !answer)
				return await reply(CLICK_REPLY.COMMON.BUSY);
			// The typed reason replaces the note, which must still be the one the pop-up showed. Otherwise it would be lost unseen
			if (answer?.reason && (getNote(award)?.at ?? null) !== seenAt)
				return await reply(CLICK_REPLY.COMMON.NOTE_CHANGED('Reject'));
			// The record keeps the button's id without the prefix: 'approve' or 'decline'
			const action = interaction.customId.slice(PREFIX.DUEL.length);
			record = await status.startStatus({ awardId: message.id, action, by: interaction.user.id, at: Date.now(), ...answer });
			isOwn = true;
		}

		// The button of the first click, which may be an earlier one that was cut off
		const button = PREFIX.DUEL + record.action;
		const rejecting = button === REJECT_BUTTON;
		// The reason typed for a rejection becomes the note. Without one, the note stays as it was. Saved with the decision
		if (rejecting && record.reason)
			setNote(award, { user: record.by, text: record.reason, at: record.at });

		// What approveDuel carries on with:
		//   log             the exp log post sent before a restart, if it is still there
		//   silent          true for a rejection that sends no exp log post
		//   saveLogPost     keeps the exp log post in the record
		//   finishLogEmbed  adds the note to a new exp log post, and the "Manually updated" line if a DM changed the duel (edit.js).
		//                   An approval also reminds players to run !xp if their level was corrected (edit.js)
		const progress =
		{
			log: record.log ? await fetchMessage(client, record.log) : null,
			silent: record.silent === true,
			saveLogPost: ({ log }) => status.updateStatus(message.id, { log }),
			finishLogEmbed: (embed) =>
			{
				const marked = placeEditedMark(embed, award);
				return placeNote(rejecting ? marked : placeLevelReminder(marked, award), award);
			},
		};
		// The post names the DM whose decision it is, as the file does, also when someone else's click finishes it
		await DuelUtils.approveDuel(message, { id: record.by }, button, getDuelFromAward(award),
			(winner, loser) => countDuelAgainstCap(award, message.id, button, [winner, loser]),
			(view, duelData, logPost) => saveDuelDecisionToPost(message, award, { button, by: record.by, at: record.at }, view,
				{ duelData, logPost }),
			progress);
		// The duel is decided and saved now. If the record can't be deleted, that is only reported: telling the DM to click again would
		// be wrong, as the post now has Undo. A record left over does no harm: Note ignores it, and Undo and Reopen delete it
		await status.deleteStatus(message.id).catch(error =>
			reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'tidy', award }));

		// Only say something if this click went another way than it asked for, or its reason wasn't used
		if (button !== interaction.customId || (answer?.reason && !isOwn))
			await reply(CLICK_REPLY.DUEL_DECISION.FINISHED_EARLIER_CLICK(button));
		else
			await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'approve', award });
		// If the post is gone, say so. Otherwise, if it got as far as starting a record, say that another click finishes it
		const next = await cleanDeletedStatus(client, message, status) ? `\n${CLICK_REPLY.DUEL_DECISION.POST_DELETED}` : record ? `\n${CLICK_REPLY.DUEL_DECISION.CLICK_AGAIN}` : '';
		await reply(CLICK_REPLY.COMMON.FAILED + next);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// After a decision failed: delete its record, if it has one, if the approval post is gone. handlers/message/approvalPostMsg.js does
/// that when a post is deleted, but a record can be started just after, by a click that was already running. Never throws.
/// → whether the post is gone and no record is left
///
async function cleanDeletedStatus(client, message, status)
{
	try
	{
		if (await fetchMessage(client, { channel: message.channelId, id: message.id }))
			return false;
		await status.deleteStatus(message.id);
		return true;
	}
	catch (error)
	{
		// The first error is reported already. The record stays, as after any other fault
		console.error('Could not check whether the approval post is gone:', error);
		return false;
	}
}

///
/// Finish an approval that the bot stopped right after its last edit: the file is decided, but the record is still there. Only
/// the reaction on the initiative post may be missing (Discord ignores one the bot has already added); then the record goes.
/// @award: The decided award, as read from the file. @record: Its record, for the action
///
async function finishDuelDecision(client, award, record, status)
{
	const [{ channel, start }] = award.sources;
	await addReaction(client, { channel, id: start }, DuelUtils.getDuelDecisionLabel(PREFIX.DUEL + record.action).emoji);
	await status.deleteStatus(record.awardId);
}

///
/// DEV only (cmd_EndDuel.js checks): move a waiting duel's close time in its award file back one day, so that it counts on the
/// day before. Approving it then works as a late approval does, without waiting for the reset. Each click goes back another day.
/// The post's footer still shows when the duel was really closed, until it is approved.
/// @interaction: The click on the post's Day Back button, already answered privately (deferReply)
///
async function backdateDuel(interaction)
{
	const { message } = interaction;
	if (!hasAwardFile(message))
		return await sendClickReply(interaction, 'This post has no award file, so it has no close time to move.');
	// The same lock as approving, so that this can't change the file while a DM approves it
	if (Mutex.test(message.id))
		return await sendClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		// Once a DM has clicked, the day it counts on may already be in the cap record. A duel being approved still has a
		// waiting file, but has a record
		if (award.status !== STATUS.PENDING || await StatusRecordDB.awardStatusDB().loadStatus(message.id))
			return await sendClickReply(interaction, CLICK_REPLY.COMMON.ALREADY_DECIDED('duel'));
		award.loggedAt -= 24 * 60 * 60 * 1000;
		await saveAwardToPost(message, award, {});
		await sendClickReply(interaction, `Moved back a day: this duel now counts on ${time.formatCapDay(time.getDayKey(award.loggedAt))}.`);
	}
	catch (error)
	{
		await reportFault(error, { client: interaction.client, type: 'duel', channel: message.channelId, post: message.url, step: 'backdate', award });
		await sendClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// DEV only (cmd_EndDuel.js checks): break on purpose, to see what a real fault posts in the debug channel: the call stack, the
/// link to the post and the award. Changes nothing, so the duel can still be approved or rejected.
/// @interaction: The click on the post's Break button, already answered privately (deferReply)
///
async function breakDuel(interaction)
{
	const { message, client } = interaction;
	// Kept outside the try, as in the real actions
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		throw new Error('Broken on purpose with the Break (DEV) button');
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'break', award });
		await sendClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
}

///
/// The daily cap for both sides of a duel, from the cap record. Each is counted on the day the duel was closed, and only once
/// however often this runs for the same post.
/// A rejected duel uses none of the cap, so a duel that is rejected and later reopened is counted when it is approved.
/// Exp set by hand (edit.js) counts like any other: 0 exp uses none of the cap, and more than is left of it is cut to what is left.
/// @award: The award, for the day it was closed
/// @awardId: Its DM approval post, which the record keeps it under
/// @button: The DM's button
/// @sides: [winner, loser] after the button, as approveDuel has them: { uid, char, level, xp: { xp, cap } }
/// → both sides after the cap. xp.xp is what they get, xp.total how much of the day's cap is used with it, xp.reset when the
///   cap resets, in seconds for Discord's countdown. The reset is in the past when a duel is approved after its day has ended,
///   and the exp log says so
///
async function countDuelAgainstCap(award, awardId, button, sides)
{
	if (button === REJECT_BUTTON)
		return sides;
	// The cap record counts in parts of the per-duel limit. Levels 0-2 have a limit of 0, and earn nothing
	const limitOf = (level) => CAP.DUEL.EXP[level] ?? 0;
	const entries = sides.map(s => ({ user: s.uid, char: s.char, earned: limitOf(s.level) > 0 ? s.xp.xp / limitOf(s.level) : 0 }));
	const counted = await createLedger().countAwardAgainstCap({ awardId, type: 'duel', closedAt: award.loggedAt, entries });

	const reset = Math.floor(time.getNextCapReset(award.loggedAt) / 1000);
	return sides.map((side, i) =>
	{
		const { earned } = entries[i], { prevMult, appliedMult } = counted[i], limit = limitOf(side.level);
		// Exp in whole numbers, scaled by how much of what they earned fitted under the cap
		const xp = earned > 0 ? Math.round(side.xp.xp * appliedMult / earned) : 0;
		return { ...side, xp: { xp, total: Math.round((prevMult + appliedMult) * limit), cap: limit * CAP.DUEL.DAY_MULT, reset } };
	});
}

///
/// The duel from its award, in the shape approveDuel in funcsDuel.js takes, with the exp set by hand where there is one
/// → { winner, loser, draw, logDate, closedAt, channel, id }: each side is { uid, char, level, xp: { xp, cap } }. draw is true if a DM made it a
///   draw (edit.js). closedAt is when the duel was closed, and logDate the same on the server clock,
///   as funcsDuel.js keeps it, for the date in the exp log post's title
///
function getDuelFromAward(award)
{
	const side = (p) => ({ uid: p.user, char: p.char, level: p.level, xp: { xp: getRewardBeforeCap(p, 'xp'), cap: CAP.DUEL.EXP[p.level] } });
	const winner = award.participants.find(p => p.win === true);
	const loser = award.participants.find(p => p.win === false);
	// The post is only sent once the winner is known, so this would be a bug
	if (!winner || !loser)
		throw new Error('The award has no winner and loser');
	const [{ channel, start }] = award.sources;
	return { winner: side(winner), loser: side(loser), draw: award.meta?.draw === true, logDate: time.toServerClock(award.loggedAt),
			 closedAt: award.loggedAt, channel, id: start };
}

///
/// The approval post's last edit when a duel is decided: its new text, with the decision saved in its file in the same edit, so
/// the two can't disagree. An approved duel gets the Undo button, and a rejected one the Reopen button (both in undo.js).
/// The note is put on the post again, because a rejection's reason may just have changed it.
/// @message: The DM approval post
/// @award: The award, still waiting, with its note as it should be saved
/// @click: The first click, from the rewardStatus record: { button, by, at }
/// @view: The post's new text from approveDuel: { embeds, components }
/// @result: What approveDuel has by then: { duelData, logPost }. logPost is null for a silent rejection
///
async function saveDuelDecisionToPost(message, award, click, view, result)
{
	const decided = buildDecidedDuel(award, click, result);
	const components = decided.status === STATUS.APPROVED ? [DUEL_UNDO_ROW] : [DUEL_REOPEN_ROW];
	return await saveAwardToPost(message, decided, { embeds: [placeNote(view.embeds[0], decided, NOTE.FIELDS_ABOVE)], components });
}

///
/// Make a copy of the award with the decision in it. Nothing is saved or posted here (saveDuelDecisionToPost does that). A copy, so that
/// if the edit fails, the award in memory still says it is waiting. What is filled in:
///   status                 approved, or rejected for ❌
///   decision               which button, who and when, from the first click (the record); where the exp log post is (null for
///                          a silent rejection, which has none). A rejection's reason is the note, which applyDuelDecision has
///                          already put on the award
///   reward.xp.applied      each character's exp after the button and the daily cap
/// @click: The first click, from the rewardStatus record: { button, by, at }
/// @result: What approveDuel gave saveDuelDecisionToPost: { duelData, logPost }. logPost is null when nothing was posted
/// → the copy
///
function buildDecidedDuel(award, { button, by, at }, { duelData, logPost })
{
	const decided = structuredClone(award);
	decided.status = button === REJECT_BUTTON ? STATUS.REJECTED : STATUS.APPROVED;
	decided.decision = { button, by, at, log: logPost ? { channel: logPost.channelId, id: logPost.id } : null };
	// The winner is first here, but not always in the file, so each character is found by name
	for (const p of decided.participants)
	{
		const side = [duelData.winner, duelData.loser].find(s => s.uid === p.user && s.char === p.char);
		p.reward.xp.applied = side?.xp.xp ?? 0;
	}
	return decided;
}

module.exports = { sendDuelApprovalPost, decideDuel, backdateDuel, breakDuel };
