///
/// Unit caps and the daily mult cap (plan §8.1, §8.2). Pure.
///
/// Every award is measured in mult: multiples of the character's per-level unit cap. Each type has a daily budget
/// of mult per character (DAY_MULT). Whatever an award earns past that budget is the overflow, paid as RPP, and
/// exp, gold and loot are all scaled down by the same ratio (§16.12).
///
const { CAP, RPP, ROUND } = require('../constants.js');
const { roundTo, tidy } = require('./round.js');

/// The CAP group for an award type ('scene' → CAP.SCENE). Throws on an unknown type, so a typo can't read 0.
function capsFor(type)
{
	const caps = CAP[String(type).toUpperCase()];
	if (!caps)
		throw new TypeError(`No caps for award type ${type}`);
	return caps;
}

/// Exp per 1 mult for a type at a level (getDuelExpCap / getRPExpCap / getTableExpCap). 0 for levels 0-2.
function unitCap(type, level)
{
	// Levels outside 0-20 (NPC markers, bad data) have no unit cap
	return capsFor(type).EXP[level] ?? 0;
}

/// The type's daily cap, in mult
function dayMultCap(type)
{
	return capsFor(type).DAY_MULT;
}

///
/// Split an award's earned mult against what the character has already used on the close day (§8.2).
///   earned   effective mult of this award (multOverride ?? mult)
///   used     mult already applied for this type on the close day
///   dayCap   the type's DAY_MULT
/// → { appliedMult, overflowMult, ratio, rpp }
///   appliedMult   the part that fits under the cap
///   overflowMult  the rest, which is paid as RPP instead
///   ratio         appliedMult / earned: every kind (xp, gp, lp) is scaled by this
///   rpp           the overflow in RPP (1000 per mult, rounded to 10)
///
function split(earned, used, dayCap)
{
	// Room left today; never negative even if the day is already over the cap
	const remaining = Math.max(0, tidy(dayCap - used));
	const appliedMult = Math.min(earned, remaining);
	const overflowMult = tidy(earned - appliedMult);
	// Nothing earned → nothing to scale (ratio 1 keeps a 0 award at 0 without dividing by 0)
	const ratio = earned > 0 ? appliedMult / earned : 1;
	return { appliedMult, overflowMult, ratio, rpp: rppFromMult(overflowMult) };
}

/// Rounding step for a kind in a type: the type's own override if it has one (duel exp: 1), else the kind's step
function roundStep(type, kind)
{
	const KIND = String(kind).toUpperCase();
	const step = ROUND[String(type).toUpperCase()]?.[KIND] ?? ROUND[KIND];
	// An unknown kind would round with `undefined` and give NaN; fail loudly instead
	if (!step)
		throw new TypeError(`No rounding step for ${type} ${kind}`);
	return step;
}

/// Scale one kind's amount by the cap ratio and round it for that type and kind: applied = roundTo(effective × ratio)
function scale(type, kind, amount, ratio)
{
	return roundTo(amount * ratio, roundStep(type, kind));
}

/// RPP for a mult: overflow and NPC "Take RPP" both pay RPP.PER_MULT (1000) per mult, rounded to ROUND.RPP
function rppFromMult(mult)
{
	return roundTo(RPP.PER_MULT * mult, ROUND.RPP);
}

module.exports = { unitCap, dayMultCap, split, roundStep, scale, rppFromMult };
