///
/// Exp ↔ mult conversions and duel parity exp (plan §8.1). Pure.
///
const { CAP } = require('../constants.js');
const { roundTo } = require('./round.js');
const { unitCap, roundStep } = require('./caps.js');

/// Exp for `mult` at a level: unit cap × mult, rounded to the type's exp step. Scenes and tables round to 10
/// (today's calculateRoleplayExp); duels round to whole exp, keeping today's exact values (§16.21).
function expFromMult(type, level, mult)
{
	return roundTo(unitCap(type, level) * mult, roundStep(type, 'xp'));
}

/// The mult an amount of exp represents at a level. 0 when the level has no unit cap (levels 0-2).
function multFromExp(type, level, xp)
{
	const unit = unitCap(type, level);
	return unit > 0 ? xp / unit : 0;
}

///
/// 1v1 duel exp (today's funcsDuel.calculateExp): the pool comes from the LOSER's level, and each side is then
/// held to its own unit cap. Not rounded, exactly as today (563 stays 563).
/// → { winner: { xp, cap, mult }, loser: { xp, cap, mult } }
///
function duelParity(winnerLevel, loserLevel)
{
	// [winner, loser] exp for a duel lost by a character of this level
	const [winRaw, lossRaw] = CAP.DUEL.PARITY[loserLevel] ?? [0, 0];
	// One side's result: clamp to its own cap and express it as a mult
	const side = (raw, level) => {
		const cap = unitCap('duel', level);
		const xp = Math.min(raw, cap);
		return { xp, cap, mult: multFromExp('duel', level, xp) };
	};
	return { winner: side(winRaw, winnerLevel), loser: side(lossRaw, loserLevel) };
}

module.exports = { expFromMult, multFromExp, duelParity };
