///
/// Exp and gold for a duel with more than two characters: the winning side against everyone who lost. Only maths: no Discord, no database.
/// A 1v1 has its own sums, in exp.js and gold.js.
///
const { CAP, DRAW, PARTIAL_VICTORY, SHARE } = require('../constants.js');
const { calcTeamDrawPool } = require('./pool.js');

/// What a group of characters can get together: the limits for their levels added up. A level outside the table adds nothing
const sumLimits = (characters, limits) => characters.reduce((sum, { level }) => sum + (limits[level] ?? 0), 0);

///
/// What everyone earns, before the daily cap. In three steps, for exp and for gold:
///   1. The pool, which is what there is to share: the limits of everyone who lost, added up.
///   2. Each side's share of it: 75% for the winners and 25% for the losers. A partial victory changes that (PARTIAL_VICTORY in constants.js).
///   3. Each character's part of their side's share, by their own limit: someone who can get twice as much gets twice as much. Nobody gets more
///      than that limit.
/// In a draw, each side gets half of its pool for a draw instead (pool.js), and there is no partial victory.
/// @characters: [{ level, win, hp }]. win is true for the winning side and false for everyone else, also in a draw. Both must have someone
/// → [{ xp, gp }], in the same order, in whole numbers
///
function calcTeamRewards(characters, draw = false)
{
	const winners = characters.filter(c => c.win), losers = characters.filter(c => !c.win);
	// The winners who count for a partial victory
	const knockedOut = PARTIAL_VICTORY.ENABLED && !draw ? winners.filter(c => c.hp <= 0) : [];
	// Goes by the exp limits for the gold too, so that it is either a partial victory for both or for neither
	const hasPartialLoss = knockedOut.length > 0 && sumLimits(knockedOut, CAP.DUEL.EXP) >= sumLimits(losers, CAP.DUEL.EXP);

	// Steps 1 and 2 for one character: the pool they get something of, and their side's share of it
	const findShare = (c, limits) =>
	{
		if (draw)
		{
			const pools = calcTeamDrawPool(sumLimits(winners, limits), sumLimits(losers, limits));
			return { pool: c.win ? pools.winners : pools.losers, share: DRAW.SHARE };
		}
		if (!c.win && hasPartialLoss)
			return { pool: sumLimits(knockedOut, limits), share: SHARE.PARTIAL };
		const share = !c.win ? SHARE.DEFEAT : knockedOut.includes(c) ? SHARE.PARTIAL : SHARE.VICTOR;
		return { pool: sumLimits(losers, limits), share };
	};
	// Step 3
	const calcAmount = (c, limits) =>
	{
		const limit = limits[c.level] ?? 0;
		// Levels 0-2 get nothing. If their whole side is like that, its limits add up to 0, and dividing by that would give NaN
		if (limit === 0)
			return 0;
		const { pool, share } = findShare(c, limits);
		return Math.min(limit, Math.round(pool * share * limit / sumLimits(c.win ? winners : losers, limits)));
	};
	return characters.map(c => ({ xp: calcAmount(c, CAP.DUEL.EXP), gp: calcAmount(c, CAP.DUEL.GP) }));
}

module.exports = { calcTeamRewards };
