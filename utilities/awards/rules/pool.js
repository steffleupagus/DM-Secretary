///
/// The pool of a duel: how much exp or gold each side gets its share of. Only maths: no Discord, no database.
///
const { DRAW } = require('../constants.js');

///
/// Whose limits each side's pool comes from. It is the average of the limits for these levels, so with one level it is simply that level's limit.
/// After a win, it is the loser's level for both. For a draw, DRAW.POOL in constants.js says which, and the two sides can have different ones.
/// @draw: Whether it was a draw. The winner and the loser are then whoever was marked as that before it became one
/// → { winner, loser }, each a list of one or two levels, the lowest first
///
function getPoolLevels(winnerLevel, loserLevel, draw = false)
{
	if (!draw)
		return { winner: [loserLevel], loser: [loserLevel] };
	// The other side's level, whoever that is
	if (DRAW.POOL === 'opponent')
		return { winner: [loserLevel], loser: [winnerLevel] };
	const low = Math.min(winnerLevel, loserLevel), high = Math.max(winnerLevel, loserLevel);
	const levels = { average: low === high ? [low] : [low, high], lower: [low], higher: [high], loser: [loserLevel] }[DRAW.POOL];
	// A typo in the setting must not change anyone's exp unnoticed
	if (!levels)
		throw new TypeError(`DRAW.POOL can't be ${DRAW.POOL}`);
	return { winner: levels, loser: levels };
}

/// The pool for these levels. @limits: What each level can get: CAP.DUEL.EXP or CAP.DUEL.GP. A level outside the table adds nothing
function calcPool(levels, limits)
{
	return levels.reduce((sum, level) => sum + (limits[level] ?? 0), 0) / levels.length;
}

///
/// Each side's pool for a draw with more than two characters, by the same setting, DRAW.POOL. It goes by what each side can get together.
/// @winnersTotal, @losersTotal: The limits of everyone on that side added up. The winners are whoever was marked as that before it became a draw
/// → { winners, losers }
///
function calcTeamDrawPool(winnersTotal, losersTotal)
{
	// What the other side can get together
	if (DRAW.POOL === 'opponent')
		return { winners: losersTotal, losers: winnersTotal };
	const pool = { average: (winnersTotal + losersTotal) / 2, lower: Math.min(winnersTotal, losersTotal),
				   higher: Math.max(winnersTotal, losersTotal), loser: losersTotal }[DRAW.POOL];
	// As in getPoolLevels
	if (pool === undefined)
		throw new TypeError(`DRAW.POOL can't be ${DRAW.POOL}`);
	return { winners: pool, losers: pool };
}

module.exports = { getPoolLevels, calcPool, calcTeamDrawPool };
