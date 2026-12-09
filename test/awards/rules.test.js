/// Tests for the pure reward maths in utilities/awards/rules/: exp caps, the RP multiplier, duel exp and gold,
/// and the daily cap. Most tests compare the new code with the live code it was copied from
/// (utilities/expUtils.js), or with saved results from the old bot in data/test/, so any drift shows up.
///
/// Run with `npm test`. Each `test(...)` block is one check; `assert` lines are the expected results.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const Exp = require('../../utilities/awards/rules/exp.js');
const Duel = require('../../utilities/awards/rules/duel.js');
const Table = require('../../utilities/awards/rules/table.js');
const { CAP, capsFor } = require('../../utilities/awards/rules/caps.js');	// CAP.DUEL.EXP, CAP.SCENE.DAILY, ...
const LiveExp = require('../../utilities/expUtils.js');	// The live code these rules were copied from

/// Load a saved example from data/test/ (names and IDs there are placeholders)
const fixture = (name) => require(path.join(__dirname, '../../data/test', name));
const LEVELS = Array.from({ length: 21 }, (_, level) => level);	// 0 to 20
const PLAYABLE = LEVELS.filter(level => level >= 3);			// Characters start at level 3

// The per-level exp caps (RP and duel) must be exactly the live tables, for every level
test('exp caps match the live tables', () => {
	for (const level of LEVELS) {
		assert.equal(Exp.getRPExpCap(level), LiveExp.getRPExpCap(level), `RP cap, level ${level}`);
		assert.equal(Exp.getDuelExpCap(level), LiveExp.getDuelExpCap(level), `duel cap, level ${level}`);
	}
	assert.equal(Exp.getDuelExpCap(21), 0, 'past level 20 there is no cap, so no exp');
});

// The RP multiplier (from total characters written and days posted) and the exp it gives
// must match the live code across a spread of inputs
test('RP multiplier and roleplay exp match the live code', () => {
	const totals = [0, 499, 500, 750, 1000, 2500, 4999, 5000, 7500, 10000, 20000, 40000, 100000];	// Characters written
	for (const total of totals)
		for (const days of [1, 2, 3, 5, 10])
			assert.equal(Exp.calculateHybridRPMult(total, days), LiveExp.calculateHybridRPMult(total, days), `${total} chars over ${days} days`);
	for (const level of LEVELS)
		for (const mult of [0, 0.3, 1, 2.6, 3])
			assert.equal(Exp.calculateRoleplayExp(level, mult), LiveExp.calculateRoleplayExp(level, mult), `level ${level} × ${mult}`);
});

// Same check on real (anonymized) scene data: every character's multiplier matches live,
// and stays between 0 and the smaller of 3 and their number of days
test('RP multiplier matches the live code for every character in sceneData_raw.json', () => {
	const { userData } = fixture('sceneData_raw.json');
	let checked = 0;
	for (const user of Object.values(userData))
		for (const [name, rp] of Object.entries(user.char)) {
			const days = Object.keys(rp.dates).length;	// The old format keys posts by date
			const mult = Exp.calculateHybridRPMult(rp.length, days);
			assert.equal(mult, LiveExp.calculateHybridRPMult(rp.length, days), name);
			assert.ok(mult >= 0 && mult <= Math.min(3, days), `${name}: ${mult}`);
			++checked;
		}
	assert.equal(checked, 4, 'all four characters in the file were checked');
});

// Days are counted, not spanned: several posts on one day are 1 day, and the gap between days doesn't matter
test('RP days are distinct days posted on, not the span between them', () => {
	const day = 86400, first = 1765152000;	// 8 Dec 2025 00:00 UTC
	// Three posts on the 8th (including one a second before midnight) and two on the 16th
	const posts = [first + 60, first + 3600, first + 8 * day + 10, first + day - 1, first + 8 * day + 500];
	assert.deepEqual(Exp.rpDays(posts), [first, first + 8 * day], '2 days, not 9');
	assert.deepEqual(Exp.rpDays([]), []);
});

// Two saved duels from the old bot (a 2v1 and a four-way). The new code must reproduce every
// character's exp, gold and the breakdown behind them exactly.
for (const name of ['duelData.json', 'duelData_2.json']) {
	test(`duel exp and gold reproduce ${name}`, () => {
		const data = fixture(name);
		const results = Duel.calculateDuel(data.chars);
		data.chars.forEach((c, i) => {
			const exp = Duel.calculateDuelExp(data.chars)[i];
			const gold = Duel.calculateDuelGold(data.chars, Duel.calculateDuelExp(data.chars))[i];
			assert.equal(results[i].xp, c.xpAmt, `${c.char} exp`);
			assert.deepEqual(exp.xpData, c.xpData, `${c.char} exp breakdown`);
			assert.equal(results[i].gp, c.gpAmt, `${c.char} gold`);
			assert.deepEqual(gold.gpData, c.gpData, `${c.char} gold breakdown`);
			// The multiplier used for the daily cap is exp ÷ the character's duel cap
			assert.equal(results[i].mult, c.xpAmt / c.xpCap, `${c.char} multiplier`);
		});
	});
}

