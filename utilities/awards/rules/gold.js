///
/// Duel gold. Only maths: no Discord, no database.
///
const { CAP, DRAW, SHARE } = require('../constants.js');
const { calcPool, getPoolLevels } = require('./pool.js');

///
/// Gold for both sides of a 1v1.
/// The loser's gold limit is the prize. The winner gets 75% of it and the loser 25%, then nobody gets more than the limit
/// for their own level.
/// @draw: Both get half of the pool for a draw instead (pool.js)
/// → { winner, loser } in whole gold
///
function calcDuelGold(winnerLevel, loserLevel, draw = false)
{
	// A level outside the table has no gold
	const capOf = (level) => CAP.DUEL.GP[level] ?? 0;
	const pool = calcPool(getPoolLevels(winnerLevel, loserLevel, draw), CAP.DUEL.GP);
	const part = (share, level) => Math.min(Math.round(pool * share), capOf(level));
	return { winner: part(draw ? DRAW.SHARE : SHARE.VICTOR, winnerLevel), loser: part(draw ? DRAW.SHARE : SHARE.DEFEAT, loserLevel) };
}

module.exports = { calcDuelGold };
