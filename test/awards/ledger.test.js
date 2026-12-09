/// Tests for utilities/awards/ledger.js: applying an approved award against the daily caps,
/// paying RPP, and undoing it. Nothing here touches Mongo or UnbelievaBoat; both are faked in memory.
///
/// Run with `npm test`. Each `test(...)` block is one scenario; `assert` lines are the expected results.
/// Times are Unix seconds. NOON is 8 Dec 2025 12:00 UTC, TODAY is that day's midnight, TOMORROW the next.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createLedger, dayOf, awardsFromSession, DAYS_KEPT } = require('../../utilities/awards/ledger.js');

/// Builds a ledger wired to fakes instead of the real database and RPP bank.
/// - records: what dailyExp would hold, one entry per character + user + type
/// - payments: every RPP payment (positive) or refund (negative) the bot made, in order
/// @failPay - (user, amount) => true to make that payment throw, simulating UnbelievaBoat being down
function memoryLedger({ failPay = () => false } = {}) {
	const records = new Map();
	const payments = [];
	const recordKey = ({ char, user, type }) => `${user}|${char}|${type}`;
	// Copy on every read and write, as a real database would, so tests can't accidentally share objects
	const copy = (value) => JSON.parse(JSON.stringify(value));
	const ledger = createLedger({
		daily: {
			async get(key) { return copy(records.get(recordKey(key)) ?? []); },
			async set(key, days) { records.set(recordKey(key), copy(days)); },
		},
		payer: {
			async pay(user, amount) {
				if (failPay(user, amount)) throw new Error('UnbelievaBoat down');
				payments.push({ user, amount });
			},
		},
	});
	/// All kept days for a character (what dailyExp.days would hold)
	const days = (char, user, type) => records.get(`${user}|${char}|${type}`) ?? [];
	/// One day's entry for a character: { day, mult, sessions }; defaults to TODAY
	const daily = (char, user, type, day = TODAY) => days(char, user, type).find(d => d.day === day);
	return { ledger, payments, days, daily };
}

const DAY = 86400;
const NOON = 1765195200;		// 8 Dec 2025 12:00 UTC
const TODAY = dayOf(NOON);		// 8 Dec 2025 00:00 UTC
const TOMORROW = TODAY + DAY;
// Multipliers like 0.6 + 0.4 aren't exact in floating point, so compare those with a tolerance
const near = (a, b) => Math.abs(a - b) < 1e-9;

/// A minimal approved duel award for one character: an exp row and a gold row, both at the same multiplier.
/// Defaults: Alpha (user u1), multiplier 0.6 (300 exp, 9 gold), logged at NOON.
/// `id` stands in for the DM approval message id, which is the session's id.
function duelSession(id, { mult = 0.6, xp = 300, gp = 9, char = 'Alpha', user = 'u1', loggedAt = NOON } = {}) {
	return {
		id, type: 'duel', loggedAt, applied: null,
		rewards: [
			{ user, char, kind: 'xp', calculated: xp, override: null, final: xp, calc: { mult } },
			{ user, char, kind: 'gp', calculated: gp, override: null, final: gp, calc: { mult } },
		],
	};
}

// Days are cut at midnight UTC: one second before midnight is still today
test('days are UTC days in Unix seconds', () => {
	assert.equal(TODAY, 1765152000);
	assert.equal(dayOf(TOMORROW - 1), TODAY);
	assert.equal(dayOf(TOMORROW), TOMORROW);
});

// The simple case: a 0.6 duel with the whole 1.0 daily allowance free
test('an award inside the cap is recorded in full, counted toward its day and kept on the session', async () => {
	const { ledger, daily, payments } = memoryLedger();
	const session = duelSession('s1');
	const applied = await ledger.apply(session, { at: NOON, by: 'dm' });

	// The result is also stored on the session (it goes into session.json), and undo reads it later
	assert.equal(session.applied, applied);
	// Nothing was trimmed: allowed = the full 0.6, all 300 exp and 9 gold recorded, no RPP
	assert.deepEqual(applied, { at: NOON, by: 'dm', day: TODAY, stale: false, chars: [{
		user: 'u1', char: 'Alpha', mult: 0.6, allowed: 0.6,
		requested: { xp: 300, gp: 9, lp: 0 }, recorded: { xp: 300, gp: 9, lp: 0 },
		rpp: 0, rppReward: 0, rppOverflow: 0, capped: false,
	}] });
	// dailyExp now shows 0.6 used today, and lists this award so it can't be counted twice
	assert.deepEqual(daily('Alpha', 'u1', 'duel'),
		{ day: TODAY, mult: 0.6, sessions: [{ id: 's1', mult: 0.6, rpp: 0, paid: false }] });
	assert.equal(payments.length, 0, 'exp and gold are never paid by the bot');
});

