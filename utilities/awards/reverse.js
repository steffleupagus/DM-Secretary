///
/// Taking back changes made by hand to a duel. edit.js offers these two in Edit's first menu, and saves the result.
///   reverseKinds   the two menu options, if there is anything to take back
///   mayReverse     who may: Staff only their own changes, Moderators and Builders anyone's
///   reverseLatest  Reverse: takes back the latest change. Again takes back the one before it
///   clearAll       Clear All: takes back every change, so that the duel is as it was closed
/// Only the latest change can be taken back, because a new winner or level also clears exp set by hand: an older change may be part of a
/// later one. A change that is taken back is deleted from the award's corrections, which keeps the file small.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Utils = require('../utilFuncs.js');
const { EDIT } = require('./constants.js');
const { calculate } = require('./types/duel/calc.js');

/// Who may take back someone else's changes
const ANYONES = [config.role.Moderator, config.role.Builder];

///
/// Reverse and Clear All as options of Edit's first menu. They have no second menu, and no reason is asked
/// → the two kinds of change, as askEdit (ask.js) takes them, or none if the duel wasn't changed
///
function reverseKinds(award)
{
	const changes = award.corrections;
	if (!changes)
		return [];
	return [{ ...EDIT.REVERSE, description: afterReverse(changes.at(-1)) },
			{ ...EDIT.CLEAR, description: EDIT.TAKES_BACK_ALL(changes.length) }];
}

///
/// What taking back a change does, in a few words. For exp, the amount it goes back to, such as "Alder's exp back to 450
/// (calculated), not 600". For a level, the level it goes back to. For a change of winner, only that it is taken back
/// @change: One line of the award's corrections
///
function afterReverse({ field, char, calc, from, to })
{
	if (field === 'xp')
		return EDIT.UNDO.EXP(char, from, to, calc);
	return field === 'level' ? EDIT.UNDO.LEVEL(char, from, to) : EDIT.UNDO.OUTCOME;
}

///
/// Whether someone may take changes back: their own, or anyone's for a Moderator or Builder
/// @member, @userId: Who clicked
/// @changes: The changes that would be taken back
///
function mayReverse(member, userId, changes)
{
	return Utils.hasAnyRole(member, ANYONES) || changes.every(change => change.user === userId);
}

///
/// Take back the latest change, and delete it from the award's corrections. Changes the award it is given, which must have one.
///   Set Exp                      the character gets the exp from before it
///   Level Correction             the character gets the level from before it, and both sides' exp is worked out again
///   a new outcome, Recalculate   the outcome from before it is put back, and both sides' exp is worked out again
/// The last two also bring back the exp set by hand that they cleared.
///
function reverseLatest(award)
{
	const change = award.corrections.pop();
	if (change.field === 'xp')
		setOverride(find(award, change.char), change.from);
	else if (change.field === 'level')
	{
		find(award, change.char).level = change.from;
		calculate(award);
	}
	else
		restoreOutcome(award, change.from);
	// Set Exp never clears anything
	for (const { char, xp } of change.cleared ?? [])
		setOverride(find(award, char), xp);
	// A duel nobody changed has no list, and its post doesn't say "Manually updated"
	if (award.corrections.length === 0)
		delete award.corrections;
}

/// Take back every change, the latest first. Changes the award it is given
function clearAll(award)
{
	while (award.corrections)
		reverseLatest(award);
}

///
/// Put an earlier outcome back, and work out both sides' exp for it.
/// In a draw, one side is still marked as the winner, because the loser's level decides the exp (changeOutcome in edit.js). That is
/// whoever was winning when the draw was made, so the change that made it says who. It is the latest change of outcome left.
/// @outcome: The winner's name, or Draw, as a change of outcome keeps it in `from`
///
function restoreOutcome(award, outcome)
{
	const draw = outcome === EDIT.DRAW.label;
	const winner = find(award, draw ? award.corrections.findLast(change => change.field === 'winner').from : outcome);
	for (const p of award.participants)
		p.win = p === winner;
	if (draw)
		award.meta.draw = true;
	else
		delete award.meta.draw;
	calculate(award);
}

/// Set one character's exp by hand, or go back to the calculated one
/// @amount: The exp, or null for the calculated one
function setOverride(p, amount)
{
	if (amount === null)
		delete p.reward.xp.override;
	else
		p.reward.xp.override = amount;
}

/// The character with this name. Names in an initiative are unique. Stops if there is none, rather than save a duel without a winner
function find(award, char)
{
	const found = award.participants.find(p => p.char === char);
	if (!found)
		throw new Error(`A change is about ${char}, who isn't in this duel`);
	return found;
}

module.exports = { reverseKinds, mayReverse, reverseLatest, clearAll };
