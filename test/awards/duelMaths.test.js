/// Duel maths tests: exp must match the live bot's, and gold must follow its rule. No Discord or database.
const test = require('node:test');
const assert = require('node:assert/strict');

const { CAP, PARITY } = require('../../utilities/awards/constants.js');
const { duelExp } = require('../../utilities/awards/rules/exp.js');
const { duelGold } = require('../../utilities/awards/rules/gold.js');
const { calculate } = require('../../utilities/awards/types/duel/calc.js');
// The live bot's own tables
const ExpUtils = require('../../utilities/expUtils.js');

/// Every level there is: 0 to 20
const LEVELS = Array.from({ length: 21 }, (_, level) => level);

/// An award with two characters, holding only what calculate() uses. The first one wins unless `wins` says otherwise.
function makeAward(levels, wins = [true, false])
{
	return { participants: levels.map((level, i) =>
		({ level, win: wins[i], mult: 0, reward: { xp: { calc: 0 }, gp: { calc: 0 } } })) };
}

/// Each character's [exp, gold], in order
const amountsOf = (award) => award.participants.map(p => [p.reward.xp.calc, p.reward.gp.calc]);

// ── Exp ─────────────────────────────────────────────────────────────────

/// The new code has its own copy of the live bot's exp tables. Compares the two at every level, so a typo or a
/// later change to only one of them shows up here.
test('the copied exp tables match the live ones', () => {
	for (const level of LEVELS)
	{
		assert.equal(CAP.DUEL.EXP[level], ExpUtils.getDuelExpCap(level), `limit for level ${level}`);
		assert.deepEqual(PARITY.DUEL[level], ExpUtils.getDuelExp(level), `exp for level ${level}`);
	}
	// No extra or missing levels at the end
	assert.deepEqual([CAP.DUEL.EXP.length, CAP.DUEL.GP.length, PARITY.DUEL.length], [21, 21, 21]);
});

/// A duel's prize is the limit for the loser's level: about three quarters to the winner and the rest to the loser, in whole exp.
/// Catches a typo that is in both tables, which comparing them can't
test('both sides together get the limit for the loser\'s level', () => {
	for (const level of LEVELS)
	{
		const [won, lost] = PARITY.DUEL[level], cap = CAP.DUEL.EXP[level];
		assert.equal(won + lost, cap, `level ${level}`);
		assert.ok(Math.abs(lost - cap / 4) < 1, `loser's part at level ${level}`);
	}
});

/// Works out the exp for all 441 pairings of levels 0 to 20, and checks both sides against the live bot's rule.
test('exp follows the live rule for every pair of levels', () => {
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			// The rule in funcsDuel.calculateExp: the loser's level sets both amounts, each held to that side's own limit
			const [won, lost] = ExpUtils.getDuelExp(l);
			const { winner, loser } = duelExp(w, l);
			assert.equal(winner.xp, Math.min(won, ExpUtils.getDuelExpCap(w)), `winner, ${w} beats ${l}`);
			assert.equal(loser.xp, Math.min(lost, ExpUtils.getDuelExpCap(l)), `loser, ${w} beats ${l}`);
		}
});

/// A draw gives both sides what the live bot's ⏸️ button does: half of the limit for the loser's level, each held to their own limit.
/// Compares every pair of levels, and checks that it is always whole exp
test('a draw follows the live rule for every pair of levels', () => {
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			const half = ExpUtils.getDuelExpCap(l) / 2;
			const { winner, loser } = duelExp(w, l, true);
			assert.deepEqual([winner.xp, loser.xp], [Math.min(half, ExpUtils.getDuelExpCap(w)), half], `${w} draws with ${l}`);
			assert.ok(Number.isInteger(winner.xp) && Number.isInteger(loser.xp));
		}
	// Gold is shared the same way: half of the prize of 24 each
	assert.deepEqual(duelGold(5, 6, true), { winner: 12, loser: 12 });
});

/// Besides the exp, each side gets a "mult": how much of their own limit the exp is, from 0 to 1. Checks it for a
/// winner at their limit, a loser below theirs, and a level whose limit is 0.
test('mult is the exp as a part of the character\'s own limit', () => {
	// 5 beats 8: the winner reaches their limit of 500, and the loser gets 225 of 900
	const { winner, loser } = duelExp(5, 8);
	assert.deepEqual([winner, loser], [{ xp: 500, mult: 1 }, { xp: 225, mult: 0.25 }]);
	// Level 2 has a limit of 0: the mult must be 0, not NaN
	assert.equal(duelExp(2, 5).winner.mult, 0);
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
	test(`gold: ${label}`, () => assert.deepEqual(duelGold(w, l), { winner, loser }));

// ── The whole duel ──────────────────────────────────────────────────────

/// Works out a whole duel, level 5 beating level 6, and checks both characters' exp and gold. Then does it again with
/// the loser listed first: the amounts must follow who won, not the order.
test('calculate fills in both characters, whichever is listed first', () => {
	const award = makeAward([5, 6]);
	calculate(award);
	assert.deepEqual(amountsOf(award), [[450, 16], [150, 6]]);
	assert.deepEqual(award.participants.map(p => p.mult), [0.9, 0.25]);

	// The same duel with the loser listed first
	const swapped = makeAward([6, 5], [false, true]);
	calculate(swapped);
	assert.deepEqual(amountsOf(swapped), [[150, 6], [450, 16]]);
});

/// If nobody has won, nobody earns anything. The duel is worked out once with a winner first, to check that those
/// amounts are cleared and not left behind.
test('calculate gives nothing without a winner, and clears earlier amounts', () => {
	// Worked out once with a winner, then again after the winner is withdrawn
	const award = makeAward([5, 6]);
	calculate(award);
	for (const p of award.participants)
		p.win = null;
	calculate(award);
	assert.deepEqual(amountsOf(award), [[0, 0], [0, 0]]);
	assert.deepEqual(award.participants.map(p => p.mult), [0, 0]);
});

/// The duel maths only works for a 1v1. One character or three must give an error, not a wrong amount.
test('calculate refuses anything but two characters', () => {
	assert.throws(() => calculate(makeAward([5])), TypeError);
	assert.throws(() => calculate(makeAward([5, 6, 7], [true, false, false])), TypeError);
});
