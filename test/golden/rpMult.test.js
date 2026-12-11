/// Golden tests: the CURRENT RP multiplier (expUtils.calculateHybridRPMult).
/// These pin today's behaviour so the approval pipeline can prove parity. Don't "fix" values here.
const test = require('node:test');
const assert = require('node:assert/strict');

const { calculateHybridRPMult } = require('../../utilities/expUtils.js');
const pcData = require('../../data/tests/scene_pc_Data.json');

// scene_pc_Data.json holds rp length/days and the mult (`xp`) the bot gave each character
for (const char of pcData)
{
	test(`calculateHybridRPMult: fixture ${char.char} (${char.rp.length} chars, ${char.rp.days} days)`, () => {
		assert.equal(calculateHybridRPMult(char.rp.length, char.rp.days), char.xp);
	});
}

/// [total chars, days, expected mult]
const BOUNDARIES = [
	[0,      1, 0],	// Below the low threshold: clamped to 0
	[500,    1, 0],	// Exactly the low threshold
	[100000, 1, 1],	// One day: never more than 1
	[100000, 2, 2],	// Multi-day: never more than the day count
	[100000, 5, 3],	// Multi-day curve tops out at 3
	[5000,   2, 1],	// 5000+ chars over 2+ days switches to the multi-day curve
];

for (const [total, days, expected] of BOUNDARIES)
{
	test(`calculateHybridRPMult(${total}, ${days}) = ${expected}`, () => {
		assert.equal(calculateHybridRPMult(total, days), expected);
	});
}
