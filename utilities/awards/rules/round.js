///
/// Rounding for the reward maths. The same results as mround and precise in utilFuncs.js. Only below 0, which the rewards never are,
/// does truncateFloat differ from precise. They are here because the maths in rules/ shouldn't need Discord, which utilFuncs.js loads.
///

/// Round to the nearest multiple of a step: roundToStep(563, 10) is 560
function roundToStep(value, step)
{
	return step * Math.round(value / step);
}

/// Cut a number off after some decimals, without rounding: truncateFloat(1.239, 2) is 1.23
/// @decimals: How many decimals to keep
function truncateFloat(value, decimals)
{
	const factor = 10 ** decimals;
	return Math.trunc(value * factor) / factor;
}

module.exports = { roundToStep, truncateFloat };
