/// payout.js tests (stage 1d): RPP is paid and taken back exactly once, including after a crash.
// Pin the time zone before anything uses Date, so close days are the same on every machine
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');

// The same config payout.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { createLedger } = require('../../utilities/awards/ledger.js');
const { createPayout, dryRunPayer, payerFor } = require('../../utilities/awards/payout.js');
const { memoryStore, makeAward, assign } = require('./helpers/ledgerHelpers.js');

// Noon on 11 December
const NOW = Date.parse('2026-12-11T18:00:00Z');

/// A ledger and payout on a fresh store. `sent` collects every payment as [user, amount].
function setup()
{
	const sent = [];
	const clock = { now: NOW };
	const ledger = createLedger({ store: memoryStore(), clock: () => clock.now });
	const payout = createPayout({ ledger, payer: { pay: async (user, amount) => { sent.push([user, amount]); } } });
	return { sent, clock, ledger, payout };
}

/// A scene award worth 4 mult to a level 10 character: 3 fit the daily cap, 1 overflows to 1000 RPP
const overflowing = () => makeAward('scene', 'a1', NOW, [{ user: 'u1', char: 'Aria', level: 10, mult: 4 }]);

test('pays overflow and Take RPP, and skips pending and zero amounts', async () => {
	const { sent, ledger, payout } = setup();
	const award = makeAward('scene', 'a1', NOW, [
		{ user: 'u1', char: 'Aria', level: 10, mult: 4 },				// overflows by 1 mult
		{ user: 'u2', char: 'Innkeeper', level: 0, npc: true, mult: 0.8 },	// takes RPP
		{ user: 'u3', char: 'Vex', level: 20, mult: 1 },				// no choice yet
		{ user: 'u4', char: 'Bram', level: 5, mult: 1 },				// fits the cap
	]);
	assign('scene', award.participants[1], 'rpp');
	await ledger.apply(award);
	await payout.pay(award);
	// Only the first two are owed anything
	assert.deepEqual(sent, [['u1', 1000], ['u2', 800]]);
	// The pending entry stays unpaid (null), so it can be paid later; the last one is settled at 0
	assert.deepEqual(award.participants.map(p => p.reward.rpp.paid), [1000, 800, null, 0]);
});

test('paying twice sends one payment', async () => {
	const { sent, ledger, payout } = setup();
	const award = overflowing();
	await ledger.apply(award);
	await payout.pay(award);
	await payout.pay(award);
	assert.deepEqual(sent, [['u1', 1000]]);
});

test('a crash between the payment and saving award.json does not pay again', async () => {
	const { sent, ledger, payout } = setup();
	const award = overflowing();
	// What award.json still holds if the bot dies before saving: nothing applied, nothing paid
	const saved = structuredClone(award);
	await ledger.apply(award);
	await payout.pay(award);
	// The retry starts again from the saved copy and ends up identical, with no second payment
	await ledger.apply(saved);
	await payout.pay(saved);
	assert.deepEqual(sent, [['u1', 1000]]);
	assert.deepEqual(saved, award);
});

test('undo takes the RPP back once, even after a crash, and the award can be paid again', async () => {
	const { sent, ledger, payout } = setup();
	const award = overflowing();
	await ledger.apply(award);
	await payout.pay(award);
	// Undo completely, then repeat the whole undo from the copy saved before it
	const saved = structuredClone(award);
	for (const copy of [award, saved])
	{
		await payout.reverse(copy);
		await ledger.revert(copy);
		assert.equal(copy.participants[0].reward.rpp.paid, null);
	}
	assert.deepEqual(sent, [['u1', 1000], ['u1', -1000]]);
	// Re-approving pays the same amount again
	await ledger.apply(award);
	await payout.pay(award);
	assert.deepEqual(sent.at(-1), ['u1', 1000]);
	assert.equal(sent.length, 3);
});

test('the ledger refuses to forget an entry whose RPP is still paid', async () => {
	const { ledger, payout } = setup();
	const award = overflowing();
	await ledger.apply(award);
	await payout.pay(award);
	// Reverting first would delete the marker that stops a double refund
	await assert.rejects(ledger.revert(award), { code: 'LEDGER_PAID' });
});

