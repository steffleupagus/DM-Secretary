///
/// The DM approval post of a duel, with its award in a file. Used when config.FEATURES.AWARDS.DUEL is "on":
///   sending    funcsDuel.js sends the post with the file on it
///   deciding   cmd_EndDuel.js sends a click on a post with a file here. Its daily cap is counted in the new cap record
///              (ledger.js), and its progress kept in a rewardStatus record (statusStore.js) until the file is saved.
///              Posts without a file use the old code, and the old cap (dailyExp)
///   testing    DEV only: the Day Back button moves a waiting duel back a day, for trying a late approval, and the Break button
///              breaks on purpose, for trying the error report
/// Undo and Reopen, which take a decision back, are in undo.js, the Note button in notes.js, and the Edit button in edit.js.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, NOTE, STATUS } = require('./constants.js');
const { askRejection } = require('./ask.js');
const { placeMark, placeReminder } = require('./edit.js');
const { createLedger } = require('./ledger.js');
const { noteOf, placeNote, setNote } = require('./notes.js');
const { REFUSAL: COMMON, addReaction, fetchMessage, tell } = require('./posts.js');
const { effective } = require('./record.js');
const { reportFault } = require('./report.js');
const { awardDuel } = require('./shadow.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { toFile, hasAward, readAward, saveAward } = require('./store.js');
const time = require('./time.js');

/// The two buttons that decide a duel. Posts made before Edit replaced them can still show four more, 👑 ⏸️ 💀 🔀, which only bring
/// the post's buttons up to date (replaceButtons)
const APPROVE = 'duel.approve', REJECT = 'duel.decline';

/// What every duel button's id starts with. A rewardStatus record keeps only the rest, the action: 'approve' or 'decline'
const PREFIX = 'duel.';

/// The buttons a decided duel's post gets: one to take the decision back (undo.js), Undo for an approved duel and Reopen for a
/// rejected one, and Note (notes.js)
const UNDO_ROW = buttonRow('Undo', 'duel.undo');
const REOPEN_ROW = buttonRow('Reopen', 'duel.reopen');

/// A row with one ↩️ button, and the Note button
function buttonRow(label, custom_id)
{
	return { type: ComponentType.ActionRow,
			 components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, emoji: { name: '↩️' }, label, custom_id }, NOTE.BUTTON] };
}

/// What the clicking DM is told when the click can't go through, or went another way than they clicked. Only they see it
const REFUSAL =
{
	...COMMON,
	DECIDED: 'This duel has already been decided.',
	AGAIN: 'Click any button again to finish it. It carries on with the button that was clicked first.',
	CARRIED_ON: (button) => `This duel was already being decided with \`${button}\`, so that was finished instead.`,
	NOT_REJECTED: 'Nothing was rejected.',
	NOTE_CHANGED: 'Someone else changed the note while you were writing. Click Reject again to see it.',
	REPLACED: 'Nothing was decided. ✏️ Edit has replaced that button, and the post now has the new buttons. Staff, Moderators and Builders '
		+ 'can use Edit to change who won, make it a draw, or set someone\'s exp. Then approve the duel.',
	GONE: 'The approval post was deleted meanwhile, so this can\'t be finished. Check the exp log for what was already given.',
};

///
/// Send the approval post with the award file on it. Never throws: the duel is already closed by now, so the post has to reach
/// the DMs either way.
/// Works in two steps: work out the award, then send the post with its file, and the footer for a post with one.
/// @channel: The DMs' channel
/// @post: The post as the live bot wrote it. It is not changed, as it is sent without a file if this fails
/// @closed, @details: The duel, see awardDuel in shadow.js
/// → the sent message, or null if it couldn't be sent with a file. The live bot then sends the post without one
///
async function sendWithAward(channel, post, { client, closed, details })
{
	// If there is none, awardDuel has already told the debug channel why
	const award = await awardDuel(client, closed, details);
	if (!award)
		return null;
	try
	{
		const embeds = post.embeds.map(embed => withFooter(embed, closed.logDate));
		return await channel.send({ ...post, embeds, files: [toFile(award)] });
	}
	catch (error)
	{
		// For example, the bot isn't allowed to attach files in that channel
		await reportFault(error, { client, type: 'duel', channel: closed.channel, step: 'send', award });
		return null;
	}
}

