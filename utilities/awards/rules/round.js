///
/// Rounding for the reward maths. The same sums as mround and precise in utilFuncs.js, step for step, so that the results are exactly
/// today's. They are here because the maths in rules/ shouldn't need Discord, which utilFuncs.js loads.
///

/// Round to the nearest multiple of a step: roundTo(563, 10) is 560
function roundTo(value, step)
{
	return step * Math.round(value / step);
}

/// Cut to 2 decimals: floorTo2(1.239) is 1.23
function floorTo2(value)
{
	return Math.floor(value * 100) / 100;
}

module.exports = { roundTo, floorTo2 };