// Every 1v1 pairing of levels 3–20 against the live 1v1 table. The new formula agrees everywhere
// except four loser values where the live table differs (listed in KNOWN); the test pins those
// so any other difference fails.
test('1v1 duel exp matches the live table, apart from four known differences', () => {
	// Loser's level → [live value, new value]. The live loser column rounds .5 down at levels 3, 4 and 7,
	// and has 1125 at level 19 (25% of 4900 is 1225)
	const KNOWN = { 3: [37, 38], 4: [62, 63], 7: [187, 188], 19: [1125, 1225] };
	for (const winLevel of PLAYABLE)
		for (const loseLevel of PLAYABLE) {
			const chars = [
				{ char: 'W', user: 'w', level: winLevel, xpCap: Exp.getDuelExpCap(winLevel), hpMax: 10, hpCur: 5, win: 1 },	// Winner, still standing
				{ char: 'L', user: 'l', level: loseLevel, xpCap: Exp.getDuelExpCap(loseLevel), hpMax: 10, hpCur: 0, win: 0 },	// Loser, down
			];
			const [winner, loser] = Duel.calculateDuel(chars);
			const [liveWin, liveLose] = LiveExp.getDuelExp(loseLevel);
			// The winner's exp is also limited by their own cap
			assert.equal(winner.xp, Math.min(liveWin, Exp.getDuelExpCap(winLevel)), `winner L${winLevel} beats L${loseLevel}`);
			const [live, ported] = KNOWN[loseLevel] ?? [liveLose, liveLose];
			assert.equal(liveLose, live, `known live value, L${loseLevel}`);
			assert.equal(loser.xp, ported, `loser L${loseLevel}`);
		}
});

// A 2v1 where victor A went down. Shares (Duel.SHARE): VICTOR 75%, PARTIAL 50%, DEFEAT 25%.
// - A (victor, but down) gets the partial share of the losers' pool, split by A's half of the victors' caps: 500 × 0.5 × 0.5
// - B (victor, standing) gets the victor share: 500 × 0.75 × 0.5
// - C (defeated) took out A, whose cap (500) is at least the losers' total (500), so C is paid
//   the partial share from A's cap instead: 500 × 0.5 × 1
test('a defeated side that takes out a victor is paid from that victor\'s cap', () => {
	const chars = [
		{ char: 'A', user: 'a', level: 5, xpCap: 500, hpMax: 10, hpCur: 0, win: 1 },	// victor who went down
		{ char: 'B', user: 'b', level: 5, xpCap: 500, hpMax: 10, hpCur: 4, win: 1 },	// victor still standing
		{ char: 'C', user: 'c', level: 5, xpCap: 500, hpMax: 10, hpCur: 0, win: 0 },	// defeated
	];
	const [a, b, c] = Duel.calculateDuelExp(chars);
	assert.equal(a.xpData.partial, 1);
	assert.equal(a.xpAmt, Math.round(500 * 0.5 * 0.5));
	assert.equal(b.xpAmt, Math.round(500 * 0.75 * 0.5));
	assert.equal(c.xpData.partial, 1);			// 500 taken out >= 500 lost
	assert.equal(c.xpAmt, Math.round(500 * 0.5 * 1));
});

// Edge case: characters with no cap (level 0) must give 0, not NaN from dividing by zero
test('duel rules handle a side with no caps without NaN', () => {
	const chars = [
		{ char: 'A', user: 'a', level: 0, xpCap: 0, hpMax: 0, hpCur: 0, win: 1 },
		{ char: 'B', user: 'b', level: 0, xpCap: 0, hpMax: 0, hpCur: 0, win: 0 },
	];
	for (const r of Duel.calculateDuel(chars)) {
		assert.equal(r.xp, 0);
		assert.equal(r.gp, 0);
		assert.equal(r.mult, 0);
	}
});