/// A copy of an approval post's embed, with the footer of a waiting post that has an award file
/// @logDate: When the duel was closed, on the server clock
function withFooter(embed, logDate)
{
	return EmbedBuilder.from(embed).setFooter({ text: DuelUtils.approvalFooter(logDate, true) });
}

///
/// A click on Approve or Reject, or on one of the four old buttons. Reject first asks how to explain it (askFirst). Asking happens
/// before the lock, so it holds up nobody, even if the DM leaves the pop-up open. Then the duel is decided (decideLocked).
/// @interaction: The click, already answered privately (deferReply)
///
async function decideDuel(interaction)
{
	if (interaction.customId !== REJECT)
		return await decideLocked(interaction);
	const asked = await askFirst(interaction);
	if (asked)
		await decideLocked(interaction, asked);
}

///
/// Ask the DM who clicked Reject how to explain it (askRejection in ask.js). Changes nothing, so Cancel or no answer leaves the duel
/// as it was. Nothing is asked if the duel is decided already, or a decision was cut off part way: decideLocked deals with those.
/// @interaction: The click on Reject
/// → { answer, seenAt }: the DM's answer, or null if nothing was asked, and when the note shown in the pop-up was saved, or null if
///   there was none. null if there is nothing left to do, and the DM has been told why
///
async function askFirst(interaction)
{
	const { message, client } = interaction;
	// Don't let a DM type a reason while another click is deciding the duel
	if (Mutex.test(message.id))
	{
		await tell(interaction, REFUSAL.BUSY);
		return null;
	}
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		const note = noteOf(award);
		const seenAt = note?.at ?? null;
		if (award.status !== STATUS.PENDING || await StatusStore.mongoStatus().get(message.id))
			return { answer: null, seenAt };

		const answer = await askRejection(interaction, 'duel', note?.text ?? null);
		if (answer)
			return { answer, seenAt };
		await tell(interaction, REFUSAL.NOT_REJECTED);
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'reject', award });
		await tell(interaction, REFUSAL.FAILED);
	}
	return null;
}

