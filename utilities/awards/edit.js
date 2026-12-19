///
/// Changing a duel by hand before it is approved. cmd_EndDuel.js sends a click on the ✏️ Edit button here. Only a waiting post
/// with an award file has that button: a decided duel has to be undone or reopened first.
///   editDuel      the Edit button: asks what to change and why, then saves it. So far the only change is who won
///   changeWinner  makes the other character the winner, and works out what both earn again
///   placeMark     puts the "Manually updated" line in an embed: the approval post's, or the exp log post's
/// Every change is kept in the award's corrections, with its reason: { user, at, field, from, to, reason }. The reason is only in
/// the file, for DMs. The posts just say that the duel was changed, in one line however many changes there are, so they stay short.
///
const { EmbedBuilder } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { CAP, EDIT, LAYOUT, STATUS } = require('./constants.js');
const { askEdit } = require('./ask.js');
const { REFUSAL: COMMON, tell } = require('./posts.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { readAward, saveAward } = require('./store.js');
const { calculate } = require('./types/duel/calc.js');

/// What the clicking DM is told when nothing was changed. Only they see it
const REFUSAL =
{
	...COMMON,
	DECIDED: 'This duel has already been decided. Undo or reopen it first, then edit it.',
	DECIDING: 'This duel was cut off while being decided. Click Approve or Reject to finish that first.',
	ALREADY: (char) => `Someone else has already made ${char} the winner.`,
	UNCHANGED: 'Nothing was changed.',
};

///
/// The Edit button: ask what to change and why, then save it.
/// Works in three steps: read the award and check that it can still be changed, ask the DM, then lock the post, read and check
/// again, and save. Asking happens before the lock, so it holds up nobody, but the duel may be decided meanwhile.
/// @interaction: The click on Edit, already answered privately (deferReply)
///
async function editDuel(interaction)
{
	const { message, client, user } = interaction;
	// One click on a post at a time, as for every other button
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		const early = await whyNot(message, award);
		if (early)
			return await tell(interaction, early);

		// The menu offers everyone who isn't the winner now. Each option's value is the character's place in the award
		const winner = award.participants.find(p => p.win === true);
		const others = award.participants.filter(p => p !== winner);
		const changes = others.map(p => ({ ...EDIT.WINNER(p.char), value: String(award.participants.indexOf(p)) }));
		const answer = await askEdit(interaction, EDIT.QUESTION(winner.char), changes);
		if (!answer)
			return await tell(interaction, REFUSAL.UNCHANGED);

		// From here on, nobody else can decide or change the duel
		if (Mutex.test(message.id))
			return await tell(interaction, REFUSAL.BUSY);
		Mutex.lock(message.id);
		try
		{
			award = await readAward(message);
			const chosen = award.participants[Number(answer.value)];
			const late = await whyNot(message, award) ?? (chosen.win ? REFUSAL.ALREADY(chosen.char) : null);
			if (late)
				return await tell(interaction, late);
			changeWinner(award, chosen, { user: user.id, at: Date.now(), reason: answer.reason });
			// The file and the post's text in one edit. The buttons stay as they are
			await saveAward(message, award, { embeds: [editedPost(message.embeds[0], award)] });
		}
		finally
		{
			Mutex.unlock(message.id);
		}
		// The changed post says it all
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'edit', award });
		await tell(interaction, REFUSAL.FAILED);
	}
}

/// Why a duel can't be changed now: it is decided, or a decision was cut off part way and has to be finished first. null if it can
async function whyNot(message, award)
{
	if (award.status !== STATUS.PENDING)
		return REFUSAL.DECIDED;
	return await StatusStore.mongoStatus().get(message.id) ? REFUSAL.DECIDING : null;
}

///
/// Make a character the winner, whatever the HP says, and work out both sides' amounts again. Changes the award it is given.
/// @chosen: The new winner, one of the award's participants
/// @why: Who changed it, when, and the reason: { user, at, reason }
///
function changeWinner(award, chosen, { user, at, reason })
{
	const before = award.participants.find(p => p.win === true);
	for (const p of award.participants)
		p.win = p === chosen;
	calculate(award);
	award.corrections = [...(award.corrections ?? []), { user, at, field: 'winner', from: before.char, to: chosen.char, reason }];
}

///
/// The approval post after a change: the winner's and the loser's fields written again, which are its first two, and the
/// "Manually updated" line. The rest stays. The old Data link still has the first result, but a post with a file never uses it.
/// @embed: The post's embed as it is
///
function editedPost(embed, award)
{
	// The side in the shape the live bot's text needs
	const side = (won) =>
	{
		const p = award.participants.find(one => one.win === won);
		return { uid: p.user, char: p.char, level: p.level, rp: p.rp, hp: p.hp, maxHp: p.maxHp,
				 xp: { xp: p.reward.xp.calc, cap: CAP.DUEL.EXP[p.level] } };
	};
	const json = embed.toJSON();
	const fields = [...DuelUtils.sideFields(side(true), side(false)), ...json.fields.slice(2)];
	return placeMark(new EmbedBuilder({ ...json, fields }), award);
}

///
/// Put the "Manually updated" line in an embed's description, just above the spacer that ends it. Only once, and only if the award
/// was changed by hand.
/// @embed: The embed. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeMark(embed, award)
{
	const json = embed.toJSON();
	const text = json.description ?? '';
	if (!award.corrections || text.includes(EDIT.MARK))
		return new EmbedBuilder(json);
	// What was there before the spacer, if anything, then the mark, then the spacer again
	const before = text.replace(LAYOUT.SPACER, '').trim();
	return new EmbedBuilder({ ...json, description: [before, EDIT.MARK, LAYOUT.SPACER].filter(Boolean).join('\n') });
}

module.exports = { editDuel, changeWinner, placeMark };
