/// rules/mult.js tests (stage 1c): hybrid() must give exactly today's calculateHybridRPMult results.
const test = require('node:test');
const assert = require('node:assert/strict');

const { MULT } = require('../../../utilities/awards/constants.js');
const { hybrid } = require('../../../utilities/awards/rules/mult.js');
const ExpUtils = require('../../../utilities/expUtils.js');
const pcData = require('../../../data/tests/scene_pc_Data.json');

test('hybrid matches calculateHybridRPMult across lengths and day counts', () => {
	// A grid from 0 to 60 000 characters in steps of 250, over 1-5 days: covers both curves, the 5000-character
	// switch, the low cut-off and the caps. Scene and table use identical settings today, so both must match.
	for (let total = 0; total <= 60000; total += 250)
		for (let days = 1; days <= 5; days++)
		{
			const expected = ExpUtils.calculateHybridRPMult(total, days);
			assert.equal(hybrid(total, days, MULT.SCENE), expected, `scene ${total} chars, ${days} days`);
			assert.equal(hybrid(total, days, MULT.TABLE), expected, `table ${total} chars, ${days} days`);
		}
});

test('hybrid reproduces the mults recorded in scene_pc_Data', () => {
	// Each fixture character stores the mult the bot gave it as `xp`
	for (const char of pcData)
		assert.equal(hybrid(char.rp.length, char.rp.days, MULT.SCENE), char.xp, char.char);
});

test('hybrid edge cases: nothing below the cut-off, never more than the day count', () => {
	// Below LOW (500 characters) the curve is negative and is clamped to 0
	assert.equal(hybrid(0, 1, MULT.SCENE), 0);
	assert.equal(hybrid(400, 1, MULT.SCENE), 0);
	// Huge RP on one day is held to 1 mult; over two days to 2
	assert.equal(hybrid(1_000_000, 1, MULT.SCENE), 1);
	assert.equal(hybrid(1_000_000, 2, MULT.SCENE), 2);
	// No days at all earns nothing
	assert.equal(hybrid(10000, 0, MULT.SCENE), 0);
});

test('hybrid uses the settings it is given (table can be tuned on its own)', () => {
	// Raise the cut-off in a copy of the settings: the same RP now earns less than with the scene settings
	const tuned = { ...MULT.TABLE, SINGLE: { ...MULT.TABLE.SINGLE, LOW: 3000 } };
	assert.ok(hybrid(4000, 1, tuned) < hybrid(4000, 1, MULT.SCENE));
});
