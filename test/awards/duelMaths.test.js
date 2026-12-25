/// Duel maths tests: exp and gold must follow their rules at every level. No Discord or database.
const test = require('node:test');
const assert = require('node:assert/strict');

const { CAP } = require('../../utilities/awards/constants.js');
const { calcDuelExp } = require('../../utilities/awards/rules/exp.js');
const { calcDuelGold } = require('../../utilities/awards/rules/gold.js');
const { populateDuelRewards } = require('../../utilities/awards/types/duel/calc.js');

/// Every level there is: 0 to 20
const LEVELS = Array.from({ length: 21 }, (_, level) => level);

/// An award with two characters, holding only what populateDuelRewards() uses. The first one wins unless `wins` says otherwise.
function makeAward(levels, wins = [true, false])
{
	return { participants: levels.map((level, i) =>
		({ level, win: wins[i], mult: 0, reward: { xp: { calc: 0 }, gp: { calc: 0 } } })) };
}

/// Each character's [exp, gold], in order
const amountsOf = (award) => award.participants.map(p => [p.reward.xp.calc, p.reward.gp.calc]);

// ── Exp ─────────────────────────────────────────────────────────────────

/// What a duel gives between two characters of the same level, for levels 0 to 20: [winner, loser]. Written out, not worked out, so
/// that a change to the limits or to the sums that changes anyone's exp is noticed
const PAID = [
	[0, 0],			[0, 0],			[0, 0],			//  0,  1,  2
	[113, 37],		[188, 62],		[375, 125],		//  3,  4,  5
	[450, 150],		[563, 187],		[675, 225],		//  6,  7,  8
	[825, 275],		[900, 300],		[1200, 400],	//  9, 10, 11
	[1500, 500],	[1650, 550],	[1875, 625],	// 12, 13, 14
	[2100, 700],	[2400, 800],	[2925, 975],	// 15, 16, 17
	[3150, 1050],	[3675, 1225],	[4275, 1425],	// 18, 19, 20
];

/// Every level must have a limit, and pay exactly what is written above
test('each level pays the right exp', () => {
	// One entry for each level, with none missing or left over at the end
	assert.deepEqual([CAP.DUEL.EXP.length, CAP.DUEL.GP.length], [21, 21]);
	for (const level of LEVELS)
	{
		const { winner, loser } = calcDuelExp(level, level);
		assert.deepEqual([winner.xp, loser.xp], PAID[level], `level ${level}`);
	}
	// A level that doesn't exist earns nothing
	assert.deepEqual(calcDuelExp(21, 21), { winner: { xp: 0, mult: 0 }, loser: { xp: 0, mult: 0 } });
});

/// Works out the exp for all 441 pairings of levels 0 to 20, and checks both sides against the rule.
test('exp follows the rule for every pair of levels', () => {
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			// The loser's level sets both amounts, each held to that side's own limit
			const [won, lost] = PAID[l];
			const { winner, loser } = calcDuelExp(w, l);
			assert.equal(winner.xp, Math.min(won, CAP.DUEL.EXP[w]), `winner, ${w} beats ${l}`);
			assert.equal(loser.xp, Math.min(lost, CAP.DUEL.EXP[l]), `loser, ${w} beats ${l}`);
		}
});

/// A draw gives both sides half of the limit for the loser's level, each held to their own limit. Tries every pair of levels, and checks
/// that it is always whole exp
test('a draw follows the rule for every pair of levels', () => {
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			const half = CAP.DUEL.EXP[l] / 2;
			const { winner, loser } = calcDuelExp(w, l, true);
			assert.deepEqual([winner.xp, loser.xp], [Math.min(half, CAP.DUEL.EXP[w]), half], `${w} draws with ${l}`);
			assert.ok(Number.isInteger(winner.xp) && Number.isInteger(loser.xp));
		}
	// Gold is shared the same way: half of the prize of 24 each
	assert.deepEqual(calcDuelGold(5, 6, true), { winner: 12, loser: 12 });
});

/// Besides the exp, each side gets a "mult": how much of their own limit the exp is, from 0 to 1. Checks it for a
/// winner at their limit, a loser below theirs, and a level whose limit is 0.
test('mult is the exp as a part of the character\'s own limit', () => {
	// 5 beats 8: the winner reaches their limit of 500, and the loser gets 225 of 900
	const { winner, loser } = calcDuelExp(5, 8);
	assert.deepEqual([winner, loser], [{ xp: 500, mult: 1 }, { xp: 225, mult: 0.25 }]);
	// Level 2 has a limit of 0: the mult must be 0, not NaN
	assert.equal(calcDuelExp(2, 5).winner.mult, 0);
});

// ── Gold ────────────────────────────────────────────────────────────────

/// [what happens, winner's level, loser's level, winner's gold, loser's gold]
const GOLD = [
	['even match, 10 beats 10',			10, 10, 42, 14],	// The prize is 56: 42 and 14
	['6 beats 5',						 6,  5, 12,  4],	// The prize is 16: 12 and 4
	['5 beats 6, winner at the limit',	 5,  6, 16,  6],	// The prize is 24: 18, held to 16, and 6
	['3 beats 20, winner at the limit',	 3, 20,  4, 70],	// The prize is 280: 210, held to 4, and 70
	['10 beats 2, no prize',			10,  2,  0,  0],	// Level 2 has no gold
];

/// Runs one test for each row of the table above. The winner gets three quarters of the prize and the loser one quarter,
/// and the rows cover the winner being held to their own limit and a loser's level that has no prize.
for (const [label, w, l, winner, loser] of GOLD)
	test(`gold: ${label}`, () => assert.deepEqual(calcDuelGold(w, l), { winner, loser }));

// ── The whole duel ──────────────────────────────────────────────────────

/// Works out a whole duel, level 5 beating level 6, and checks both characters' exp and gold. Then does it again with
/// the loser listed first: the amounts must follow who won, not the order.
test('populateDuelRewards fills in both characters, whichever is listed first', () => {
	const award = makeAward([5, 6]);
	populateDuelRewards(award);
	assert.deepEqual(amountsOf(award), [[450, 16], [150, 6]]);
	assert.deepEqual(award.participants.map(p => p.mult), [0.9, 0.25]);

	// The same duel with the loser listed first
	const swapped = makeAward([6, 5], [false, true]);
	populateDuelRewards(swapped);
	assert.deepEqual(amountsOf(swapped), [[150, 6], [450, 16]]);
});

/// If nobody has won, nobody earns anything. The duel is worked out once with a winner first, to check that those
/// amounts are cleared and not left behind.
test('populateDuelRewards gives nothing without a winner, and clears earlier amounts', () => {
	// Worked out once with a winner, then again after the winner is withdrawn
	const award = makeAward([5, 6]);
	populateDuelRewards(award);
	for (const p of award.participants)
		p.win = null;
	populateDuelRewards(award);
	assert.deepEqual(amountsOf(award), [[0, 0], [0, 0]]);
	assert.deepEqual(award.participants.map(p => p.mult), [0, 0]);
});

/// The duel maths only works for a 1v1. One character or three must give an error, not a wrong amount.
test('populateDuelRewards refuses anything but two characters', () => {
	assert.throws(() => populateDuelRewards(makeAward([5])), TypeError);
	assert.throws(() => populateDuelRewards(makeAward([5, 6, 7], [true, false, false])), TypeError);
});
