///
/// Taking back changes made by hand to a duel. edit.js offers these two in Edit's first menu, and saves the result.
///   getReverseOptions  the two menu options, if there is anything to take back
///   canReverseEdits    who may: Staff only their own changes, Moderators and Builders anyone's
///   reverseLatestEdit  Reverse: takes back the latest change. Again takes back the one before it
///   reverseAllEdits    Clear All: takes back every change, so that the duel is as it was closed
/// Only the latest change can be taken back, because a new winner or level also clears exp set by hand: an older change may be part of a
/// later one. A change that is taken back is deleted from the award's corrections, which keeps the file small.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Utils = require('../utilFuncs.js');
const { EDIT } = require('./constants.js');
const { populateDuelRewards } = require('./types/duel/calc.js');

/// Who may take back someone else's changes
const REVERSE_ANY_ROLES = [config.role.Moderator, config.role.Builder];

///
/// Reverse and Clear All as options of Edit's first menu. They have no second menu, and no reason is asked
/// → the two kinds of change, as askDuelEditDetails (approvalPrompts.js) takes them, or none if the duel wasn't changed
///
function getReverseOptions(award)
{
	const changes = award.corrections;
	if (!changes)
		return [];
	return [{ ...EDIT.REVERSE, description: describeReverse(changes.at(-1)) },
			{ ...EDIT.CLEAR, description: EDIT.CLEAR_TEXT(changes.length) }];
}

///
/// What taking back a change does, in a few words. For exp, the amount it goes back to, such as "Alder's exp back to 450
/// (calculated), not 600". For a level, the level it goes back to. For a change of winner, only that it is taken back
/// @change: One line of the award's corrections
///
function describeReverse({ field, char, calc, from, to })
{
	if (field === 'xp')
		return EDIT.REVERSE_TEXT.EXP(char, from, to, calc);
	return field === 'level' ? EDIT.REVERSE_TEXT.LEVEL(char, from, to) : EDIT.REVERSE_TEXT.OUTCOME;
}

///
/// Whether someone may take changes back: their own, or anyone's for a Moderator or Builder
/// @member, @userId: Who clicked
/// @changes: The changes that would be taken back
///
function canReverseEdits(member, userId, changes)
{
	return Utils.hasAnyRole(member, REVERSE_ANY_ROLES) || changes.every(change => change.user === userId);
}

///
/// Take back the latest change, and delete it from the award's corrections. Changes the award it is given, which must have one.
///   Set Exp                      the character gets the exp from before it
///   Level Correction             the character gets the level from before it, and both sides' exp is worked out again
///   a new outcome, Recalculate   the outcome from before it is put back, and both sides' exp is worked out again
/// The last two also bring back the exp set by hand that they cleared.
///
function reverseLatestEdit(award)
{
	const change = award.corrections.pop();
	if (change.field === 'xp')
		setExpOverride(findDuelCharacter(award, change.char), change.from);
	else if (change.field === 'level')
	{
		findDuelCharacter(award, change.char).level = change.from;
		populateDuelRewards(award);
	}
	else
		restoreOutcome(award, change);
	// Set Exp never clears anything
	for (const { char, xp } of change.cleared ?? [])
		setExpOverride(findDuelCharacter(award, char), xp);
	// A duel nobody changed has no list, and its post doesn't say "Manually updated"
	if (award.corrections.length === 0)
		delete award.corrections;
}

/// Take back every change, the latest first. Changes the award it is given
function reverseAllEdits(award)
{
	while (award.corrections)
		reverseLatestEdit(award);
}

///
/// Put an earlier outcome back, and work out both sides' exp for it.
/// In a draw, one side is still marked as the winner, because the loser's level can decide the exp (changeOutcome in edit.js). That is
/// whoever was winning when the draw was made, so the change that made it says who. It is the latest change of outcome left. If nobody was, or the duel
/// was closed as a draw and no change made it one, it is the first character, as in changeOutcome. With more than two characters, the change says it itself.
/// @change: The change of outcome that is taken back. from is the winner's name, a list of names for several, Draw, or null if nobody had won.
///   markedWinners is the side that was marked as the winner in a draw, with more than two characters
///
function restoreOutcome(award, { from, markedWinners })
{
	const draw = from === EDIT.DRAW_OPTION.label;
	const names = draw ? markedWinners ?? award.corrections.findLast(change => change.field === 'winner')?.from ?? award.participants[0].char : from;
	const winners = names === null ? null : [names].flat().map(name => findDuelCharacter(award, name));
	for (const p of award.participants)
		p.win = winners ? winners.includes(p) : null;
	if (draw)
		award.meta.draw = true;
	else
		delete award.meta.draw;
	populateDuelRewards(award);
}

/// Set one character's exp by hand, or go back to the calculated one
/// @amount: The exp, or null for the calculated one
function setExpOverride(p, amount)
{
	if (amount === null)
		delete p.reward.xp.override;
	else
		p.reward.xp.override = amount;
}

/// The character with this name. Names in an initiative are unique. Stops if there is none, rather than save a duel without a winner
function findDuelCharacter(award, char)
{
	const found = award.participants.find(p => p.char === char);
	if (!found)
		throw new Error(`A change is about ${char}, who isn't in this duel`);
	return found;
}

module.exports = { getReverseOptions, canReverseEdits, reverseLatestEdit, reverseAllEdits };
