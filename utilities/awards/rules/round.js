///
/// Rounding helpers for the reward rules. Pure.
/// They copy utilFuncs' `mround` and `precise` formula for formula, so the new maths gives the same numbers as
/// today's code (utilFuncs itself pulls in discord.js, which the rules must not).
///

/// Round to the nearest multiple of `step` (utilFuncs.mround): roundTo(563, 10) = 560, roundTo(1.25, 0.1) = 1.3
function roundTo(value, step)
{
	return step * Math.round(value / step);
}

/// Round DOWN to `places` decimals (utilFuncs.precise): floorTo(1.239) = 1.23
function floorTo(value, places = 2)
{
	const multiplier = Math.pow(10, places);
	return Math.floor(value * multiplier) / multiplier;
}

/// Remove floating-point noise from mult arithmetic (3 - 2.7 = 0.30000000000000004 → 0.3).
/// Mults never need more than 6 decimals, so this never changes a real value.
function tidy(value)
{
	return Math.round(value * 1e6) / 1e6;
}

module.exports = { roundTo, floorTo, tidy };
