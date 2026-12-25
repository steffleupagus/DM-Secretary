///
/// How much a character's roleplay is worth, as a multiplier: 1 is the full exp for their level. Only maths: no Discord, no database.
/// The same sums as calculateHybridRPMult in expUtils.js, step for step, with the numbers taken from MULT in constants.js.
///
const { truncateFloat, roundToStep } = require('./round.js');

///
/// The multiplier for an amount of roleplay.
/// Works in two steps: pick the curve and read it, then hold the result to at least 0 and at most 1 for each day.
/// @length: How many characters of text were written
/// @days: On how many different days
/// @settings: The numbers for the kind of session, such as MULT.SCENE
/// → 0 for too little roleplay, up to 3 for a lot of it over 3 days or more
///
function calcRoleplayMult(length, days, settings)
{
	const mult = days === 1 || length < settings.MULTI_DAY_MIN ? calcSingleDayMult(length, settings.SINGLE_DAY) : calcMultiDayMult(length, settings.MULTI_DAY);
	return truncateFloat(Math.min(Math.max(0, mult), days), 2);
}

/// The curve for one day: it rises quickly, then flattens. Below MIN_LENGTH it is negative, which calcRoleplayMult turns into 0
function calcSingleDayMult(length, { A, B, MIN_LENGTH, LENGTH_SCALE, ROUND_TO })
{
	const x = ((length - MIN_LENGTH) / LENGTH_SCALE) * 2 * Math.PI;
	return roundToStep(((x * A) / Math.sqrt(x * x + A * A)) * B, ROUND_TO);
}

/// The curve for several days: an S shape that flattens at MAX_MULT
function calcMultiDayMult(length, { A, B, MAX_MULT, LENGTH_SCALE, ROUND_TO })
{
	const x = A * (length / LENGTH_SCALE) - B;
	return roundToStep((B / (1 + Math.exp(-1 * x))) - (B - MAX_MULT), ROUND_TO);
}

module.exports = { calcRoleplayMult };