///
/// Approve or reject a duel from the award file on its post. The old code makes the exp log post and the reaction. This adds what
/// the file needs: one click at a time, the file read fresh, a rejection's reason as the duel's note (notes.js), the daily cap from
/// the cap record, and the decision saved, with an Undo button on an approved duel.
/// Works in four steps: check that the duel is still waiting, start a rewardStatus record with this button's action (for Reject,
/// with the DM's answer), decide it, then save the result in the post's last edit (finishDecision) and delete the record. The file
/// is edited only that once. Once the exp log post is sent, the record notes it, so if it is cut off, for example by a restart, the
/// next click carries it on with the same button and doesn't post twice. A rejection already has its answer. That is safe because
/// the cap record counts a duel only once.
/// @interaction: The click, already answered privately (deferReply)
/// @answer, @seenAt: For Reject, what askFirst gave back
///
async function decideLocked(interaction, { answer = null, seenAt = null } = {})
{
	const { message, client } = interaction;
	// Whether the record is this click's own. If not, a reason the DM typed isn't used, so they get it back to copy
	let isOwn = false;
	const reply = (text) => tell(interaction, answer?.reason && !isOwn ? `${text}\n\n${REFUSAL.COPY('reason', answer.reason)}` : text);
	// One click on a post at a time. Two quick clicks would otherwise count the exp twice
	if (Mutex.test(message.id))
		return await reply(REFUSAL.BUSY);
	Mutex.lock(message.id);
	const status = StatusStore.mongoStatus();
	// Kept outside the try, so that an error report can attach the award, and the DM can be told whether a record was started
	let award = null, record = null;
	try
	{
		award = await readAward(message);
		record = await status.get(message.id);
		// Decided already. A record left over means the bot stopped after the last edit, so what came after it is finished first
		if (award.status !== STATUS.PENDING)
		{
			if (record)
				await finishLeftover(client, award, record, status);
			return await reply(REFUSAL.DECIDED);
		}
		// Started before anything happens, so that a restart can't leave a half-approved duel looking untouched
		if (!record)
		{
			// One of the four old buttons, on a post from before Edit replaced them
			if (![APPROVE, REJECT].includes(interaction.customId))
			{
				await replaceButtons(message, award);
				return await tell(interaction, REFUSAL.REPLACED);
			}
			// The decision that kept askFirst from asking has just been finished or undone, so another click can start afresh
			if (interaction.customId === REJECT && !answer)
				return await reply(REFUSAL.BUSY);
			// The typed reason replaces the note, which must still be the one the pop-up showed. Otherwise it would be lost unseen
			if (answer?.reason && (noteOf(award)?.at ?? null) !== seenAt)
				return await reply(REFUSAL.NOTE_CHANGED);
			const action = interaction.customId.slice(PREFIX.length);
			record = await status.start({ awardId: message.id, action, by: interaction.user.id, at: Date.now(), ...answer });
			isOwn = true;
		}

		// The button of the first click, which may be an earlier one that was cut off. That can even be one of the four old buttons,
		// if the bot was updated in between: it is still finished with its own amounts, as the cap may have counted them already
		const button = PREFIX + record.action;
		const rejecting = button === REJECT;
		// The reason typed for a rejection becomes the note. Without one, the note stays as it was. Saved with the decision
		if (rejecting && record.reason)
			setNote(award, { user: record.by, text: record.reason, at: record.at });

		// What approveDuel carries on with:
		//   log       the exp log post sent before a restart, if it is still there
		//   reason    none: a rejection's is the note, and an approval has none. Only one of the four old buttons can have one, if it
		//             was cut off after its exp log post, which shows it
		//   note      keeps the exp log post in the record. A rejection's reason is in there from the start, and stays
		//   showNote  adds the note to a new exp log post, and the "Manually updated" line if a DM changed the duel (edit.js).
		//             An approval also reminds players to run !xp if their level was corrected (edit.js)
		const progress =
		{
			log: record.log ? await fetchMessage(client, record.log) : null,
			reason: rejecting ? null : record.reason ?? null,
			silent: record.silent === true,
			note: ({ log, reason }) => status.note(message.id, rejecting ? { log } : { log, reason }),
			showNote: (embed) =>
			{
				const marked = placeMark(embed, award);
				return placeNote(rejecting ? marked : placeReminder(marked, award), award);
			},
		};
		// The post names the DM whose decision it is, as the file does, also when someone else's click finishes it
		const result = await DuelUtils.approveDuel(message, { id: record.by }, button, toLiveData(award),
			(winner, loser) => capSides(award, message.id, button, [winner, loser]),
			(view, duelData, logPost) => finishDecision(message, award, { button, by: record.by, at: record.at }, view,
				{ duelData, logPost }),
			progress);
		if (!result)
			throw new Error('The daily cap could not be updated');
		// The duel is decided and saved now. If the record can't be deleted, that is only reported: telling the DM to click again would
		// be wrong, as the post now has Undo. A record left over does no harm: Note ignores it, and Undo and Reopen delete it
		await status.remove(message.id).catch(error =>
			reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'tidy', award }));

		// Only say something if this click went another way than it asked for, or its reason wasn't used
		if (button !== interaction.customId || (answer?.reason && !isOwn))
			await reply(REFUSAL.CARRIED_ON(button));
		else
			await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'approve', award });
		// If the post is gone, say so. Otherwise, if it got as far as starting a record, say that another click finishes it
		const next = await forgetIfGone(client, message, status) ? `\n${REFUSAL.GONE}` : record ? `\n${REFUSAL.AGAIN}` : '';
		await reply(REFUSAL.FAILED + next);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

