///
/// How much a character's roleplay is worth, as a multiplier: 1 is the full exp for their level. Only maths: no Discord, no database.
/// The same sums as calculateHybridRPMult in expUtils.js, step for step, with the numbers taken from MULT in constants.js.
///
const { floorTo2, roundTo } = require('./round.js');

///
/// The multiplier for an amount of roleplay.
/// Works in two steps: pick the curve and read it, then hold the result to at least 0 and at most 1 for each day.
/// @length: How many characters of text were written
/// @days: On how many different days
/// @settings: The numbers for the kind of session, such as MULT.SCENE
/// → 0 for too little roleplay, up to 3 for a lot of it over 3 days or more
///
function roleplayMult(length, days, settings)
{
	const mult = days === 1 || length < settings.SWITCH ? singleDay(length, settings.SINGLE) : multiDay(length, settings.MULTI);
	return floorTo2(Math.min(Math.max(0, mult), days));
}

/// The curve for one day: it rises quickly, then flattens. Below LOW it is negative, which roleplayMult turns into 0
function singleDay(length, { A, B, LOW, HIGH, ROUND })
{
	const x = ((length - LOW) / HIGH) * 2 * Math.PI;
	return roundTo(((x * A) / Math.sqrt(x * x + A * A)) * B, ROUND);
}

/// The curve for several days: an S shape that flattens at CAP
function multiDay(length, { A, B, CAP, HIGH, ROUND })
{
	const x = A * (length / HIGH) - B;
	return roundTo((B / (1 + Math.exp(-1 * x))) - (B - CAP), ROUND);
}

module.exports = { roleplayMult };
