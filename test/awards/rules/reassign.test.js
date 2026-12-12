/// rules/reassign.js tests (stage 1c): RP merging, the merge difference (today's handleNPC maths), rewards at the
/// target's level, target level limits and Take RPP.
const test = require('node:test');
const assert = require('node:assert/strict');

const { MULT } = require('../../../utilities/awards/constants.js');
const reassign = require('../../../utilities/awards/rules/reassign.js');
const { hybrid } = require('../../../utilities/awards/rules/mult.js');
const { expFromMult } = require('../../../utilities/awards/rules/exp.js');
const ExpUtils = require('../../../utilities/expUtils.js');
const Utils = require('../../../utilities/utilFuncs.js');
const rpData = require('../../../data/tests/scene_rp_Data.json');
const pcData = require('../../../data/tests/scene_pc_Data.json');

/// A fixture entry's RP in the shape the rules take: { length, posts, dates }
const rpOf = (entry) => ({ length: entry.rp.length, posts: entry.rp.posts, dates: [...entry.daily] });

///
/// The difference handleNPC awards today, written with today's own functions (calculateHybridRPMult and
/// utilFuncs.precise): mult(merged RP) − mult(target RP), + 0.001, cut to 1 decimal, never negative.
///
function handleNpcDiff(source, target)
{
	const dates = [...new Set([...(target?.dates ?? []), ...source.dates])];
	const before = target ? ExpUtils.calculateHybridRPMult(target.length, target.dates.length) : 0;
	const after = ExpUtils.calculateHybridRPMult(source.length + (target?.length ?? 0), dates.length);
	return Math.max(0, Utils.precise(after - before + 0.001, 1));
}

// ── Merging RP ──────────────────────────────────────────────────────────

test('mergeRp combines two entries like consolidateData (scene fixtures)', () => {
	// Pipwren posts as two entries in the raw RP data; merged, they must equal the consolidated record
	const [first, second] = rpData.filter(e => e.char === 'Pipwren').map(rpOf);
	const merged = reassign.mergeRp(first, second);
	const expected = pcData.find(e => e.char === 'Pipwren');
	assert.equal(merged.length, expected.rp.length);
	assert.equal(merged.posts, expected.rp.posts);
	// 28.4.2025 appears in both entries but counts once: 3 distinct days
	assert.equal(merged.days, expected.rp.days);
	// And the merged RP earns the mult the bot recorded
	assert.equal(hybrid(merged.length, merged.days, MULT.SCENE), expected.xp);
});

test('mergeRp needs dates on both sides', () => {
	// Without the dates the distinct-day count can't be worked out, so it refuses rather than guessing
	assert.throws(() => reassign.mergeRp({ length: 1, posts: 1 }, { length: 1, posts: 1, dates: [] }), TypeError);
});

// ── Merge difference ────────────────────────────────────────────────────

test('mergeMult matches today\'s handleNPC maths for every fixture pairing', () => {
	// Every raw entry as the source, merged into every consolidated character as the target (and into nobody)
	for (const source of rpData.map(rpOf))
	{
		assert.equal(reassign.mergeMult(source, null, MULT.SCENE).mult, handleNpcDiff(source, null), 'no target');
		for (const targetEntry of pcData)
		{
			const target = rpOf(targetEntry);
			assert.equal(reassign.mergeMult(source, target, MULT.SCENE).mult, handleNpcDiff(source, target),
						 `${source.length} chars into ${targetEntry.char}`);
		}
	}
});

test('mergeMult awards only the difference, not the sum of two mults', () => {
	// Two 1-day entries of 3000 characters on different days: merging gives far less than adding their mults
	const a = { length: 3000, posts: 2, dates: ['1.1.2026'] };
	const b = { length: 3000, posts: 2, dates: ['2.1.2026'] };
	const { before, after, mult } = reassign.mergeMult(b, a, MULT.SCENE);
	assert.equal(before, hybrid(3000, 1, MULT.SCENE));
	assert.equal(after, hybrid(6000, 2, MULT.SCENE));
	assert.ok(mult < before * 2, 'less than adding the two mults');
	assert.ok(mult >= 0);
});

// ── Rewards at the target's level ───────────────────────────────────────

test('rewardsAt recalculates every non-RPP kind at the level', () => {
	// Scene: exp only. Table: exp plus gold and loot, which are null until their tables exist (§16.11)
	assert.deepEqual(reassign.rewardsAt('scene', 10, 1), { xp: 1200 });
	assert.deepEqual(reassign.rewardsAt('table', 10, 1), { xp: 1000, gp: null, lp: null });
	// The same mult buys different exp at different levels
	assert.equal(reassign.rewardsAt('scene', 5, 1.5).xp, expFromMult('scene', 5, 1.5));
	// Duels can't be reassigned (§16.3)
	assert.throws(() => reassign.rewardsAt('duel', 10, 1), TypeError);
});

test('toCharacter moves the merged mult and prices it at the target\'s level', () => {
	// An NPC's 1-day RP going to a level 8 character who didn't take part
	const source = { length: 4000, posts: 3, dates: ['3.1.2026'] };
	const result = reassign.toCharacter('scene', source, { level: 8, rp: null }, MULT.SCENE);
	assert.equal(result.mult, handleNpcDiff(source, null));
	assert.deepEqual(result.rewards, { xp: expFromMult('scene', 8, result.mult) });
	// The same RP going to a character who also took part gets only the merge difference
	const target = { length: 2500, posts: 2, dates: ['3.1.2026'] };
	const merged = reassign.toCharacter('scene', source, { level: 8, rp: target }, MULT.SCENE);
	assert.equal(merged.mult, handleNpcDiff(source, target));
	assert.equal(merged.merge.before, hybrid(2500, 1, MULT.SCENE));
});

test('toCharacter accepts levels 3-20 only (Level 20 can receive, §16.18)', () => {
	const source = { length: 4000, posts: 3, dates: ['3.1.2026'] };
	// The ends of the range work
	for (const level of [3, 20])
		assert.doesNotThrow(() => reassign.toCharacter('scene', source, { level, rp: null }, MULT.SCENE), `L${level}`);
	// Below 3 (no unit cap), above 20, NPC / skip markers and a missing level are refused
	for (const level of [2, 21, 0, -1, undefined])
		assert.throws(() => reassign.toCharacter('scene', source, { level, rp: null }, MULT.SCENE), TypeError, `L${level}`);
});

test('takeRpp pays 1000 per mult (today\'s NPC_RPP_AMOUNT × mult)', () => {
	assert.equal(reassign.takeRpp(0.8), 800);
	assert.equal(reassign.takeRpp(1.5), 1500);
	assert.equal(reassign.takeRpp(0), 0);
});
