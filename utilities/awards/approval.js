///
/// The DM approval post of a duel, with its award in a file. Used when config.FEATURES.AWARDS.DUEL is "on":
///   sending    funcsDuel.js sends the post with the file on it
///   deciding   cmd_EndDuel.js sends a click on a post with a file here. Its daily cap is counted in the new cap record
///              (ledger.js), and its progress kept in a rewardStatus record (statusStore.js) until the file is saved.
///              Posts without a file use the old code, and the old cap (dailyExp)
///   undoing    the Undo button on an approved duel's post takes the approval back, and the duel waits for a DM again
///   backdating DEV only: the Day Back button moves a waiting duel back a day, for trying a late approval
///
const { ButtonStyle, ComponentType, EmbedBuilder, RESTJSONErrorCodes } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, LAYOUT, STATUS, THUMB } = require('./constants.js');
const { askRejection } = require('./ask.js');
const { createLedger } = require('./ledger.js');
const { reportFault } = require('./report.js');
const { awardDuel } = require('./shadow.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { toFile, hasAward, readAward, saveAward } = require('./store.js');
const time = require('./time.js');

/// The button that rejects a duel. Every other one approves it, with its own amounts
const REJECT = 'duel.decline';

/// What every duel button's id starts with. A rewardStatus record keeps only the rest, the action: 'approve', 'decline', 'winOnly'…
const PREFIX = 'duel.';

/// The row of buttons an approved duel's post gets: Undo, to take the approval back
const UNDO_ROW =
{
	type: ComponentType.ActionRow,
	components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, emoji: { name: '↩️' }, label: 'Undo', custom_id: 'duel.undo' }],
};

/// What the clicking DM is told when the click can't go through, or went another way than they clicked. Only they see it
const REFUSAL =
{
	BUSY: 'Another click on this duel is being handled. Try again in a moment.',
	DECIDED: 'This duel has already been decided.',
	FAILED: 'Something went wrong, and the debug channel has the details.',
	AGAIN: 'Click any button again to finish it. It carries on with the button that was clicked first.',
	CARRIED_ON: (button) => `This duel was already being decided with \`${button}\`, so that was finished instead.`,
	NOT_APPROVED: 'This duel isn\'t approved, so there is nothing to undo.',
	NOT_REJECTED: 'Nothing was rejected: the duel is still waiting for a DM.',
	UNDO_AGAIN: 'Click Undo again to finish undoing it.',
};

///
/// Send the approval post with the award file on it. Never throws: the duel is already closed by now, so the post has to reach
/// the DMs either way.
/// Works in two steps: work out the award, then send the post with its file.
/// @channel: The DMs' channel
/// @post: The post as the live bot wrote it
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
		return await channel.send({ ...post, files: [toFile(award)] });
	}
	catch (error)
	{
		// For example, the bot isn't allowed to attach files in that channel
		await reportFault(error, { client, type: 'duel', channel: closed.channel, step: 'send', award });
		return null;
	}
}

