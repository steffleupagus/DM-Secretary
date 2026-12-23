///
/// Duel and scene exp. Only maths: no Discord, no database.
///
const { CAP, SHARE } = require('../constants.js');
const { roundTo } = require('./round.js');

///
/// Exp for both sides of a 1v1. Used for the award (types/duel/calc.js) and for the posts (funcsDuel.js), so the two can't differ.
/// The limit for the loser's level is what there is to share: the winner gets 75% of it, in whole exp, and the loser the rest. Then
/// nobody gets more than the limit for their own level.
/// @draw: Both get half of the limit for the loser's level instead. The loser is then whoever was marked as that before it became a
///   draw
/// → { winner: { xp, mult }, loser: { xp, mult } }
///     mult   the exp as a part of that limit: 1 is the full limit, 0.5 is half
///
function duelExp(winnerLevel, loserLevel, draw = false)
{
	// A level outside the tables earns nothing
	const prize = CAP.DUEL.EXP[loserLevel] ?? 0;
	const won = draw ? prize / 2 : Math.round(prize * SHARE.VICTOR);
	// The loser gets the rest, not a rounded 25%, so that both together always get the whole prize
	return { winner: limit(won, winnerLevel), loser: limit(prize - won, loserLevel) };
}

/// Hold a duel's amount to the limit for a level
function limit(amount, level)
{
	const cap = CAP.DUEL.EXP[level] ?? 0;
	const xp = Math.min(amount, cap);
	// Levels 0-2 have a limit of 0, and dividing by that would give NaN
	return { xp, mult: cap > 0 ? xp / cap : 0 };
}

///
/// Exp for a scene, before the daily cap: the level's exp, times the multiplier for the roleplay (rules/mult.js), rounded to 10.
/// A level outside the table earns nothing.
///
function sceneExp(level, mult)
{
	return roundTo((CAP.SCENE.EXP[level] ?? 0) * mult, CAP.SCENE.ROUND);
}

module.exports = { duelExp, sceneExp };
