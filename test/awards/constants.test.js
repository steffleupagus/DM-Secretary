/// constants.js tests (stage 1b): the copied cap tables still match expUtils, and the catalog is well formed.
const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../../utilities/awards/constants.js');
const ExpUtils = require('../../utilities/expUtils.js');

// Every level, 0 to 20, for looping over the tables
const LEVELS = Array.from({ length: C.LEVEL.MAX + 1 }, (_, i) => i);

test('cap tables have an entry for every level 0-20', () => {
	// 21 entries each, so no level ever reads undefined
	for (const table of [C.CAP.DUEL.EXP, C.CAP.DUEL.PARITY, C.CAP.DUEL.GP, C.CAP.SCENE.EXP, C.CAP.TABLE.EXP])
		assert.equal(table.length, C.LEVEL.MAX + 1);
});

test('CAP tables match expUtils (until expUtils reads them from here)', () => {
	// The tables are copies for now: if either side is edited alone, this fails and names the level
	for (const level of LEVELS)
	{
		assert.equal(C.CAP.DUEL.EXP[level], ExpUtils.getDuelExpCap(level), `duel cap L${level}`);
		assert.deepEqual(C.CAP.DUEL.PARITY[level], ExpUtils.getDuelExp(level), `duel parity L${level}`);
		assert.equal(C.CAP.SCENE.EXP[level], ExpUtils.getRPExpCap(level), `scene cap L${level}`);
		assert.equal(C.CAP.TABLE.EXP[level], ExpUtils.getTableExpCap(level), `table cap L${level}`);
	}
});

test('daily mult caps (§8.1)', () => {
	// Duel 1, scene 3, table 1 mult per character per day
	assert.equal(C.CAP.DUEL.DAY_MULT, 1);
	assert.equal(C.CAP.SCENE.DAY_MULT, 3);
	assert.equal(C.CAP.TABLE.DAY_MULT, 1);
});

test('scene and table mult settings are separate objects (§16.1)', () => {
	// Same numbers today, but different objects, so one can be retuned without touching the other
	assert.deepEqual(C.MULT.SCENE, C.MULT.TABLE);
	assert.notEqual(C.MULT.SCENE, C.MULT.TABLE);
});

test('constants are frozen', () => {
	// Assigning to a frozen object only throws in strict mode, hence the directive.
	// Checks a nested array value and a nested object property.
	assert.throws(() => { 'use strict'; C.CAP.SCENE.EXP[10] = 0; }, TypeError);
	assert.throws(() => { 'use strict'; C.RPP.PER_MULT = 1; }, TypeError);
});

test('reward kinds per type (§8.4)', () => {
	// Duel: xp, gold, RPP · scene: xp, RPP · table: xp, gold, loot, RPP
	assert.deepEqual(C.REWARD_KINDS.duel, ['xp', 'gp', 'rpp']);
	assert.deepEqual(C.REWARD_KINDS.scene, ['xp', 'rpp']);
	assert.deepEqual(C.REWARD_KINDS.table, ['xp', 'gp', 'lp', 'rpp']);
	// Every kind any type uses has a rounding step
	for (const kinds of Object.values(C.REWARD_KINDS))
		for (const kind of kinds)
			assert.ok(kind.toUpperCase() in C.ROUND, `ROUND.${kind.toUpperCase()}`);
});

test('every issue has a valid severity, audience and types', () => {
	// Walk the whole catalog: each entry must use known values and be findable by its 'GROUP.NAME' code
	const severities = Object.values(C.SEVERITY), types = Object.values(C.TYPE);
	for (const [group, issues] of Object.entries(C.ISSUE))
		for (const [name, def] of Object.entries(issues))
		{
			const code = `${group}.${name}`;
			assert.ok(severities.includes(def.severity), `${code} severity`);
			assert.ok(['dm', 'all'].includes(def.audience), `${code} audience`);
			assert.ok(def.types.length && def.types.every(t => types.includes(t)), `${code} types`);
			assert.equal(C.issueDef(code), def);
		}
	// The one issue that must stop approval
	assert.equal(C.ISSUE.DUEL.OUTCOME_UNRESOLVED.severity, 'block');
});

test('issueDef rejects unknown codes', () => {
	// Unknown group, unknown name, group only, too many parts, nothing
	for (const code of ['NOPE.X', 'AWARD.NOPE', 'AWARD', 'AWARD.CAPPED.X', undefined])
		assert.equal(C.issueDef(code), undefined, String(code));
});