///
/// Approve or reject a duel from the award file on its post. The old code makes the exp log post and the reaction, and for the
/// preset buttons (👑 ⏸️ 💀 🔀) still asks for the reason in the channel. This adds what the file needs: one click at a time, the
/// file read fresh, Reject's private menu (ask.js), the daily cap from the cap record, and the decision saved, with an Undo button
/// on an approved duel.
/// Works in four steps: check that the duel is still waiting, start a rewardStatus record with this button's action (for Reject,
/// once the DM has answered the menu, and with the answer), decide it, then save the result in the post's last edit
/// (finishDecision) and delete the record. The file is edited only that once. Once the exp log post is sent, the record notes it
/// and the reason it shows, so if it is cut off, for example by a restart, the next click carries it on with the same button and
/// doesn't post twice. A preset cut off before that asks for the reason again; a rejection already has its answer.
/// That is safe because the cap record counts a duel only once.
/// @interaction: The click, already answered privately (deferReply)
///
async function decideDuel(interaction)
{
	const { message, client } = interaction;
	// One click on a post at a time. Two quick clicks would otherwise count the exp twice
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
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
			return await tell(interaction, REFUSAL.DECIDED);
		}
		// Started before anything happens, so that a restart can't leave a half-approved duel looking untouched
		if (!record)
		{
			// Reject asks first how to explain it. Asking changes nothing, so Cancel or no answer leaves no record behind
			const answer = interaction.customId === REJECT ? await askRejection(interaction, 'duel') : {};
			if (!answer)
				return await tell(interaction, REFUSAL.NOT_REJECTED);
			const action = interaction.customId.slice(PREFIX.length);
			record = await status.start({ awardId: message.id, action, by: interaction.user.id, at: Date.now(), ...answer });
		}

		// The exp log post sent before a restart, if it is still there. The reason, once known: shown by that post, or answered in
		// the reject menu. undefined until then, so that a preset button still asks for it
		const log = record.log ? await fetchMessage(client, record.log) : null;
		const progress = { log, reason: record.reason, silent: record.silent === true, note: (fields) => status.note(message.id, fields) };

		// The button of the first click, which may be an earlier one that was cut off. The DM clicking now is asked for the reason
		const button = PREFIX + record.action;
		const result = await DuelUtils.approveDuel(message, interaction.user, button, toLiveData(award),
			(winner, loser) => capSides(award, message.id, button, [winner, loser]),
			(view, duelData, logPost) => finishDecision(message, award, { button, by: record.by, at: record.at }, view,
				{ duelData, logPost }),
			progress);
		if (!result)
			throw new Error('The daily cap could not be updated');
		// The file says it all now, reaction included
		await status.remove(message.id);

		// Only say something if this click went another way than it asked for
		if (button !== interaction.customId)
			await tell(interaction, REFUSAL.CARRIED_ON(button));
		else
			await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, step: 'approve', award });
		// If it got as far as starting a record, say that another click finishes it
		await tell(interaction, record ? `${REFUSAL.FAILED}\n${REFUSAL.AGAIN}` : REFUSAL.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Undo an approved duel from the award file on its post: give back the daily cap it used, delete its exp log post and the bot's
/// reaction on the initiative post, then put the approval post back as it was before approval, with its buttons, so that it can
/// be approved again.
/// Works in two steps: take everything back, then put the post back in one edit with the file saying it is waiting again. Until
/// that edit the file still says approved and the Undo button stays on the post. Each step does nothing the second time, so if a
/// restart cuts it off, the next click on Undo starts again from the top and finishes it.
/// @interaction: The click on Undo, already answered privately (deferReply)
///
async function undoDuel(interaction)
{
	const { message, client } = interaction;
	// The same lock as approving, so that an Undo and an Approve can't run at once
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		if (award.status !== STATUS.APPROVED)
			return await tell(interaction, REFUSAL.NOT_APPROVED);
		// A record left over from approving, if the bot stopped after its last edit. Approving again must start afresh, not
		// carry on with this one's action, exp log post and reason. The reaction it may not have added is taken off below anyway
		await StatusStore.mongoStatus().remove(message.id);

		// Give back the cap, under the same post the approval counted it under
		const entries = award.participants.map(p => ({ user: p.user, char: p.char }));
		await createLedger().release({ awardId: message.id, type: 'duel', closedAt: award.loggedAt, entries });
		// Take back what the approval posted
		const { log, button } = award.decision;
		await deleteMessage(client, log);
		const [{ channel, start }] = award.sources;
		await removeReaction(client, { channel, id: start }, DuelUtils.decisionLabel(button).emoji);

		// Waiting for a DM again: no decision, and no exp given yet. Worked out before the decision is cleared, which it needs
		const view = pendingView(message, award);
		award.status = STATUS.PENDING;
		delete award.decision;
		for (const p of award.participants)
			delete p.reward.xp.applied;
		await saveAward(message, award, view);
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, step: 'undo', award });
		// If it stopped while the duel was still approved, part of it may be undone already, and another click finishes it
		await tell(interaction, award?.status === STATUS.APPROVED ? `${REFUSAL.FAILED}\n${REFUSAL.UNDO_AGAIN}` : REFUSAL.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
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
	const initiative = await fetchMessage(client, { channel, id: start });
	await initiative?.react(DuelUtils.decisionLabel(PREFIX + record.action).emoji);
	await status.remove(record.awardId);
}

///
/// The approval post as it was before the duel was approved: the same text without the decision's field, the footer that says
/// what the buttons do, and the buttons back. The decision's field is the one that links to the exp log post, which is how it is
/// found
/// @message: The DM approval post
/// @award: The award, still with its decision
/// → { embeds, components }
///
function pendingView(message, award)
{
	const embed = EmbedBuilder.from(message.embeds[0]);
	const fields = (embed.data.fields ?? []).filter(field => !field.value.includes(award.decision.log.id));
	embed.setFields(fields).setFooter({ text: DuelUtils.approvalFooter(time.toServerClock(award.loggedAt)) });
	return { embeds: [embed], components: DuelUtils.getApprovalButtons() };
}

