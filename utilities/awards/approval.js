///
/// The DM approval post of a duel, with its award in a file. Used when config.FEATURES.AWARDS.DUEL is "on":
///   sending    funcsDuel.js sends the post with the file on it
///   deciding   cmd_EndDuel.js sends a click on a post with a file here. Posts without one use the old code
///
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, STATUS, THUMB } = require('./constants.js');
const { reportFault } = require('./report.js');
const { awardDuel } = require('./shadow.js');
const { toFile, readAward, saveAward } = require('./store.js');

/// The button that rejects a duel. Every other one approves it, with its own amounts
const REJECT = 'duel.decline';

/// What the clicking DM is told when the click can't go through. Only they see it
const REFUSAL =
{
	BUSY: 'Another click on this duel is being handled. Try again in a moment.',
	DECIDED: 'This duel has already been decided.',
	CUT_OFF: 'Approving this duel was cut off, perhaps by a restart. Part of it may have happened already, so it can\'t simply be '
		+ 'tried again. Check the exp log and tell a Builder.',
	FAILED: 'Something went wrong, and the debug channel has the details.',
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
/// Approve or reject a duel from the award file on its post. The old code still does the work: the daily cap, the reason, the
/// exp log post and the ✅ reaction. This adds what the file needs: one click at a time, the file read fresh, and the decision saved.
/// Works in four steps: check that the duel is still waiting, mark it as being approved, approve it, then save the result.
/// If it is cut off between the second and the last step, the duel stays marked, and later clicks are refused (REFUSAL.CUT_OFF),
/// because the daily cap can't tell whether it was already counted. Carrying on safely comes with the cap record (Duel 6).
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
		if (award.status === STATUS.APPROVING)
			return await tell(interaction, REFUSAL.CUT_OFF);
		if (award.status !== STATUS.PENDING)
			return await tell(interaction, REFUSAL.DECIDED);

		// Saved before anything happens, so that a restart can't leave a half-approved duel looking untouched
		award.status = STATUS.APPROVING;
		await saveAward(message, award, {});

		const result = await DuelUtils.approveDuel(message, interaction.user, interaction.customId, toLiveData(award));
		if (!result)
			throw new Error('The daily cap could not be updated');

		saveDecision(award, interaction, result);
		await saveAward(message, award, {});
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client: interaction.client, type: 'duel', channel: message.channelId, step: 'approve', award });
		// If it got as far as marking the duel, say that it can't be tried again
		await tell(interaction, award?.status === STATUS.APPROVING ? `${REFUSAL.FAILED}\n${REFUSAL.CUT_OFF}` : REFUSAL.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// The award in the shape the old approval code reads from the Data link
/// → { winner, loser, command, logDate, channel, id }: each side is { uid, char, level, xp: { xp, cap } }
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
	return { winner: side(winner), loser: side(loser), command: 'duel', logDate: award.loggedAt, channel, id: start };
}

///
/// Write the decision on the award.
///   status                 approved, or rejected for ❌
///   decision               which button, who, when, the reason (null without one), and where the exp log post is
///   reward.xp.applied      each character's exp after the button and the daily cap
/// @result: What the old approval code returned: { duelData, logPost }
///
function saveDecision(award, interaction, { duelData, logPost })
{
	const button = interaction.customId;
	award.status = button === REJECT ? STATUS.REJECTED : STATUS.APPROVED;
	award.decision = {
		button, by: interaction.user.id, at: Date.now(), reason: duelData.comment ?? null,
		log: { channel: logPost.channelId, id: logPost.id },
	};
	// 🔀 swaps the winner and the loser, so each character is found by name
	for (const p of award.participants)
	{
		const side = [duelData.winner, duelData.loser].find(s => s.uid === p.user && s.char === p.char);
		p.reward.xp.applied = side?.xp.xp ?? 0;
	}
}

/// Tell the DM who clicked why nothing happened
async function tell(interaction, text)
{
	await interaction.editReply({ embeds: [{ description: text, thumbnail: { url: THUMB.DUEL } }] });
}

module.exports = { sendWithAward, decideDuel };
