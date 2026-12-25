///
/// Duel gold. Only maths: no Discord, no database.
///
const { CAP, SHARE } = require('../constants.js');

///
/// Gold for both sides of a 1v1.
/// The loser's gold limit is the prize. The winner gets 75% of it and the loser 25%, then nobody gets more than the limit
/// for their own level.
/// @draw: Both get half of the prize instead
/// → { winner, loser } in whole gold
///
function calcDuelGold(winnerLevel, loserLevel, draw = false)
{
	// A level outside the table has no gold
	const capOf = (level) => CAP.DUEL.GP[level] ?? 0;
	const prize = capOf(loserLevel);
	const part = (share, level) => Math.min(Math.round(prize * share), capOf(level));
	return { winner: part(draw ? 0.5 : SHARE.VICTOR, winnerLevel), loser: part(draw ? 0.5 : SHARE.DEFEAT, loserLevel) };
}

module.exports = { calcDuelGold };
