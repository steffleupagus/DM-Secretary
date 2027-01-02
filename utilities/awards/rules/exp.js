///
/// Duel and scene exp. Only maths: no Discord, no database.
///
const { CAP, DRAW, SHARE } = require('../constants.js');
const { calcPool, getPoolLevels } = require('./pool.js');
const { roundToStep } = require('./round.js');

///
/// Exp for both sides of a 1v1. Used for the award (types/duel/calc.js) and for the posts (funcsDuel.js), so the two can't differ.
/// The limit for the loser's level is what there is to share: the winner gets 75% of it, in whole exp, and the loser the rest. Then
/// nobody gets more than the limit for their own level.
/// @draw: Each gets half of their pool for a draw instead (pool.js), rounded up if that isn't whole exp
/// → { winner: { xp, mult }, loser: { xp, mult } }
///     mult   the exp as a part of that limit: 1 is the full limit, 0.5 is half
///
function calcDuelExp(winnerLevel, loserLevel, draw = false)
{
	// A level outside the tables earns nothing
	const levels = getPoolLevels(winnerLevel, loserLevel, draw);
	const pool = { winner: calcPool(levels.winner, CAP.DUEL.EXP), loser: calcPool(levels.loser, CAP.DUEL.EXP) };
	const won = Math.round(pool.winner * (draw ? DRAW.SHARE : SHARE.VICTOR));
	// After a win, the loser gets the rest, not a rounded 25%, so that both together always get the whole pool
	const lost = draw ? Math.round(pool.loser * DRAW.SHARE) : pool.loser - won;
	return { winner: limitDuelExp(won, winnerLevel), loser: limitDuelExp(lost, loserLevel) };
}

/// Hold a duel's amount to the limit for a level
function limitDuelExp(amount, level)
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
function calcSceneExp(level, mult)
{
	return roundToStep((CAP.SCENE.EXP[level] ?? 0) * mult, CAP.SCENE.ROUND_TO);
}

module.exports = { calcDuelExp, calcSceneExp };
