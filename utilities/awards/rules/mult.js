///
/// RP length → earned mult (plan §8.1). Pure.
/// `hybrid` is today's expUtils.calculateHybridRPMult with its numbers moved into a settings object
/// (constants MULT.SCENE / MULT.TABLE), so scenes and tables can be tuned separately (§16.1).
/// The formulas are copied step for step so the floating-point results match today's exactly.
///
const { roundTo, floorTo } = require('./round.js');

///
/// Single-day curve (calculateSingleDayRPMult): rises quickly, then flattens just under B.
/// RP below LOW earns nothing (the curve goes negative there and hybrid clamps it to 0).
///
function singleDay(total, { A, B, LOW, HIGH, ROUND })
{
	// Map the length onto the curve's x axis (one full HIGH of RP = 2π)
	const scaled = ((total - LOW) / HIGH) * 2 * Math.PI;
	// x / √(x² + A²) climbs from 0 towards 1; × B sets the ceiling
	const mult = ((scaled * A) / Math.sqrt(scaled * scaled + A * A)) * B;
	return roundTo(mult, ROUND);
}

///
/// Multi-day curve (calculateMultiDayRPMult): a sigmoid (S-curve) that levels off at CAP mult.
///
function multiDay(total, { A, B, CAP, HIGH, ROUND })
{
	// Position on the S-curve: A sets how steep it is, B shifts it right
	const sigma = A * (total / HIGH) - B;
	// The logistic function, scaled to height B and shifted down so its top is CAP
	const mult = (B / (1 + Math.exp(-1 * sigma))) - (B - CAP);
	return roundTo(mult, ROUND);
}

///
/// Earned mult for `total` characters of RP over `days` distinct days, using one type's settings.
/// One day (or a short scene) uses the single-day curve; longer multi-day scenes use the multi-day curve.
/// The result is never below 0 or above the number of days (at most 1 mult per day of RP).
///
function hybrid(total, days, settings)
{
	// Choose the curve exactly as calculateHybridRPMult does
	const mult = (days == 1 || total < settings.SWITCH.CHARS)
		? singleDay(total, settings.SINGLE)
		: multiDay(total, settings.MULTI);
	// Clamp to 0..days, then cut to 2 decimals (rounding down, as today)
	return floorTo(Math.min(Math.max(0, mult), days));
}

module.exports = { hybrid, singleDay, multiDay };
