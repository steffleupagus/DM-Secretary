///
/// Duel gold. Only maths: no Discord, no database.
///
const { CAP, SHARE } = require('../constants.js');

///
/// Gold for both sides of a 1v1.
/// The loser's gold limit is the prize. The winner gets 75% of it and the loser 25%, then nobody gets more than the limit
/// for their own level.
/// → { winner, loser } in whole gold
///
function duelGold(winnerLevel, loserLevel)
{
	// A level outside the table has no gold
	const capOf = (level) => CAP.DUEL.GP[level] ?? 0;
	const prize = capOf(loserLevel);
	const part = (share, level) => Math.min(Math.round(prize * share), capOf(level));
	return { winner: part(SHARE.VICTOR, winnerLevel), loser: part(SHARE.DEFEAT, loserLevel) };
}

module.exports = { duelGold };