// Approving the same award twice (e.g. a double-click) must be refused, not counted again
test('an applied session is refused until it is undone', async () => {
	const { ledger } = memoryLedger();
	const session = duelSession('s1');
	await ledger.apply(session, { at: NOON });
	await assert.rejects(ledger.apply(session, { at: NOON + 60 }), { code: 'ALREADY_APPLIED' });
});

// If the bot crashes after writing dailyExp but before saving session.json, the DM clicks Approve again
// on a session that looks unapplied. The day's session list catches it.
test('a retry after a crash (session.json never saved) does not count twice', async () => {
	const { ledger, daily } = memoryLedger();
	const first = await ledger.apply(duelSession('s1'), { at: NOON });
	const retry = await ledger.apply(duelSession('s1'), { at: NOON + 60 });	// A fresh copy: no `applied` on it
	assert.deepEqual(retry.chars, first.chars, 'the retry reports the same result');
	assert.equal(daily('Alpha', 'u1', 'duel').mult, 0.6, 'still only 0.6 used');
	assert.equal(daily('Alpha', 'u1', 'duel').sessions.length, 1);
});

// Two 0.6 duels in one day: the second only has 0.4 of the 1.0 allowance left
test('exp past the cap is trimmed and the excess paid as RPP', async () => {
	const { ledger, payments, daily } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 0.6, xp: 300, gp: 9 }), { at: NOON });
	const { chars: [result] } = await ledger.apply(duelSession('s2', { mult: 0.6, xp: 300, gp: 9 }), { at: NOON + 3600 });

	// Exp and gold scale by 0.4 / 0.6, and the trimmed 0.2 is paid as 0.2 × 1000 = 200 RPP
	assert.deepEqual(result.recorded, { xp: 200, gp: 6, lp: 0 });
	assert.ok(near(result.allowed, 0.4));
	assert.equal(result.rppOverflow, 200);
	assert.equal(result.capped, true);
	const entry = daily('Alpha', 'u1', 'duel');
	assert.ok(near(entry.mult, 1), 'the day is now full');
	assert.equal(entry.sessions[1].paid, true, 'the RPP was marked paid');
	assert.deepEqual(payments, [{ user: 'u1', amount: 200 }]);
});

// The day is already full (1.0 used), so a 0.6 duel gets no exp or gold: all of it becomes RPP
test('an award once the cap is reached is paid entirely as RPP', async () => {
	const { ledger, payments } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 1, xp: 500 }), { at: NOON });
	const { chars: [result] } = await ledger.apply(duelSession('s2', { mult: 0.6, xp: 300, gp: 9 }), { at: NOON + 60 });
	assert.deepEqual(result.requested, { xp: 300, gp: 9, lp: 0 }, 'what was asked for is kept');
	assert.deepEqual(result.recorded, { xp: 0, gp: 0, lp: 0 });
	// rpp is the total paid: rppReward (from the award itself, none here) + rppOverflow (0.6 × 1000)
	assert.deepEqual([result.rpp, result.rppReward, result.rppOverflow], [600, 0, 600]);
	assert.deepEqual(payments.map(p => p.amount), [600]);
});