///
/// A message the bot needs again, or null if it is gone: deleted, or its channel deleted. Anything else is a real fault
/// @where: { channel, id }, both ids
///
async function fetchMessage(client, { channel, id })
{
	try
	{
		const found = await client.channels.fetch(channel);
		return await found.messages.fetch(id);
	}
	catch (error)
	{
		if (error?.code === RESTJSONErrorCodes.UnknownMessage || error?.code === RESTJSONErrorCodes.UnknownChannel)
			return null;
		throw error;
	}
}

/// Delete a message, unless it is gone already, for example by an Undo cut off after it deleted it
async function deleteMessage(client, where)
{
	const found = await fetchMessage(client, where);
	await found?.delete();
}

/// Take the bot's own reaction off a message. Nothing happens if it isn't there, or if the message is gone
async function removeReaction(client, where, emoji)
{
	const found = await fetchMessage(client, where);
	await found?.reactions.resolve(emoji)?.users.remove(client.user.id);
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
	try
	{
		const award = await readAward(message);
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
		await reportFault(error, { client: interaction.client, type: 'duel', channel: message.channelId, step: 'backdate' });
		await tell(interaction, REFUSAL.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// The daily cap for both sides of a duel, from the cap record. Each is counted on the day the duel was closed, and only once
/// however often this runs for the same post.
/// A rejected duel uses none of the cap, so a duel that is rejected and later reopened is counted when it is approved.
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
/// The award in the shape the old approval code reads from the Data link
/// → { winner, loser, command, logDate, channel, id }: each side is { uid, char, level, xp: { xp, cap } }. logDate is on the
///   server clock, as the old code keeps it, so its footers show the same time
///
function toLiveData(award)
{
	const side = (p) => ({ uid: p.user, char: p.char, level: p.level, xp: { xp: p.reward.xp.calc, cap: CAP.DUEL.EXP[p.level] } });
	const winner = award.participants.find(p => p.win === true);
	const loser = award.participants.find(p => p.win === false);
	// The post is only sent with a file once the winner is known, so this would be a bug
	if (!winner || !loser)
		throw new Error('The award has no winner and loser');
	const [{ channel, start }] = award.sources;
	return { winner: side(winner), loser: side(loser), command: 'duel', logDate: time.toServerClock(award.loggedAt), channel, id: start };
}

///
/// The approval post's last edit when a duel is decided: its new text, with the decision saved in its file in the same edit, so
/// the two can't disagree. An approved duel gets the Undo button. A rejected one gets no button.
/// The decision is written on a copy, so that if the edit fails, the award in memory still says it is waiting
/// @message: The DM approval post
/// @award: The award as read, still waiting
/// @click: The first click, from the rewardStatus record: { button, by, at }
/// @view: The post's new text from the old code: { embeds, components }
/// @result: What the old approval code has by then: { duelData, logPost }. logPost is null for a silent rejection
///
async function finishDecision(message, award, click, view, result)
{
	const decided = structuredClone(award);
	saveDecision(decided, click, result);
	const components = decided.status === STATUS.APPROVED ? [UNDO_ROW] : [];
	return await saveAward(message, decided, { ...view, components });
}

///
/// Write the decision on the award.
///   status                 approved, or rejected for ❌
///   decision               which button, who and when, from the first click (the record); where the exp log post is (null for
///                          a silent rejection, which has none); and for the other buttons the reason (null without one)
///   comments               a rejection's reason, if it has one: { user, text, at, reject: true }. A note (Duel 9) is the same
///                          without `reject`, and Reopen takes the rejection's off again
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
		// Older files have no comments yet
		if (duelData.comment)
			(award.comments ??= []).push({ user: by, text: duelData.comment, at, reject: true });
	}
	else
	{
		award.status = STATUS.APPROVED;
		award.decision = { button, by, at, reason: duelData.comment ?? null, log };
	}
	// 🔀 swaps the winner and the loser, so each character is found by name
	for (const p of award.participants)
	{
		const side = [duelData.winner, duelData.loser].find(s => s.uid === p.user && s.char === p.char);
		p.reward.xp.applied = side?.xp.xp ?? 0;
	}
}

/// Tell the DM who clicked why nothing happened, or what happened instead
async function tell(interaction, text)
{
	await interaction.editReply({ embeds: [{ description: `${text}\n${LAYOUT.SPACER}`, thumbnail: { url: THUMB.DUEL } }] });
}

module.exports = { sendWithAward, decideDuel, undoDuel, backdateDuel };
