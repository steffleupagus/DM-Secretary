///
/// The DM approval post of a duel, with its award in a file. Used when config.FEATURES.AWARDS.DUEL is "on":
///   sending    funcsDuel.js sends the post with the file on it
///   deciding   cmd_EndDuel.js sends a click on a post with a file here. Its daily cap is counted in the new cap record
///              (ledger.js). Posts without a file use the old code, and the old cap (dailyExp)
///   undoing    the Undo button on an approved duel's post takes the approval back, and the duel waits for a DM again
///   backdating DEV only: the Day Back button moves a waiting duel back a day, for trying a late approval
///
const { ButtonStyle, ComponentType, EmbedBuilder, RESTJSONErrorCodes } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, LAYOUT, STATUS, THUMB } = require('./constants.js');
const { createLedger } = require('./ledger.js');
const { reportFault } = require('./report.js');
const { awardDuel } = require('./shadow.js');
const { toFile, hasAward, readAward, saveAward } = require('./store.js');
const time = require('./time.js');

/// The button that rejects a duel. Every other one approves it, with its own amounts
const REJECT = 'duel.decline';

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
	CUT_OFF: 'Approving this duel was cut off, perhaps by a restart, before the bot could carry it on. Part of it may have '
		+ 'happened already, so it can\'t simply be tried again. Check the exp log and tell a Builder.',
	FAILED: 'Something went wrong, and the debug channel has the details.',
	AGAIN: 'Click any button again to finish it. It carries on with the button that was clicked first.',
	CARRIED_ON: (button) => `This duel was already being decided with \`${button}\`, so that was finished instead.`,
	NOT_APPROVED: 'This duel isn\'t approved, so there is nothing to undo.',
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
/// Approve or reject a duel from the award file on its post. The old code still asks for the reason, and makes the exp log post
/// and the ✅ reaction. This adds what the file needs: one click at a time, the file read fresh, the daily cap from the cap
/// record, and the decision saved, with an Undo button on an approved duel.
/// Works in four steps: check that the duel is still waiting, mark it as being decided with this button, decide it, then save the
/// result in the post's last edit (finishDecision). If it is cut off before that, for example by a restart, the next click carries
/// it on with the same button.
/// That is safe because the cap record counts a duel only once. A duel marked by the bot before the cap record (it saved no
/// button) is refused instead (REFUSAL.CUT_OFF), because the old cap can't tell whether it was already counted.
/// @interaction: The click, already answered privately (deferReply)
///
async function decideDuel(interaction)
{
	const { message } = interaction;
	// One click on a post at a time. Two quick clicks would otherwise count the exp twice
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		// Cut off before: carry on with the button clicked then, if it was saved
		if (award.status === STATUS.APPROVING && !award.decision?.button)
			return await tell(interaction, REFUSAL.CUT_OFF);
		if (award.status !== STATUS.PENDING && award.status !== STATUS.APPROVING)
			return await tell(interaction, REFUSAL.DECIDED);

		// Saved before anything happens, so that a restart can't leave a half-approved duel looking untouched
		if (award.status === STATUS.PENDING)
		{
			award.status = STATUS.APPROVING;
			award.decision = { button: interaction.customId, by: interaction.user.id, at: Date.now() };
			await saveAward(message, award, {});
		}

		// The button of the first click, which may be an earlier one that was cut off. The DM clicking now is asked for the reason
		const { button } = award.decision;
		const result = await DuelUtils.approveDuel(message, interaction.user, button, toLiveData(award),
			(winner, loser) => capSides(award, message.id, button, [winner, loser]),
			(view, duelData, logPost) => finishDecision(message, award, view, { duelData, logPost }));
		if (!result)
			throw new Error('The daily cap could not be updated');

		// Only say something if this click went another way than it asked for
		if (button !== interaction.customId)
			await tell(interaction, REFUSAL.CARRIED_ON(button));
		else
			await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client: interaction.client, type: 'duel', channel: message.channelId, step: 'approve', award });
		// If it got as far as marking the duel, say that another click finishes it
		await tell(interaction, award?.status === STATUS.APPROVING ? `${REFUSAL.FAILED}\n${REFUSAL.AGAIN}` : REFUSAL.FAILED);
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
		// Once a DM has clicked, the day it counts on may already be in the cap record
		if (award.status !== STATUS.PENDING)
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
/// The decision is written on a copy, so that if the edit fails, the award in memory still says it is being decided
/// @message: The DM approval post
/// @award: The award as read, still being decided
/// @view: The post's new text from the old code: { embeds, components }
/// @result: What the old approval code has by then: { duelData, logPost }
///
async function finishDecision(message, award, view, result)
{
	const decided = structuredClone(award);
	saveDecision(decided, result);
	const components = decided.status === STATUS.APPROVED ? [UNDO_ROW] : [];
	return await saveAward(message, decided, { ...view, components });
}

///
/// Write the decision on the award.
///   status                 approved, or rejected for ❌
///   decision               adds the reason (null without one) and where the exp log post is. Which button, who and when were
///                          saved when the duel was marked, from the first click
///   reward.xp.applied      each character's exp after the button and the daily cap
/// @result: What the old approval code returned: { duelData, logPost }
///
function saveDecision(award, { duelData, logPost })
{
	award.status = award.decision.button === REJECT ? STATUS.REJECTED : STATUS.APPROVED;
	award.decision.reason = duelData.comment ?? null;
	award.decision.log = { channel: logPost.channelId, id: logPost.id };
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