// The allowance used is the day the award was logged; the approval time doesn't matter
test('an award counts against the day it was logged, not the day it is approved', async () => {
	const { ledger, days } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 1, xp: 500 }), { at: NOON });	// Fills today

	// Logged a minute before midnight, approved ten minutes after it: still today's allowance, which is used up
	const late = await ledger.apply(duelSession('s2', { loggedAt: TOMORROW - 60 }), { at: TOMORROW + 600 });
	assert.equal(late.day, TODAY);
	assert.equal(late.chars[0].allowed, 0);

	// Logged after midnight: tomorrow's allowance, which is untouched
	const next = await ledger.apply(duelSession('s3', { loggedAt: TOMORROW + 60 }), { at: TOMORROW + 600 });
	assert.equal(next.day, TOMORROW);
	assert.equal(next.chars[0].capped, false);
	// Both days are kept side by side: [day, multiplier used]
	assert.deepEqual(days('Alpha', 'u1', 'duel').map(d => [d.day, d.mult]), [[TODAY, 1], [TOMORROW, 0.6]]);
});

// Approvals can arrive out of order: tomorrow's duel is approved first, then today's
test('an award approved after a later one still uses its own day', async () => {
	const { ledger, days } = memoryLedger();
	await ledger.apply(duelSession('s2', { mult: 1, xp: 500, loggedAt: TOMORROW + 60 }), { at: TOMORROW + 60 });
	const { chars: [older] } = await ledger.apply(duelSession('s1'), { at: TOMORROW + 120 });	// Logged TODAY
	assert.equal(older.capped, false, 'today still had its full allowance');
	assert.deepEqual(days('Alpha', 'u1', 'duel').map(d => d.day), [TODAY, TOMORROW]);
});

// Only the last DAYS_KEPT (7) logged days are kept in dailyExp
test(`days older than ${DAYS_KEPT} are dropped, and an award logged before then is marked stale`, async () => {
	const { ledger, days } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 1, xp: 500 }), { at: NOON });		// Fills today
	const later = NOON + DAYS_KEPT * DAY;											// A week on
	await ledger.apply(duelSession('s2', { loggedAt: later }), { at: later });
	assert.deepEqual(days('Alpha', 'u1', 'duel').map(d => d.day), [dayOf(later)], 'writing a week later dropped today');

	// Approving another award logged today: its day is gone, so it's checked against an empty day and flagged
	const stale = await ledger.apply(duelSession('s3'), { at: later });
	assert.equal(stale.stale, true);
	assert.equal(stale.chars[0].capped, false, 'checked against an empty day');

	// Six days back is still inside the window, so not stale
	const fresh = await ledger.apply(duelSession('s4', { loggedAt: later - (DAYS_KEPT - 1) * DAY }), { at: later });
	assert.equal(fresh.stale, false);
});

// Filling Alpha's duel allowance doesn't affect another character, or Alpha's scene allowance
test('caps are kept per type and per character', async () => {
	const { ledger } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 1, xp: 500 }), { at: NOON });
	const other = await ledger.apply(duelSession('s2', { mult: 0.6, xp: 300, char: 'Bravo' }), { at: NOON });
	assert.equal(other.chars[0].capped, false, 'Bravo has their own allowance');
	const scene = { id: 's3', type: 'scene', loggedAt: NOON, rewards: [{ user: 'u1', char: 'Alpha', kind: 'xp', final: 1000, calc: { mult: 2 } }] };
	const sceneResult = await ledger.apply(scene, { at: NOON });
	assert.equal(sceneResult.chars[0].capped, false, 'scene has its own 3.0 allowance');
});

// Undo: the allowance comes back, the RPP is taken back, and the award can be approved again
test('undo restores the allowance and refunds RPP, and the award can then be approved again', async () => {
	const { ledger, payments, daily } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 0.6, xp: 300 }), { at: NOON });
	const session = duelSession('s2', { mult: 0.6, xp: 300 });
	await ledger.apply(session, { at: NOON + 60 });	// Gets 0.4 and 200 RPP overflow

	const undo = await ledger.reverse(session, { at: NOON + 120, by: 'dm' });
	assert.ok(near(undo.chars[0].restored, 0.4), 'the 0.4 it used is given back');
	assert.equal(undo.chars[0].refunded, 200);
	assert.equal(session.applied, null, 'the session no longer counts as applied');
	assert.deepEqual(payments.map(p => p.amount), [200, -200], 'paid, then taken back');
	assert.ok(near(daily('Alpha', 'u1', 'duel').mult, 0.6), 'only s1 is left on the day');
	assert.deepEqual(daily('Alpha', 'u1', 'duel').sessions.map(s => s.id), ['s1']);

	assert.deepEqual((await ledger.reverse(session, { at: NOON + 180 })).chars, [], 'a second undo does nothing');
	assert.equal(payments.length, 2, 'and refunds nothing');

	// Approving again works and gives the same result as the first time
	const { chars: [again] } = await ledger.apply(session, { at: NOON + 240 });
	assert.equal(again.rppOverflow, 200);
});