/// Give a waiting post from before Edit replaced 👑 ⏸️ 💀 🔀 the buttons and the footer that posts get now. Its award stays as it is
async function replaceButtons(message, award)
{
	const embeds = [withFooter(message.embeds[0], time.toServerClock(award.loggedAt))];
	await message.edit({ embeds, components: DuelUtils.getApprovalButtons(true) });
}

///
/// After a decision failed: delete its record, if it has one, if the approval post is gone. handlers/message/approvalPostMsg.js does
/// that when a post is deleted, but a record can be started just after, by a click that was already running. Never throws.
/// → whether the post is gone and no record is left
///
async function forgetIfGone(client, message, status)
{
	try
	{
		if (await fetchMessage(client, { channel: message.channelId, id: message.id }))
			return false;
		await status.remove(message.id);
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
async function finishLeftover(client, award, record, status)
{
	const [{ channel, start }] = award.sources;
	await addReaction(client, { channel, id: start }, DuelUtils.decisionLabel(PREFIX + record.action).emoji);
	await status.remove(record.awardId);
}

///
/// DEV only (cmd_EndDuel.js checks): move a waiting duel's close time in its award file back one day, so that it counts on the
/// day before. Approving it then works as a late approval does, without waiting for the reset. Each click goes back another day.
/// The post's footer still shows when the duel was really closed.
/// @interaction: The click on the post's Day Back button, already answered privately (deferReply)
///
async function backdateDuel(interaction)
{
	const { message } = interaction;
	if (!hasAward(message))
		return await tell(interaction, 'This post has no award file, so it has no close time to move.');
	// The same lock as approving, so that this can't change the file while a DM approves it
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		// Once a DM has clicked, the day it counts on may already be in the cap record. A duel being approved still has a
		// waiting file, but has a record
		if (award.status !== STATUS.PENDING || await StatusStore.mongoStatus().get(message.id))
			return await tell(interaction, REFUSAL.DECIDED);
		award.loggedAt -= 24 * 60 * 60 * 1000;
		await saveAward(message, award, {});
		await tell(interaction, `Moved back a day: this duel now counts on ${dayName(time.dayKey(award.loggedAt))}.`);
	}
	catch (error)
	{
		await reportFault(error, { client: interaction.client, type: 'duel', channel: message.channelId, post: message.url, step: 'backdate', award });
		await tell(interaction, REFUSAL.FAILED);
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
		award = await readAward(message);
		throw new Error('Broken on purpose with the Break (DEV) button');
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'break', award });
		await tell(interaction, REFUSAL.FAILED);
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
async function capSides(award, awardId, button, sides)
{
	if (button === REJECT)
		return sides;
	// The cap record counts in parts of the per-duel limit. Levels 0-2 have a limit of 0, and earn nothing
	const limitOf = (level) => CAP.DUEL.EXP[level] ?? 0;
	const entries = sides.map(s => ({ user: s.uid, char: s.char, earned: limitOf(s.level) > 0 ? s.xp.xp / limitOf(s.level) : 0 }));
	const counted = await createLedger().charge({ awardId, type: 'duel', closedAt: award.loggedAt, entries });

	const reset = Math.floor(time.nextReset(award.loggedAt) / 1000);
	return sides.map((side, i) =>
	{
		const { earned } = entries[i], { prevMult, appliedMult } = counted[i], limit = limitOf(side.level);
		// Exp in whole numbers, scaled by how much of what they earned fitted under the cap
		const xp = earned > 0 ? Math.round(side.xp.xp * appliedMult / earned) : 0;
		return { ...side, xp: { xp, total: Math.round((prevMult + appliedMult) * limit), cap: limit * CAP.DUEL.DAY_MULT, reset } };
	});
}

///
/// A cap day ('YYYY-MM-DD') as read in DEV's Day Back reply, such as "Dec 14". Written out as text rather than a Discord timestamp, which
/// would show the date in each player's own time zone, and so the day before for some of them
///
function dayName(key)
{
	const [y, m, d] = key.split('-').map(Number);
	// Read in UTC, where Date.UTC puts the day, so the host's time zone can't change it
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

///
/// The award in the shape the old approval code reads from the Data link, with the exp set by hand where there is one
/// → { winner, loser, draw, command, logDate, channel, id }: each side is { uid, char, level, xp: { xp, cap } }. draw is true if a DM
///   made it a draw (edit.js). logDate is on the server clock, as the old code keeps it, so its footers show the same time
///
function toLiveData(award)
{
	const side = (p) => ({ uid: p.user, char: p.char, level: p.level, xp: { xp: effective(p, 'xp'), cap: CAP.DUEL.EXP[p.level] } });
	const winner = award.participants.find(p => p.win === true);
	const loser = award.participants.find(p => p.win === false);
	// The post is only sent with a file once the winner is known, so this would be a bug
	if (!winner || !loser)
		throw new Error('The award has no winner and loser');
	const [{ channel, start }] = award.sources;
	return { winner: side(winner), loser: side(loser), draw: award.meta?.draw === true, command: 'duel', logDate: time.toServerClock(award.loggedAt), channel, id: start };
}

///
/// The approval post's last edit when a duel is decided: its new text, with the decision saved in its file in the same edit, so
/// the two can't disagree. An approved duel gets the Undo button, and a rejected one the Reopen button (both in undo.js).
/// The note is put on the post again, because a rejection's reason may just have changed it.
/// The decision is written on a copy, so that if the edit fails, the award in memory still says it is waiting
/// @message: The DM approval post
/// @award: The award, still waiting, with its note as it should be saved
/// @click: The first click, from the rewardStatus record: { button, by, at }
/// @view: The post's new text from the old code: { embeds, components }
/// @result: What the old approval code has by then: { duelData, logPost }. logPost is null for a silent rejection
///
async function finishDecision(message, award, click, view, result)
{
	const decided = structuredClone(award);
	saveDecision(decided, click, result);
	const components = decided.status === STATUS.APPROVED ? [UNDO_ROW] : [REOPEN_ROW];
	return await saveAward(message, decided, { embeds: [placeNote(view.embeds[0], decided, 'Data')], components });
}

///
/// Write the decision on the award.
///   status                 approved, or rejected for ❌
///   decision               which button, who and when, from the first click (the record); where the exp log post is (null for
///                          a silent rejection, which has none). A rejection's reason is the note, which decideDuel has already
///                          put on the award. An approval's is null, unless one of the four old buttons was finished late
///   reward.xp.applied      each character's exp after the button and the daily cap
/// @click: The first click, from the rewardStatus record: { button, by, at }
/// @result: What the old approval code returned: { duelData, logPost }. logPost is null when nothing was posted
///
function saveDecision(award, { button, by, at }, { duelData, logPost })
{
	const log = logPost ? { channel: logPost.channelId, id: logPost.id } : null;
	if (button === REJECT)
	{
		award.status = STATUS.REJECTED;
		award.decision = { button, by, at, log };
	}
	else
	{
		award.status = STATUS.APPROVED;
		award.decision = { button, by, at, reason: duelData.comment ?? null, log };
	}
	// The winner is first here, but not always in the file, so each character is found by name
	for (const p of award.participants)
	{
		const side = [duelData.winner, duelData.loser].find(s => s.uid === p.user && s.char === p.char);
		p.reward.xp.applied = side?.xp.xp ?? 0;
	}
}

module.exports = { sendWithAward, decideDuel, backdateDuel, breakDuel };
