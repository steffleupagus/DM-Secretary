/// Tests for what an NPC's roleplay is worth to the character who gets its exp (rules/reassign.js). Only maths.
const test = require('node:test');
const assert = require('node:assert/strict');

const { MULT } = require('../../utilities/awards/constants.js');
const { calcRoleplayMult } = require('../../utilities/awards/rules/mult.js');
const { calcAddedMult } = require('../../utilities/awards/rules/reassign.js');

/// Roleplay of a length, on some days
const rp = (length, ...dates) => ({ length, dates });
const added = (npc, ...others) => calcAddedMult(npc, others, MULT.SCENE);

test('an NPC is worth its own multiplier to a character who earned nothing in the scene', () =>
{
	for (const length of [600, 1000, 2000, 5000, 9000, 20000])
		for (const days of [['a'], ['a', 'b'], ['a', 'b', 'c']])
			assert.equal(added(rp(length, ...days)), calcRoleplayMult(length, days.length, MULT.SCENE), `${length} over ${days.length} days`);
});

/// 10000 characters on one day are already the full 1. On another day they add more
test('to a character who was in the scene, only the difference counts', () =>
{
	assert.equal(added(rp(10000, 'a'), rp(10000, 'a')), 0);
	assert.equal(added(rp(10000, 'b'), rp(10000, 'a')), 1);
	// The day they share counts once, so this is still two days
	assert.equal(added(rp(10000, 'a', 'b'), rp(10000, 'a')), 1);
});

/// Given one after the other, NPCs earn together what all the roleplay would earn at once. It never comes to less than nothing
test('NPCs given one after the other earn no more than all of it together', () =>
{
	const pieces = [rp(1500, 'a'), rp(2500, 'a', 'b'), rp(4000, 'c'), rp(800, 'b')];
	const steps = pieces.map((piece, i) => added(piece, ...pieces.slice(0, i)));
	assert.ok(steps.every(step => step >= 0));
	assert.ok(steps.reduce((sum, step) => sum + step, 0) <= calcRoleplayMult(8800, 3, MULT.SCENE) + 1e-9, String(steps));
});
