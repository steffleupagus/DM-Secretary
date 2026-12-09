/// Duel rewards: the losing side's exp caps form a pool that is split by result and by each
/// character's share of their side's caps. Gold works the same way with its own per-level purse.
/// Pure port of _calculateExp / _calculateGold from the Committed refactor: inputs in, new objects out.

/// Share of the pool each result earns
const SHARE = Object.freeze({
	VICTOR:		0.75,
	PARTIAL:	0.5,	// A victor who went down, or a defeated side that took out enough victors
	DEFEAT:		0.25,
});

const { CAP, levelCap } = require('./caps.js');

/// Gold cap for a level (CAP.DUEL.GOLD)
function getDuelGoldCap(level) { return levelCap(CAP.DUEL.GOLD, level); }

/// A character's share of a side's total, at most 1 (0 when the side has no total)
function shareOf(value, total) { return total > 0 ? Math.min(1, value / total) : 0; }

function resultShare(partial, win) { return partial ? SHARE.PARTIAL : (win ? SHARE.VICTOR : SHARE.DEFEAT); }

/// Whether a character went down. Needs known HP: with no max HP (missing or 0) the character counts as standing
function wentDown(c) { return c.hpMax > 0 && c.hpCur <= 0; }

/// Exp for each character.
/// @chars - [{ char, user, level, xpCap, hpCur, hpMax, win }]
/// Returns [{ char, user, xpAmt, xpData }] in the same order
function calculateDuelExp(chars) {
	const sum = (pick) => chars.reduce((total, c) => total + pick(c), 0);
	// Caps of victors the defeated side reduced to zero HP
	const partVictorTotal = sum(c => (c.win && wentDown(c)) ? c.xpCap : 0);
	const victorCapTotal = sum(c => c.win ? c.xpCap : 0);
	const defeatCapTotal = sum(c => c.win ? 0 : c.xpCap);

	return chars.map(c => {
		const partial = (c.win ? wentDown(c) : partVictorTotal >= defeatCapTotal) ? 1 : 0;
		// A defeated side that took out victors is paid from those victors' caps instead
		const totalPool = (partial && !c.win) ? partVictorTotal : defeatCapTotal;
		const xpMult = resultShare(partial, c.win);
		const capTotal = c.win ? victorCapTotal : defeatCapTotal;
		const poolPct = shareOf(c.xpCap, capTotal);
		const unCapExp = Math.round(totalPool * xpMult * poolPct);
		const xpAmt = Math.min(c.xpCap, unCapExp);
		return { char: c.char, user: c.user, xpAmt, xpData: { totalPool, xpMult, capTotal, poolPct, unCapExp, partial, cap: c.xpCap } };
	});
}

/// Gold for each character. Uses the partial flags from calculateDuelExp.
/// Returns [{ char, user, gpAmt, gpData }] in the same order
function calculateDuelGold(chars, expResults) {
	const sum = (pick) => chars.reduce((total, c) => total + pick(c), 0);
	const victorTotal = sum(c => c.win ? getDuelGoldCap(c.level) : 0);
	const partialTotal = sum(c => (c.win && wentDown(c)) ? getDuelGoldCap(c.level) : 0);
	const defeatTotal = sum(c => c.win ? 0 : getDuelGoldCap(c.level));

	return chars.map((c, i) => {
		const { partial } = expResults[i].xpData;
		const totalPurse = (partial && !c.win) ? partialTotal : defeatTotal;
		const gpMult = resultShare(partial, c.win);
		const goldCap = getDuelGoldCap(c.level);
		const capTotal = c.win ? victorTotal : defeatTotal;
		const poolPct = shareOf(goldCap, capTotal);
		const uncapGold = Math.floor(totalPurse * gpMult * poolPct * 100) / 100;
		const gpAmt = Math.min(goldCap, Math.round(uncapGold));
		return { char: c.char, user: c.user, gpAmt, gpData: { totalPurse, gpMult, capTotal, poolPct, uncapGold, cap: goldCap } };
	});
}

/// The award multiplier used for the daily cap: exp awarded as a share of the character's duel cap
function getDuelMult(xpAmt, xpCap) { return xpCap > 0 ? xpAmt / xpCap : 0; }

/// Exp, gold and multiplier for every character
/// Returns [{ char, user, xp, gp, mult, calc: { xp, gp } }]
function calculateDuel(chars) {
	const exp = calculateDuelExp(chars);
	const gold = calculateDuelGold(chars, exp);
	return chars.map((c, i) => ({
		char: c.char,
		user: c.user,
		xp: exp[i].xpAmt,
		gp: gold[i].gpAmt,
		mult: getDuelMult(exp[i].xpAmt, c.xpCap),
		calc: { xp: exp[i].xpData, gp: gold[i].gpData },
	}));
}

module.exports = {
	SHARE,
	getDuelGoldCap,
	getDuelMult,
	calculateDuelExp,
	calculateDuelGold,
	calculateDuel,
};