// A victor with unknown HP (no max HP) counts as standing for both sides: full victor share,
// and the defeated side is not paid the partial share from that victor's cap
test('a victor with no max HP counts as standing', () => {
	const chars = [
		{ char: 'A', user: 'a', level: 5, xpCap: 500, hpMax: 0, hpCur: 0, win: 1 },
		{ char: 'B', user: 'b', level: 5, xpCap: 500, hpMax: 10, hpCur: 0, win: 0 },
	];
	const [a, b] = Duel.calculateDuelExp(chars);
	assert.equal(a.xpData.partial, 0);
	assert.equal(a.xpAmt, Math.round(500 * 0.75));
	assert.equal(b.xpData.partial, 0);
	assert.equal(b.xpAmt, Math.round(500 * 0.25));
	const [ag] = Duel.calculateDuelGold(chars, Duel.calculateDuelExp(chars));
	assert.equal(ag.gpData.gpMult, Duel.SHARE.VICTOR);
});

// applyDailyCap(award multiplier, already used today, daily cap) → how much is allowed,
// and the RPP paid for the rest (1000 × the excess, rounded to 0.1 first)
test('daily cap: below, at and past the cap, with overflow paid as RPP', () => {
	// Fits: nothing trimmed
	assert.deepEqual(Exp.applyDailyCap(0.5, 0, 1), { allowed: 0.5, excess: 0, rpp: 0, capped: false });
	// Exactly fills the day: still nothing trimmed
	assert.deepEqual(Exp.applyDailyCap(0.5, 0.5, 1), { allowed: 0.5, excess: 0, rpp: 0, capped: false });

	// Crosses the cap partway: 0.5 allowed, 0.25 excess
	const crossing = Exp.applyDailyCap(0.75, 0.5, 1);
	assert.equal(crossing.allowed, 0.5);
	assert.equal(crossing.rpp, 300);			// excess 0.25 rounds to 0.3
	assert.equal(crossing.capped, true);

	// Day already full: all of it becomes RPP
	const atCap = Exp.applyDailyCap(0.6, 1, 1);
	assert.equal(atCap.allowed, 0);
	assert.equal(atCap.rpp, 600);

	// Already over the cap: still 0 allowed, never negative
	const pastCap = Exp.applyDailyCap(1, 3.4, 3);	// already over (e.g. a cap lowered since)
	assert.equal(pastCap.allowed, 0);
	assert.equal(pastCap.rpp, 1000);

	// 0.3 + 0.7 is 0.9999… in floating point; that must not count as going over
	assert.equal(Exp.applyDailyCap(0.3, 0.7, 1).capped, false);
});

// scaleAmount(amount, full multiplier, allowed multiplier): exp, gold and Loot Points shrink
// in proportion when the cap trims an award
test('amounts scale with the allowed multiplier', () => {
	assert.equal(Exp.scaleAmount(300, 0.6, 0.6), 300);	// All allowed
	assert.equal(Exp.scaleAmount(300, 0.6, 0.4), 200);	// Two thirds allowed
	assert.equal(Exp.scaleAmount(9, 0.6, 0.2), 3);		// One third allowed
	assert.equal(Exp.scaleAmount(300, 0, 0), 0);		// No multiplier: nothing, not NaN
});

// Duel 1.0 and Scene 3.0 are settled; Table's cap and amounts are still open, so they must stay unset
test('daily caps are set for duel and scene; table is still open', () => {
	assert.equal(CAP.DUEL.DAILY, 1);
	assert.equal(CAP.SCENE.DAILY, 3);
	assert.equal(CAP.TABLE.DAILY, null);
	assert.deepEqual([CAP.TABLE.EXP, CAP.TABLE.GOLD, CAP.TABLE.LOOT], [null, null, null]);
	assert.throws(() => Table.getTableRewards(5), /not set yet/);
	// capsFor turns an award type into its caps
	assert.equal(capsFor('duel'), CAP.DUEL);
	assert.equal(capsFor('quest'), undefined);
});

// Every per-level table covers levels 0 to 20, and nothing can change a cap while the bot runs
test('cap tables cover every level and are frozen', () => {
	for (const table of [CAP.DUEL.EXP, CAP.DUEL.GOLD, CAP.SCENE.EXP])
		assert.equal(table.length, 21);
	assert.ok(Object.isFrozen(CAP) && Object.isFrozen(CAP.DUEL) && Object.isFrozen(CAP.DUEL.GOLD));
	assert.throws(() => { 'use strict'; CAP.DUEL.DAILY = 2; }, TypeError);
	assert.equal(Duel.getDuelGoldCap(5), 16, 'gold getter reads CAP.DUEL.GOLD');
	assert.equal(Duel.getDuelGoldCap(21), 0, 'out of range gives 0');
});
