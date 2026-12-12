///
/// Gold and loot (plan §8.4). Pure.
///
/// Duel gold is ported from the newest false start's `_calculateGold` (DM-Secretary-DEV, funcsDuel.js): the
/// defeated side's gold caps form a purse, and each side takes a share of it. Table gold and loot are a per-level
/// cap × mult, but their tables are not decided yet (§16.11), so they return null for now.
///
const { CAP, SHARE, ROUND } = require('../constants.js');
const { roundTo, floorTo } = require('./round.js');

/// Gold cap for a duelist's level (goldPerLevel); 0 outside the table
function duelGoldCap(level)
{
	return CAP.DUEL.GP[level] ?? 0;
}

/// Sum of the gold caps of the characters that pass `filter`
function capSum(chars, filter)
{
	return chars.reduce((total, c) => total + (filter(c) ? duelGoldCap(c.level) : 0), 0);
}

///
/// Duel gold for every character. chars: [{ level, win, partial, hpCur }]
///   win      on the winning side
///   partial  a loser who knocked out at least one winner (gets the partial share of a smaller purse if that's set)
///   hpCur    current HP; a winner at 0 HP counts towards the partial purse
/// → one result per character, in the same order: { gp, cap, purse, share, capTotal, poolPct, uncapped }
///
function duelGold(chars)
{
	// The three purses/totals, from the caps of each group
	const victorTotal  = capSum(chars, c => c.win);					// Winning side's caps (to split the winners' share)
	const partialTotal = capSum(chars, c => c.win && c.hpCur == 0);	// Winners who were knocked out
	const defeatTotal  = capSum(chars, c => !c.win);				// Losing side's caps: the main purse

	return chars.map(c => {
		// A partial loser's purse is made of the winners they knocked out; everyone else splits the defeat purse
		const purse = (c.partial && !c.win) ? partialTotal : defeatTotal;
		// The side's share of that purse: victor 75%, partial 50%, defeat 25%
		const share = c.partial ? SHARE.PARTIAL : (c.win ? SHARE.VICTOR : SHARE.DEFEAT);
		// The character's part of their side's share, by their cap against their side's cap total
		const cap = duelGoldCap(c.level);
		const capTotal = c.win ? victorTotal : defeatTotal;
		// Guard added in the port: a side whose caps are all 0 (levels 0-2) would divide by 0 and give NaN
		const poolPct = capTotal > 0 ? Math.min(1, cap / capTotal) : 0;
		// Cut to 2 decimals, then round to whole gold and never above the character's own cap (as the false start)
		const uncapped = floorTo(purse * share * poolPct);
		const gp = Math.min(cap, roundTo(uncapped, ROUND.GP));
		return { gp, cap, purse, share, capTotal, poolPct, uncapped };
	});
}

///
/// Table gold or loot for a level and mult: round(CAP.TABLE.<KIND>[level] × mult).
/// Returns null when the value table or this level's value is missing (§16.11): the caller raises
/// AWARD.NO_REWARD_TABLE rather than paying a silent 0.
///
function tableReward(kind, level, mult)
{
	const KIND = String(kind).toUpperCase();
	const perLevel = CAP.TABLE[KIND]?.[level];
	if (perLevel === undefined || perLevel === null)
		return null;
	return roundTo(perLevel * mult, ROUND[KIND]);
}

module.exports = { duelGold, duelGoldCap, tableReward };
