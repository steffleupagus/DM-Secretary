/// rules/exp.js tests (stage 1c): mult ↔ exp conversions and 1v1 duel parity exp.
const test = require('node:test');
const assert = require('node:assert/strict');

const exp = require('../../../utilities/awards/rules/exp.js');
const { unitCap } = require('../../../utilities/awards/rules/caps.js');
const ExpUtils = require('../../../utilities/expUtils.js');

// Earning levels (3-20) and a spread of mults, including ones that don't land on a multiple of 10
const LEVELS = Array.from({ length: 18 }, (_, i) => i + 3);
const MULTS = [0, 0.1, 0.25, 0.5, 0.75, 1, 1.33, 1.5, 2.3, 3];

// ── mult ↔ exp ──────────────────────────────────────────────────────────

test('expFromMult matches calculateRoleplayExp for scenes', () => {
	// Today's scene exp is getRPExpCap(level) × mult rounded to 10; check every level and mult
	for (const level of LEVELS)
		for (const mult of MULTS)
			assert.equal(exp.expFromMult('scene', level, mult), ExpUtils.calculateRoleplayExp(level, mult), `L${level} ×${mult}`);
});

test('expFromMult keeps duel exp exact (whole exp, not tens, §16.21)', () => {
	// A duel winner's 563 exp at level 6 (cap 600) converts to a mult and back to exactly 563
	assert.equal(exp.expFromMult('duel', 6, exp.multFromExp('duel', 6, 563)), 563);
	// Every parity value survives the round trip at the winner's and loser's level
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			const { winner, loser } = exp.duelParity(w, l);
			assert.equal(exp.expFromMult('duel', w, winner.mult), winner.xp, `win L${w} vs L${l}`);
			assert.equal(exp.expFromMult('duel', l, loser.mult), loser.xp, `loss L${l} vs L${w}`);
		}
});

test('mult → exp → mult round-trips to within one rounding step', () => {
	// expFromMult rounds to at most 10 exp (whole exp for duels), so the exp is off by at most 5 and the mult by at
	// most 5 / unit cap
	for (const type of ['duel', 'scene', 'table'])
		for (const level of LEVELS)
			for (const mult of MULTS)
			{
				const back = exp.multFromExp(type, level, exp.expFromMult(type, level, mult));
				const tolerance = 5 / unitCap(type, level) + 1e-9;
				assert.ok(Math.abs(back - mult) <= tolerance, `${type} L${level} ×${mult} → ${back}`);
			}
});

test('exp → mult → exp is exact for multiples of 10', () => {
	// Any exp the bot itself produces (a multiple of 10) survives the trip unchanged
	for (const type of ['duel', 'scene', 'table'])
		for (const level of LEVELS)
			for (const xp of [0, 10, 150, 600, 1230, 5700])
				assert.equal(exp.expFromMult(type, level, exp.multFromExp(type, level, xp)), xp, `${type} L${level} ${xp} xp`);
});

test('levels without a unit cap convert to 0 either way', () => {
	// Levels 0-2 earn nothing, and dividing by their 0 cap must not give NaN or Infinity
	for (const level of [0, 1, 2])
	{
		assert.equal(exp.expFromMult('scene', level, 1.5), 0);
		assert.equal(exp.multFromExp('scene', level, 500), 0);
	}
});

// ── Duel parity ─────────────────────────────────────────────────────────

/// [label, winner level, loser level, winner xp, loser xp]: the cases from test/golden/duelExp.test.js
const DUELS = [
	['5 beats 6',                    5,  6,  450,  150],
	['5 beats 8, winner capped',     5,  8,  500,  225],
	['6 beats 7',                    6,  7,  563,  187],
	['3 beats 20, winner capped',    3, 20,  150, 1425],
	['20 beats 3',                  20,  3,  113,   37],
];

for (const [label, winLevel, lossLevel, winXp, lossXp] of DUELS)
{
	test(`duelParity: ${label}`, () => {
		const result = exp.duelParity(winLevel, lossLevel);
		// Same exp and caps as today's calculateExp
		assert.deepEqual([result.winner.xp, result.loser.xp], [winXp, lossXp]);
		assert.equal(result.winner.cap, unitCap('duel', winLevel));
		assert.equal(result.loser.cap, unitCap('duel', lossLevel));
		// Each side's mult is its exp over its own unit cap (a capped winner earns exactly 1)
		assert.equal(result.winner.mult, winXp / result.winner.cap);
		assert.equal(result.loser.mult, lossXp / result.loser.cap);
	});
}

test('duelParity matches calculateExp\'s rule for every level pairing', () => {
	// The pool comes from the loser's level and each side is clamped to its own cap
	for (const w of LEVELS)
		for (const l of LEVELS)
		{
			const [winRaw, lossRaw] = ExpUtils.getDuelExp(l);
			const result = exp.duelParity(w, l);
			assert.equal(result.winner.xp, Math.min(winRaw, ExpUtils.getDuelExpCap(w)), `win L${w} vs L${l}`);
			assert.equal(result.loser.xp, Math.min(lossRaw, ExpUtils.getDuelExpCap(l)), `loss L${l} vs L${w}`);
		}
});