test('undo after the day was pruned takes back the amount in the award', async () => {
	const { sent, clock, ledger, payout } = setup();
	const award = overflowing();
	await ledger.apply(award);
	await payout.pay(award);
	// 8 days on, the contribution and its marker are gone; award.json is the only record left
	clock.now += 8 * 86_400_000;
	await ledger.prune();
	await payout.reverse(award);
	assert.deepEqual(sent, [['u1', 1000], ['u1', -1000]]);
});

test('paying before apply is refused', async () => {
	const { sent, payout } = setup();
	// There would be nowhere to mark the payment
	await assert.rejects(payout.pay(overflowing()), { code: 'LEDGER_MISSING' });
	assert.deepEqual(sent, []);
});

test('a failed payment is reported and stays unpaid, so it can be retried', async () => {
	const { sent, ledger, payout } = setup();
	const award = overflowing();
	await ledger.apply(award);
	// The first attempt goes through a payer that always fails
	const failing = createPayout({ ledger, payer: { pay: async () => { throw new Error('502'); } } });
	await assert.rejects(failing.pay(award), { code: 'PAYOUT_FAILED' });
	assert.equal(award.participants[0].reward.rpp.paid, null);
	// The retry pays once
	await payout.pay(award);
	assert.deepEqual(sent, [['u1', 1000]]);
});

test('the default payer only logs', async () => {
	// createPayout uses it unless told otherwise, so forgetting the payer can't move real RPP
	const lines = [];
	await dryRunPayer(line => lines.push(line)).pay('u1', -500);
	assert.deepEqual(lines, ['[payout dry run] u1: -500 RPP']);
});

/// An UnbelievaBoat client that records its calls. `connects` counts how often one was made.
function unbStub()
{
	const stub = { connects: 0, calls: [] };
	stub.connect = () =>
	{
		stub.connects++;
		return { editUserBalance: async (...args) => { stub.calls.push(args); } };
	};
	return stub;
}

test('production pays through UnbelievaBoat, with one client', async () => {
	const unb = unbStub();
	const payer = payerFor({ DEV: false, PRODUCTION: true }, unb.connect);
	// No client until there is something to pay
	assert.equal(unb.connects, 0);
	await payer.pay('u1', 500);
	await payer.pay('u1', -500);
	assert.equal(unb.connects, 1);
	// Cash is added or taken away in our server; the bank isn't touched
	assert.deepEqual(unb.calls, [[config.GUILDID, 'u1', { cash: 500 }], [config.GUILDID, 'u1', { cash: -500 }]]);
});

test('DEV, or an unclear config, never reaches UnbelievaBoat', async (t) => {
	t.mock.method(console, 'log', () => {});
	const unb = unbStub();
	for (const settings of [{ DEV: true, PRODUCTION: false }, { DEV: true, PRODUCTION: true }, { DEV: false, PRODUCTION: false }, {}])
		await payerFor(settings, unb.connect).pay('u1', 500);
	// Not even a client was made
	assert.equal(unb.connects, 0);
	// The real DEV config is one of those
	const dev = require('../../config/dev_config.json');
	await payerFor(dev, unb.connect).pay('u1', 500);
	assert.equal(unb.connects, 0);
});

test('an UnbelievaBoat error is reported as a failed payment and can be retried', async () => {
	const { ledger } = setup();
	const award = overflowing();
	await ledger.apply(award);
	// Fails the first time only
	let tries = 0;
	const connect = () => ({ editUserBalance: async () => { if (!tries++) throw new Error('503'); } });
	const payout = createPayout({ ledger, payer: payerFor({ DEV: false, PRODUCTION: true }, connect) });
	await assert.rejects(payout.pay(award), { code: 'PAYOUT_FAILED' });
	assert.equal(award.participants[0].reward.rpp.paid, null);
	await payout.pay(award);
	assert.equal(award.participants[0].reward.rpp.paid, 1000);
	assert.equal(tries, 2);
});
