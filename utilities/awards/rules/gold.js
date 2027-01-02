///
/// Duel gold. Only maths: no Discord, no database.
///
const { CAP, DRAW, SHARE } = require('../constants.js');
const { calcPool, getPoolLevels } = require('./pool.js');

///
/// Gold for both sides of a 1v1.
/// The loser's gold limit is the prize. The winner gets 75% of it and the loser 25%, then nobody gets more than the limit
/// for their own level.
/// @draw: Each gets half of their pool for a draw instead (pool.js)
/// → { winner, loser } in whole gold
///
function calcDuelGold(winnerLevel, loserLevel, draw = false)
{
	// A level outside the table has no gold
	const capOf = (level) => CAP.DUEL.GP[level] ?? 0;
	const levels = getPoolLevels(winnerLevel, loserLevel, draw);
	// One side's share of its own pool
	const part = (poolLevels, share, level) => Math.min(Math.round(calcPool(poolLevels, CAP.DUEL.GP) * share), capOf(level));
	return { winner: part(levels.winner, draw ? DRAW.SHARE : SHARE.VICTOR, winnerLevel),
			 loser: part(levels.loser, draw ? DRAW.SHARE : SHARE.DEFEAT, loserLevel) };
}

module.exports = { calcDuelGold };