// Undoing tomorrow an award logged today gives the allowance back to today, not tomorrow
test('undo on a later day restores the logged day\'s allowance', async () => {
	const { ledger, daily } = memoryLedger();
	await ledger.apply(duelSession('s0', { mult: 0.6, xp: 300 }), { at: NOON });
	const session = duelSession('s1', { mult: 0.6, xp: 300 });
	await ledger.apply(session, { at: NOON });
	await ledger.apply(duelSession('s2', { mult: 0.5, xp: 250, loggedAt: TOMORROW + 60 }), { at: TOMORROW + 60 });
	const undo = await ledger.reverse(session, { at: TOMORROW + 120 });
	assert.ok(near(undo.chars[0].restored, 0.4));
	assert.ok(near(daily('Alpha', 'u1', 'duel').mult, 0.6), 'today is back to just s0');
	assert.equal(daily('Alpha', 'u1', 'duel', TOMORROW).mult, 0.5, 'tomorrow is untouched');
});

// Once the logged day has been dropped (over 7 days), undo can't restore an allowance, but still refunds RPP
test('undo after the logged day is dropped only refunds RPP', async () => {
	const { ledger, payments } = memoryLedger();
	await ledger.apply(duelSession('s0', { mult: 0.6, xp: 300 }), { at: NOON });
	const session = duelSession('s1', { mult: 0.6, xp: 300 });
	await ledger.apply(session, { at: NOON });					// Pays 200 RPP overflow
	const later = NOON + DAYS_KEPT * DAY;
	await ledger.apply(duelSession('s2', { loggedAt: later }), { at: later });	// This write drops today
	const undo = await ledger.reverse(session, { at: later + 60 });
	assert.deepEqual(undo.chars, [{ user: 'u1', char: 'Alpha', restored: 0, refunded: 200 }]);
	assert.deepEqual(payments.map(p => p.amount), [200, -200]);
});

// A scene's NPC reward is plain RPP: paid straight away, and it uses none of the cap
test('NPC RPP rewards are paid without using the daily cap', async () => {
	const { ledger, payments, daily } = memoryLedger();
	const session = { id: 's1', type: 'scene', loggedAt: NOON, rewards: [{ user: 'u2', char: 'Oscar', kind: 'rpp', calculated: 1500, final: 1500 }] };
	const { chars: [result] } = await ledger.apply(session, { at: NOON });
	assert.deepEqual([result.rpp, result.allowed, result.capped], [1500, 0, false]);
	// It's still listed on the day (with mult 0), which is what stops a retry paying it twice
	assert.deepEqual(daily('Oscar', 'u2', 'scene'),
		{ day: TODAY, mult: 0, sessions: [{ id: 's1', mult: 0, rpp: 1500, paid: true }] });
	assert.deepEqual(payments, [{ user: 'u2', amount: 1500 }]);
});

// When a DM changes an amount, the ledger uses it instead of the calculated one
test('a DM override is used over the calculated amount', async () => {
	const { ledger } = memoryLedger();
	const session = duelSession('s1');
	session.rewards[0].final = undefined;	// Not finalised yet...
	session.rewards[0].override = 250;		// ...but the DM set exp to 250 (calculated was 300)
	const { chars: [result] } = await ledger.apply(session, { at: NOON });
	assert.equal(result.recorded.xp, 250);
});

