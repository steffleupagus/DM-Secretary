///
/// The total pool of a duel: how much exp or gold there is to share. Only maths: no Discord, no database.
///
const { DRAW } = require('../constants.js');

///
/// Whose limits the pool comes from. It is the average of the limits for these levels, so with one level it is simply that level's limit.
/// After a win, it is the loser's level. For a draw, DRAW.POOL in constants.js says which.
/// @draw: Whether it was a draw. The winner and the loser are then whoever was marked as that before it became one
/// → a list of one or two levels, the lowest first
///
function getPoolLevels(winnerLevel, loserLevel, draw = false)
{
	if (!draw)
		return [loserLevel];
	const low = Math.min(winnerLevel, loserLevel), high = Math.max(winnerLevel, loserLevel);
	const levels = { average: low === high ? [low] : [low, high], lower: [low], higher: [high], loser: [loserLevel] }[DRAW.POOL];
	// A typo in the setting must not change anyone's exp unnoticed
	if (!levels)
		throw new TypeError(`DRAW.POOL can't be ${DRAW.POOL}`);
	return levels;
}

/// The pool for these levels. @limits: What each level can get: CAP.DUEL.EXP or CAP.DUEL.GP. A level outside the table adds nothing
function calcPool(levels, limits)
{
	return levels.reduce((sum, level) => sum + (limits[level] ?? 0), 0) / levels.length;
}

module.exports = { getPoolLevels, calcPool };
