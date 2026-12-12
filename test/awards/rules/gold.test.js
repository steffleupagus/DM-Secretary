/// rules/gold.js tests (stage 1c): duel gold for 1v1 wins and losses at several level gaps, a partial loss,
/// and the table gold/loot placeholder.
const test = require('node:test');
const assert = require('node:assert/strict');

const { duelGold, duelGoldCap, tableReward } = require('../../../utilities/awards/rules/gold.js');

/// A 1v1: winner and loser at the given levels, nobody knocked out on the winning side
function oneVsOne(winLevel, lossLevel)
{
	return [
		{ level: winLevel, win: true, partial: false, hpCur: 10 },
		{ level: lossLevel, win: false, partial: false, hpCur: 0 },
	];
}

/// [label, winner level, loser level, winner gold, loser gold]
/// Purse = the loser's gold cap. Winner takes 75% of it, loser 25%, each held to their own gold cap.
const DUELS = [
	['even match, 10 v 10',          10, 10, 42, 14],		// purse 56: 42 and 14
	['5 beats 6 (winner capped)',     5,  6, 16,  6],		// purse 24: 18 → capped to 16; 6
	['6 beats 5',                     6,  5, 12,  4],		// purse 16: 12 and 4
	['3 beats 20 (winner capped)',    3, 20,  4, 70],		// purse 280: 210 → capped to 4; 70
	['20 beats 3',                   20,  3,  3,  1],		// purse 4: 3 and 1
];

for (const [label, winLevel, lossLevel, winGold, lossGold] of DUELS)
{
	test(`duelGold 1v1: ${label}`, () => {
		const [winner, loser] = duelGold(oneVsOne(winLevel, lossLevel));
		assert.equal(winner.gp, winGold, 'winner');
		assert.equal(loser.gp, lossGold, 'loser');
		// The purse in a 1v1 is always the loser's own gold cap
		assert.equal(winner.purse, duelGoldCap(lossLevel));
		// Nobody is ever paid more than their own gold cap
		assert.ok(winner.gp <= winner.cap && loser.gp <= loser.cap);
	});
}

test('duelGold: a loser with no gold cap (level 2) gives an empty purse, not NaN', () => {
	// The losing side's caps total 0: the guard added in the port stops 0 / 0
	const [winner, loser] = duelGold(oneVsOne(10, 2));
	assert.equal(winner.gp, 0);
	assert.equal(loser.gp, 0);
	assert.equal(loser.poolPct, 0);
});

test('duelGold: a partial loser takes half of the purse made by the winners they knocked out', () => {
	// Two level 10 winners (one knocked out) beat one level 10 loser who knocked that winner out
	const result = duelGold([
		{ level: 10, win: true, partial: false, hpCur: 0 },		// knocked out, but on the winning side
		{ level: 10, win: true, partial: false, hpCur: 12 },
		{ level: 10, win: false, partial: true, hpCur: 0 },
	]);
	// Winners: purse 56 (the loser's cap) × 75% × their half of the winners' caps (56 / 112) = 21 each
	assert.deepEqual(result.map(c => c.gp), [21, 21, 28]);
	// Partial loser: the purse is the knocked-out winner's cap (56) × 50% × 100% = 28
	assert.equal(result[2].purse, 56);
	assert.equal(result[2].share, 0.5);
});

test('tableReward is null until the table gold and loot values exist (§16.11)', () => {
	// The caller turns null into AWARD.NO_REWARD_TABLE instead of paying a silent 0
	assert.equal(tableReward('gp', 10, 1), null);
	assert.equal(tableReward('lp', 10, 1), null);
});
