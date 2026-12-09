/// Reward rules shared by every award type: per-level caps, the RP multiplier, roleplay exp
/// and the daily cap with its overflow to RPP. Pure functions: no Discord, no Mongo.
/// Copied from utilities/expUtils.js (which stays in use until each type's cutover); tests check they agree.

const { CAP, levelCap } = require('./caps.js');	// All per-level and daily caps

const RPP_PER_MULT	= 1000;	// Exp over the daily cap is paid as RPP: 1000 × the excess multiplier
const MULT_STEP		= 0.1;
const EPSILON		= 1e-9;
const DAY_SECONDS	= 24 * 60 * 60;

/// Round to the nearest multiple of step (same as Utils.mround)
function mround(value, step) { return step * Math.round(value / step); }

/// Truncate to a number of decimal places (same as Utils.precise)
function precise(value, places = 2) {
	const factor = Math.pow(10, places);
	return Math.floor(value * factor) / factor;
}

/// Per-level exp caps (named like the live expUtils functions they replace)
function getRPExpCap(level) { return levelCap(CAP.SCENE.EXP, level); }
function getDuelExpCap(level) { return levelCap(CAP.DUEL.EXP, level); }

/// RP multiplier for a single day of roleplay, from its total length in characters
function calculateSingleDayRPMult(total) {
	const magicA = 1.4, magicB = 0.8, low = 500, high = 10000;
	const scaled = ((total - low) / high) * 2 * Math.PI;
	const mult = ((scaled * magicA) / Math.sqrt(scaled * scaled + magicA * magicA)) * magicB;
	return mround(mult, MULT_STEP);
}

/// RP multiplier for roleplay spread over several days
function calculateMultiDayRPMult(total) {
	const magicA = 10, magicB = 3.1, cap = 3, high = 20000;
	const sigma = magicA * (total / high) - magicB;
	const mult = (magicB / (1 + Math.exp(-1 * sigma))) - (magicB - cap);
	return mround(mult, MULT_STEP);
}

/// The distinct UTC days a participant posted on, from their post times (Unix seconds).
/// Returns each day's midnight in Unix seconds, oldest first; its length is the RP day count.
/// Days are counted, not spanned: posts on the 1st and the 9th are 2 days.
function rpDays(postTimes) {
	const days = new Set(postTimes.map(at => Math.floor(at / DAY_SECONDS) * DAY_SECONDS));
	return [...days].sort((a, b) => a - b);
}

/// RP multiplier from total length and number of days, between 0 and the number of days
function calculateHybridRPMult(total, days) {
	const mult = (days == 1 || total < 5000) ? calculateSingleDayRPMult(total) : calculateMultiDayRPMult(total);
	return precise(Math.min(Math.max(0, mult), days));
}

/// Roleplay exp for a level and RP multiplier, rounded to 10
function calculateRoleplayExp(level, mult) {
	return mround(getRPExpCap(level) * mult, 10);
}

/// Trim an award's multiplier to what is left of the day's allowance.
/// @mult	- The award's multiplier
/// @used	- Multiplier already used today
/// @cap	- The type's daily multiplier cap
/// Returns the allowed multiplier, the excess, and the RPP paid for the excess (rounded to 0.1 first)
function applyDailyCap(mult, used, cap) {
	const remaining = Math.max(0, cap - used);
	const allowed = Math.min(mult, remaining);
	let excess = mult - allowed;
	if (excess < EPSILON) excess = 0;
	return { allowed, excess, rpp: overflowRpp(excess), capped: excess > 0 };
}

/// RPP paid for an excess multiplier
function overflowRpp(excess) {
	return Math.round(RPP_PER_MULT * mround(Math.max(0, excess), MULT_STEP));
}

/// Scale an amount (exp, gold or Loot Points) from its full multiplier down to the allowed one
function scaleAmount(amount, mult, allowed) {
	if (!(mult > 0)) return 0;
	return Math.round(amount * Math.min(1, allowed / mult));
}

module.exports = {
	RPP_PER_MULT,
	mround,
	precise,
	getRPExpCap,
	getDuelExpCap,
	calculateSingleDayRPMult,
	calculateMultiDayRPMult,
	rpDays,
	calculateHybridRPMult,
	calculateRoleplayExp,
	applyDailyCap,
	overflowRpp,
	scaleAmount,
};
