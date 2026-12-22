///
/// Changing a duel by hand before it is approved. cmd_EndDuel.js sends a click on the ✏️ Edit button here. Only a waiting post
/// with an award file has that button: a decided duel has to be undone or reopened first. Only Staff, Moderators and Builders
/// may use it.
///   editDuel       the Edit button: asks what to change and why, then saves it
///   changeOutcome  Change Outcome: makes another character the winner, or the duel a draw, and works out what both earn from the
///                  start. Also Recalculate, in this menu and Set Exp's: the same, with the winner by HP
///   setExp         Set Exp: sets one character's exp, or goes back to the calculated one
///   setLevel       Level Correction: sets one character's level for this duel, and works out what both earn again
///   placeMark      puts the "Manually updated" line in an embed, or takes it out: the approval post's, or the exp log post's
///   placeReminder  adds a line to the exp log post for a character whose level was corrected: run !xp
/// Taking changes back, also in Edit's menu, is in reverse.js.
/// Every change is kept in the award's corrections, with its reason: { user, at, field, from, to, reason }. The reason is only in
/// the file, for DMs. The posts just say that the duel was changed, in one line however many changes there are, so they stay short.
///
const { EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const Utils = require('../utilFuncs.js');
const { CAP, EDIT, LAYOUT, STATUS } = require('./constants.js');
const { askEdit } = require('./ask.js');
const { REFUSAL: COMMON, tell } = require('./posts.js');
const { effective } = require('./record.js');
const { reportFault } = require('./report.js');
const { clearAll, mayReverse, reverseKinds, reverseLatest } = require('./reverse.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { readAward, saveAward } = require('./store.js');
const { calculate, lastStanding } = require('./types/duel/calc.js');

/// The highest level a character can have: the last one in the exp table
const MAX_LEVEL = CAP.DUEL.EXP.length - 1;

/// Who may edit a duel. Everyone else who sees the approval post can still approve, reject and write the note
const EDITORS = [config.role.Staff, config.role.Moderator, config.role.Builder];

/// What the person who clicked is told when nothing was changed. Only they see it
const REFUSAL =
{
	...COMMON,
	NOT_ALLOWED: 'Only Staff, Moderators and Builders can edit a duel.',
	DECIDED: 'This duel has already been decided. Undo or reopen it first, then edit it.',
	DECIDING: 'This duel was cut off while being decided. Click Approve or Reject to finish that first.',
	CHANGED: 'Someone else changed this duel while you were answering. Click Edit again to see it.',
	BAD_AMOUNT: 'That isn\'t an amount of exp, so nothing was changed. Type a whole number up to 99,999, such as `450`.',
	BAD_LEVEL: `That isn't a level, so nothing was changed. Type a whole number from 1 to ${MAX_LEVEL}.`,
	NO_EXP: 'That character\'s level can\'t earn exp from duels, so nothing was changed. If the level is wrong, fix it with Level '
		+ 'Correction first.',
	SAME: 'That is what it was already, so nothing was changed.',
	UNSETTLED: 'The HP doesn\'t show who won, because both or neither are still standing, so nothing was changed. Pick the winner with '
		+ 'Change Outcome instead.',
	NOT_YOURS: 'Cannot reverse someone else\'s change, so nothing was changed. Only Moderators and Builders can do that.',
	UNCHANGED: 'Nothing was changed.',
};

///
/// The Edit button: ask what to change and why, or what to take back, then save it.
/// Works in three steps: check who clicked and that the duel can still be changed, ask, then lock the post, read and check it
/// again, and save. Asking happens before the lock, so it holds up nobody, but the duel may be decided or changed meanwhile.
/// @interaction: The click on Edit, already answered privately (deferReply)
///
async function editDuel(interaction)
{
	const { message, client, user } = interaction;
	if (!Utils.hasAnyRole(interaction.member, EDITORS))
		return await tell(interaction, REFUSAL.NOT_ALLOWED);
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

		const answer = await askEdit(interaction, [...kindsFor(award), ...reverseKinds(award)]);
		if (!answer)
			return await tell(interaction, REFUSAL.UNCHANGED);
		if (answer.who === EDIT.RECALCULATE().value && !lastStanding(award.participants))
			return await tell(interaction, REFUSAL.UNSETTLED);
		// Set Exp for a character who can't earn any. Recalculate, in the same menu, isn't for one character, so it finds nobody here
		const person = answer.what === EDIT.EXP.value ? award.participants[Number(answer.who)] : null;
		if (person && !canEarn(person))
			return await tell(interaction, REFUSAL.NO_EXP);
		// The changes that would be taken back: the latest, all of them, or none for any other choice
		const undone = answer.what === EDIT.REVERSE.value ? award.corrections.slice(-1)
			: answer.what === EDIT.CLEAR.value ? award.corrections : [];
		if (!mayReverse(interaction.member, user.id, undone))
			return await tell(interaction, REFUSAL.NOT_YOURS);
		// The typed number: a level for Level Correction, otherwise exp
		const isLevel = answer.what === EDIT.LEVEL.value;
		const amount = answer.amount === null ? null : isLevel ? parseLevel(answer.amount) : parseExp(answer.amount);
		if (Number.isNaN(amount))
			return await tell(interaction, isLevel ? REFUSAL.BAD_LEVEL : REFUSAL.BAD_AMOUNT);

		// From here on, nobody else can decide or change the duel
		if (Mutex.test(message.id))
			return await tell(interaction, REFUSAL.BUSY);
		Mutex.lock(message.id);
		try
		{
			// Read again. If the changes aren't the same as when the menu was shown, this one was made without seeing that. They are
			// compared whole, because one taken back and another made would leave as many as before
			const seen = JSON.stringify(award.corrections);
			award = await readAward(message);
			const late = await whyNot(message, award) ?? (JSON.stringify(award.corrections) !== seen ? REFUSAL.CHANGED : null);
			if (late)
				return await tell(interaction, late);

			if (!makeChange(award, answer, amount, user.id))
				return await tell(interaction, REFUSAL.SAME);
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
/// Do what was picked in Edit's menus. Changes the award it is given.
/// @answer: What askEdit gave back
/// @amount: The typed exp or level as a number, or null
/// @user: The id of who picked it
/// → false if nothing was changed, because it was like that already
///
function makeChange(award, { what, who, reason }, amount, user)
{
	// Taking back always changes something: it is only offered for a duel that was changed
	if (what === EDIT.REVERSE.value)
	{
		reverseLatest(award);
		return true;
	}
	if (what === EDIT.CLEAR.value)
	{
		clearAll(award);
		return true;
	}
	// For whom: the character's place in the award, a draw, or Recalculate, which is the same change in Change Outcome's menu and Set Exp's
	const recalculating = who === EDIT.RECALCULATE().value;
	const chosen = recalculating ? lastStanding(award.participants)
		: who === EDIT.DRAW.value ? null : award.participants[Number(who)];
	const why = { user, at: Date.now(), reason };
	if (what === EDIT.LEVEL.value)
		return setLevel(award, chosen, amount, why);
	return recalculating || what === EDIT.OUTCOME.value
		? changeOutcome(award, chosen, why, recalculating) : setExp(award, chosen, amount, why);
}

/// Whether a character's level can earn exp from duels. Levels 0-2 have a limit of 0, so approving would cut any exp set for them to 0
function canEarn({ level })
{
	return CAP.DUEL.EXP[level] > 0;
}

///
/// What Edit's menus offer: Change Outcome and Set Exp, each with every character and Recalculate, and a draw for the outcome. Then
/// Level Correction, with only the characters. A character's value is their place in the award
/// → the kinds of change, as askEdit takes them
///
function kindsFor(award)
{
	const winners = award.participants.map((p, i) => ({ ...EDIT.WINNER(p.char, p.win, award.meta.draw), value: String(i) }));
	const amounts = award.participants.map((p, i) =>
	{
		const { calc, override } = p.reward.xp;
		// The box starts with the amount set by hand, if there is one. Emptying it goes back to the calculated one
		const amount = { label: EDIT.AMOUNT(calc), value: override === undefined ? null : String(override) };
		const option = { ...EDIT.AMOUNT_OF(p.char, calc, override), value: String(i), amount };
		// For a level that can't earn any, the menu says so, and nothing more is asked
		return canEarn(p) ? option : { ...option, description: EDIT.NO_EXP(p.level), blocked: true };
	});
	// The box starts with the level as it is
	const levels = award.participants.map((p, i) => ({ ...EDIT.LEVEL_OF(p.char, p.level), value: String(i),
		amount: { label: EDIT.NEW_LEVEL(MAX_LEVEL), value: String(p.level) } }));
	// If the HP doesn't show who won, the menu says so, and no reason is asked
	const byHp = lastStanding(award.participants);
	const recalculate = { ...EDIT.RECALCULATE(byHp?.char), blocked: !byHp };
	return [{ ...EDIT.OUTCOME, people: [...winners, EDIT.DRAW, recalculate] }, { ...EDIT.EXP, people: [...amounts, recalculate] },
			{ ...EDIT.LEVEL, people: levels }];
}

///
/// Read typed exp: a whole number such as "1200" or "1,200". At most five digits, to catch typing mistakes: the most a duel gives
/// is 5,700. "1,5" is refused, because it could mean 15 or 1.5.
/// → the number, null for an empty box (back to the calculated exp), or NaN for anything else
///
function parseExp(text)
{
	const typed = text.trim();
	if (!typed)
		return null;
	return /^(\d{1,5}|\d{1,2},\d{3})$/.test(typed) ? Number(typed.replace(',', '')) : NaN;
}

/// Read a typed level: a whole number from 1 to the highest level. → the number, or NaN for anything else, an empty box included
function parseLevel(text)
{
	const typed = text.trim();
	const level = /^\d{1,2}$/.test(typed) ? Number(typed) : NaN;
	return level >= 1 && level <= MAX_LEVEL ? level : NaN;
}

///
/// Make a character the winner, whatever the HP says, or the duel a draw, and work out both sides' amounts from the start. Changes the
/// award it is given.
/// A draw is marked in award.meta.draw. The winner and the loser stay marked as they were, because the loser's level decides how much
/// exp there is to share, as it does for the live bot's ⏸️ button.
/// Exp set by hand is cleared for everyone, because it was meant for the result as it was: 0 for the loser makes no sense once they
/// won. The log keeps what was cleared.
/// @chosen: The new winner, one of the award's participants, or null for a draw
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// @recalculating: For Recalculate. Exp set by hand is then cleared even if the outcome stays the same
/// → false if that is the outcome already, and nothing was changed
///
function changeOutcome(award, chosen, { user, at, reason }, recalculating = false)
{
	// The winner, or null for a draw, as in `chosen`
	const before = award.meta.draw ? null : award.participants.find(p => p.win === true);
	const byHand = award.participants.some(p => p.reward.xp.override !== undefined);
	if (chosen === before && !(recalculating && byHand))
		return false;
	if (chosen)
		delete award.meta.draw;
	else
		award.meta.draw = true;
	if (chosen)
		for (const p of award.participants)
			p.win = p === chosen;
	const cleared = clearByHand(award);
	calculate(award);
	// The winner's name, or Draw. `recalculated` is only there for Recalculate
	const nameOf = (outcome) => outcome?.char ?? EDIT.DRAW.label;
	addCorrection(award, { user, at, field: 'winner', from: nameOf(before), to: nameOf(chosen), ...cleared,
						   ...(recalculating && { recalculated: true }), reason });
	return true;
}

///
/// Set one character's exp by hand. The calculated exp stays next to it, so it can be gone back to. Changes the award it is given.
/// @chosen: One of the award's participants
/// @amount: The exp, or null to go back to the calculated one
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// → false if it is set to that already, and nothing was changed
///
function setExp(award, chosen, amount, { user, at, reason })
{
	const { xp } = chosen.reward;
	const before = xp.override ?? null;
	if (amount === before)
		return false;
	if (amount === null)
		delete xp.override;
	else
		xp.override = amount;
	// In from and to, null means the calculated exp, which is kept in calc so that the log can be read on its own
	addCorrection(award, { user, at, field: 'xp', char: chosen.char, calc: xp.calc, from: before, to: amount, reason });
	return true;
}

///
/// Correct one character's level, and work out both sides' amounts again: the loser's level decides them, and each side's own level
/// limits them. Exp set by hand is cleared for everyone, because it was meant for the old level: staff can set it again if it is still
/// needed. The log keeps what was cleared. The winner or a draw stays. Only this award changes, not the level the bot has on record.
/// Changes the award it is given.
/// @chosen: One of the award's participants
/// @level: The right level
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// → false if that is their level already, and nothing was changed
///
function setLevel(award, chosen, level, { user, at, reason })
{
	const before = chosen.level;
	if (level === before)
		return false;
	chosen.level = level;
	const cleared = clearByHand(award);
	calculate(award);
	addCorrection(award, { user, at, field: 'level', char: chosen.char, from: before, to: level, ...cleared, reason });
	return true;
}

///
/// Clear exp set by hand for everyone, for a change that works out both sides' exp from the start. Changes the award it is given.
/// → what was cleared, for the change's line in the log, so that Reverse can bring it back: { cleared: [{ char, xp }] }, or {} if
///   there was none
///
function clearByHand(award)
{
	const cleared = [];
	for (const { char, reward: { xp } } of award.participants)
	{
		if (xp.override !== undefined)
			cleared.push({ char, xp: xp.override });
		delete xp.override;
	}
	return cleared.length ? { cleared } : {};
}

/// Add a change to the award's log, which a duel nobody changed doesn't have
function addCorrection(award, correction)
{
	award.corrections = [...(award.corrections ?? []), correction];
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
				 xp: { xp: effective(p, 'xp'), cap: CAP.DUEL.EXP[p.level] } };
	};
	const json = embed.toJSON();
	const fields = [...DuelUtils.sideFields(side(true), side(false), award.meta.draw), ...json.fields.slice(2)];
	return placeMark(new EmbedBuilder({ ...json, fields }), award);
}

///
/// Put the "Manually updated" line in an embed's description, just above the spacer that ends it. Only once, and only if the award
/// was changed by hand. Once every change is taken back, the line is taken out again.
/// @embed: The embed. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeMark(embed, award)
{
	const json = embed.toJSON();
	const text = json.description ?? '';
	const changed = award.corrections !== undefined;
	// The line is there if it should be, and isn't if it shouldn't
	if (changed === text.includes(EDIT.MARK))
		return new EmbedBuilder(json);
	// What was there before the mark and the spacer, if anything, then the mark if it is needed, then the spacer again
	const before = text.replace(EDIT.MARK, '').replace(LAYOUT.SPACER, '').trim();
	return new EmbedBuilder({ ...json, description: [before, changed && EDIT.MARK, LAYOUT.SPACER].filter(Boolean).join('\n') });
}

///
/// Remind a player whose character's level was corrected to run !xp, in a line under that character's exp in the exp log post. A
/// correction only changes this duel, and the bot takes the level for the next one, and for /expcap, from its own record, which
/// Avrae's answer to !xp updates. There is no line if the level ended up as it was when the duel was closed.
/// @embed: The exp log post's embed. Its first two fields are the winner's and the loser's. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeReminder(embed, award)
{
	const json = embed.toJSON();
	const fields = json.fields.map((field, i) =>
	{
		const p = i < 2 ? award.participants.find(one => one.win === (i === 0)) : null;
		// The first correction of a character's level says what it was when the duel was closed
		const first = p && award.corrections?.find(c => c.field === 'level' && c.char === p.char);
		return first && first.from !== p.level ? { ...field, value: `${field.value}\n${EDIT.RUN_XP(config.chan.xpSpam)}` } : field;
	});
	return new EmbedBuilder({ ...json, fields });
}

module.exports = { editDuel, placeMark, placeReminder };
