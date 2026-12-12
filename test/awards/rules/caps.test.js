/// rules/caps.js tests (stage 1c): unit cap lookups, the daily mult cap split, scaling and overflow → RPP.
const test = require('node:test');
const assert = require('node:assert/strict');

const { CAP } = require('../../../utilities/awards/constants.js');
const caps = require('../../../utilities/awards/rules/caps.js');
const ExpUtils = require('../../../utilities/expUtils.js');

// Every level, 0 to 20
const LEVELS = Array.from({ length: 21 }, (_, i) => i);

// ── Lookups ─────────────────────────────────────────────────────────────

test('unitCap reads every level of every type, matching expUtils', () => {
	// Each type's unit cap is the same number today's getters return, level by level
	for (const level of LEVELS)
	{
		assert.equal(caps.unitCap('duel', level), ExpUtils.getDuelExpCap(level), `duel L${level}`);
		assert.equal(caps.unitCap('scene', level), ExpUtils.getRPExpCap(level), `scene L${level}`);
		assert.equal(caps.unitCap('table', level), ExpUtils.getTableExpCap(level), `table L${level}`);
	}
});

test('unitCap outside the table is 0, and an unknown type throws', () => {
	// NPC / skip markers and out-of-range levels earn nothing
	assert.equal(caps.unitCap('scene', -1), 0);
	assert.equal(caps.unitCap('scene', 21), 0);
	assert.equal(caps.unitCap('scene', null), 0);
	// A typo in the type must fail loudly rather than read as 0
	assert.throws(() => caps.unitCap('raid', 10), TypeError);
});

test('dayMultCap is each type\'s DAY_MULT', () => {
	assert.equal(caps.dayMultCap('duel'), CAP.DUEL.DAY_MULT);
	assert.equal(caps.dayMultCap('scene'), CAP.SCENE.DAY_MULT);
	assert.equal(caps.dayMultCap('table'), CAP.TABLE.DAY_MULT);
});

// ── split ───────────────────────────────────────────────────────────────

/// [label, earned, used, dayCap, expected appliedMult, overflowMult, ratio, rpp]
const SPLITS = [
	['well under the cap',             1,   0,   3, 1,   0,   1,   0],
	['plan example: 2.5 of 3 used',    1,   2.5, 3, 0.5, 0.5, 0.5, 500],
	['lands exactly on the cap',       1,   2,   3, 1,   0,   1,   0],
	['cap already reached',            1,   3,   3, 0,   1,   0,   1000],
	['already past the cap',           0.8, 3.5, 3, 0,   0.8, 0,   800],
	['float noise (3 − 2.7)',          0.5, 2.7, 3, 0.3, 0.2, 0.6, 200],
	['nothing earned',                 0,   1,   3, 0,   0,   1,   0],
	['duel: 1 per day, half used',     0.9, 0.5, 1, 0.5, 0.4, 0.5 / 0.9, 400],
];

for (const [label, earned, used, dayCap, applied, overflow, ratio, rpp] of SPLITS)
{
	test(`split: ${label}`, () => {
		const result = caps.split(earned, used, dayCap);
		assert.equal(result.appliedMult, applied, 'appliedMult');
		assert.equal(result.overflowMult, overflow, 'overflowMult');
		assert.equal(result.ratio, ratio, 'ratio');
		assert.equal(result.rpp, rpp, 'rpp');
		// The two parts always add back up to what was earned
		assert.equal(Math.round((result.appliedMult + result.overflowMult) * 1e6) / 1e6, earned, 'applied + overflow');
	});
}

// ── Scaling and RPP ─────────────────────────────────────────────────────

test('one cap ratio scales xp, gold and loot together (§16.12)', () => {
	// A table character who earned 1200 xp, 40 gold and 7 loot, at a 50% ratio, gets half of each
	const { ratio } = caps.split(1, 0.5, 1);
	assert.equal(ratio, 0.5);
	assert.equal(caps.scale('table', 'xp', 1200, ratio), 600);
	assert.equal(caps.scale('table', 'gp', 40, ratio), 20);
	assert.equal(caps.scale('table', 'lp', 7, ratio), 4, 'loot rounds to whole points (3.5 → 4)');
	// At ratio 1 nothing changes except rounding to the kind's step
	assert.equal(caps.scale('table', 'xp', 1200, 1), 1200);
});

test('duel exp keeps its exact value; scene and table exp round to 10 (§16.21)', () => {
	// Today's duel parity gives 563 exp (level 6 beats level 7): approval must pay 563, not 560
	assert.equal(caps.scale('duel', 'xp', 563, 1), 563);
	// Under the cap, duel exp rounds to whole exp only (563 × 0.5 = 281.5 → 282)
	assert.equal(caps.scale('duel', 'xp', 563, 0.5), 282);
	// Scenes and tables still round exp to 10
	assert.equal(caps.scale('scene', 'xp', 563, 1), 560);
	assert.equal(caps.scale('table', 'xp', 563, 1), 560);
	// The override is exp only: duel gold and RPP use the normal steps
	assert.equal(caps.roundStep('duel', 'gp'), 1);
	assert.equal(caps.roundStep('duel', 'rpp'), 10);
});

test('roundStep refuses a kind with no step', () => {
	// Rounding to `undefined` would give NaN, so an unknown kind fails loudly
	assert.throws(() => caps.roundStep('scene', 'gems'), TypeError);
});

test('rppFromMult pays 1000 per mult, rounded to 10', () => {
	assert.equal(caps.rppFromMult(1), 1000);
	assert.equal(caps.rppFromMult(0.25), 250);
	assert.equal(caps.rppFromMult(1.37), 1370);
	assert.equal(caps.rppFromMult(0.333), 330);
	assert.equal(caps.rppFromMult(0), 0);
});