// UnbelievaBoat fails mid-approve: the cap is already counted but the RPP isn't paid.
// Approving again must pay it once, without counting the cap again.
test('RPP that failed to pay is paid once when Approve is retried', async () => {
	let down = true;
	const { ledger, daily, payments } = memoryLedger({ failPay: () => down });
	await ledger.apply(duelSession('s0', { mult: 1, xp: 500 }), { at: NOON });	// Fills today (no RPP, so no payment)
	const session = duelSession('s1');
	await assert.rejects(ledger.apply(session, { at: NOON + 60 }), /UnbelievaBoat down/);
	assert.equal(session.applied, null, 'the session isn\'t marked applied');
	assert.equal(daily('Alpha', 'u1', 'duel').sessions[1].paid, false, 'the day knows the RPP is still owed');

	down = false;	// UnbelievaBoat is back
	const { chars: [result] } = await ledger.apply(session, { at: NOON + 120 });
	assert.equal(result.rpp, 600);
	assert.deepEqual(payments.map(p => p.amount), [600], 'paid exactly once');
	assert.equal(daily('Alpha', 'u1', 'duel').sessions[1].paid, true);
	assert.equal(daily('Alpha', 'u1', 'duel').mult, 1, 'the retry did not count again');
});

// Undo refunds two players; the second refund fails. Retrying must not refund the first player again.
test('an undo that fails partway refunds each character once when retried', async () => {
	let down = false;
	// Only refunds (negative amounts) to u2 fail, and only while `down`
	const { ledger, payments } = memoryLedger({ failPay: (user, amount) => down && user === 'u2' && amount < 0 });
	const session = { id: 's1', type: 'scene', loggedAt: NOON, applied: null, rewards: [
		{ user: 'u1', char: 'Juliet', kind: 'rpp', final: 1000 },
		{ user: 'u2', char: 'Kilo', kind: 'rpp', final: 800 },
	] };
	await ledger.apply(session, { at: NOON });
	down = true;
	await assert.rejects(ledger.reverse(session, { at: NOON + 60 }), /UnbelievaBoat down/);
	assert.ok(session.applied, 'not undone yet');
	down = false;
	await ledger.reverse(session, { at: NOON + 120 });
	// Paid 1000 and 800, then refunded each exactly once (u1's refund isn't repeated)
	assert.deepEqual(payments.map(p => p.amount), [1000, 800, -1000, -800]);
	assert.equal(session.applied, null);
});

// Dry runs (dev testing, replays) show what would happen but change nothing
test('a dry run shows the result without writing dailyExp, paying or marking the session', async () => {
	const { ledger, daily, payments } = memoryLedger();
	await ledger.apply(duelSession('s1', { mult: 1, xp: 500 }), { at: NOON });
	const session = duelSession('s2', { mult: 0.6, xp: 300 });
	const { chars: [result] } = await ledger.apply(session, { at: NOON, dryRun: true });
	assert.equal(result.rpp, 600, 'the dry run still shows what would be paid');
	assert.equal(payments.length, 0);
	assert.equal(session.applied, null);
	assert.deepEqual(daily('Alpha', 'u1', 'duel').sessions.map(s => s.id), ['s1'], 's2 was not added');
});

// Each kind of bad input fails with its own error code instead of doing something wrong
test('bad input is refused', async () => {
	const { ledger } = memoryLedger();
	// No id: the approval message was never posted
	await assert.rejects(ledger.apply({ ...duelSession('s1'), id: undefined }, { at: NOON }), { code: 'NO_SESSION_ID' });
	// Milliseconds (or a fraction) instead of Unix seconds
	await assert.rejects(ledger.apply(duelSession('s1'), { at: NOON * 1000 + 0.5 }), { code: 'BAD_TIME' });
	// No logged time, so no day to count against
	await assert.rejects(ledger.apply({ ...duelSession('s1'), loggedAt: undefined }, { at: NOON }), { code: 'BAD_TIME' });
	// Table's daily cap isn't decided yet
	await assert.rejects(ledger.apply({ ...duelSession('s1'), type: 'table' }, { at: NOON }), { code: 'NO_DAILY_CAP' });
	// An exp row without its multiplier can't be capped
	const noMult = duelSession('s1');
	delete noMult.rewards[0].calc.mult;
	assert.throws(() => awardsFromSession(noMult), { code: 'NO_MULT' });
});
