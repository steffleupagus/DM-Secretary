///
/// Duel exp. Only maths: no Discord, no database.
///
const { CAP, PARITY } = require('../constants.js');

///
/// Exp for both sides of a 1v1, the same as funcsDuel.calculateExp gives today.
/// The loser's level decides the amounts, then nobody gets more than the limit for their own level.
/// @draw: Both get half of the limit for the loser's level instead, the same as the live bot's ⏸️ button. The loser is then
///   whoever was marked as that before it became a draw
/// → { winner: { xp, mult }, loser: { xp, mult } }
///     mult   the exp as a part of that limit: 1 is the full limit, 0.5 is half
///
function duelExp(winnerLevel, loserLevel, draw = false)
{
	// A level outside the tables earns nothing
	const half = (CAP.DUEL.EXP[loserLevel] ?? 0) / 2;
	const [won, lost] = draw ? [half, half] : PARITY.DUEL[loserLevel] ?? [0, 0];
	return { winner: limit(won, winnerLevel), loser: limit(lost, loserLevel) };
}

/// Hold an amount to the limit for a level
function limit(amount, level)
{
	const cap = CAP.DUEL.EXP[level] ?? 0;
	const xp = Math.min(amount, cap);
	// Levels 0-2 have a limit of 0, and dividing by that would give NaN
	return { xp, mult: cap > 0 ? xp / cap : 0 };
}

module.exports = { duelExp };
