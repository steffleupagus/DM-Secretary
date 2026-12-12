/// ledger.js tests (stage 1d): charging, undoing, pending entries, reassignment, pruning and cutover seeding.
// Pin the time zone before anything uses Date, so close days are the same on every machine
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');

const { LEDGER } = require('../../utilities/awards/constants.js');
const { createLedger, isPending, usedOn } = require('../../utilities/awards/ledger.js');
const time = require('../../utilities/awards/time.js');
const { memoryStore, makeAward, assign } = require('./helpers/ledgerHelpers.js');

// "Now" is noon on 11 December; the other times are noon on earlier days
const NOW = Date.parse('2026-12-11T18:00:00Z');
const TODAY = '2026-12-11', YESTERDAY = '2026-12-10';
const daysAgo = (n) => NOW - n * 86_400_000;

/// A ledger on a fresh in-memory store, with a clock the test can move
function setup(options)
{
	const store = memoryStore(options);
	const clock = { now: NOW };
	return { store, clock, ledger: createLedger({ store, clock: () => clock.now }) };
}

const ARIA = { user: 'u1', char: 'Aria', level: 10 };
const VEX  = { user: 'u1', char: 'Vex', level: 20 };
const NPC  = { user: 'u1', char: 'Innkeeper', level: 0, npc: true };

// ── Charging and undo ───────────────────────────────────────────────────

test('apply charges the cap and splits what goes past it into RPP', async () => {
	const { store, ledger } = setup();
	// 2.5 of the 3.0 scene budget first, then 1.0 more: only 0.5 fits (the plan's §8.2 example)
	await ledger.apply(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 2.5 }]));
	const second = makeAward('scene', 'a2', NOW, [{ ...ARIA, mult: 1 }]);
	const { issues } = await ledger.apply(second);
	const [p] = second.participants;
	assert.deepEqual(p.cap, { dayBefore: 2.5, dayCap: 3, appliedMult: 0.5, overflowMult: 0.5, ratio: 0.5 });
	assert.equal(p.reward.xp.applied, 600, 'half of 1200');
	assert.equal(p.reward.rpp.overflow, 500);
	// The day is now full, and nothing needs flagging
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 3);
	assert.deepEqual(issues, []);
});

test('each type has its own cap', async () => {
	const { store, ledger } = setup();
	// A full scene day leaves the duel budget untouched
	await ledger.apply(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 3 }]));
	const duel = makeAward('duel', 'a2', NOW, [{ ...ARIA, mult: 0.75 }]);
	await ledger.apply(duel);
	assert.equal(duel.participants[0].cap.appliedMult, 0.75);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 3);
});

test('apply twice charges once and gives the same result', async () => {
	const { store, ledger } = setup();
	// Another award first, so this one is split; then apply a copy that never got its results saved (a crash)
	await ledger.apply(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 2.5 }]));
	const award = makeAward('scene', 'a2', NOW, [{ ...ARIA, mult: 1 }]);
	const unsaved = structuredClone(award);
	await ledger.apply(award);
	await ledger.apply(unsaved);
	assert.deepEqual(unsaved, award, 'the resumed copy gets the original split, not a new one');
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 3);
});

test('apply → revert → apply gives the same usage, and revert is safe to repeat', async () => {
	const { store, ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1.3 }]);
	await ledger.apply(award);
	// Undo twice: usage returns to 0 and the award's results are cleared
	await ledger.revert(award);
	await ledger.revert(award);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 0);
	assert.equal(award.participants[0].cap, null);
	assert.equal(award.participants[0].reward.xp.applied, null);
	// Approving again charges the same amount as the first time
	await ledger.apply(award);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 1.3);
});

test('an award closed yesterday and approved today is charged to yesterday', async () => {
	const { store, ledger } = setup();
	await ledger.apply(makeAward('scene', 'a1', daysAgo(1), [{ ...ARIA, mult: 2 }]));
	assert.equal(store.used('u1', 'Aria', YESTERDAY, 'scene'), 2);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 0);
});

test('two awards approved at the same moment both count', async () => {
	const { store, ledger } = setup();
	// Both read the record before either saves; the slower one must notice and retry, or one charge is lost
	const a = makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 2 }]);
	const b = makeAward('scene', 'a2', NOW, [{ ...ARIA, mult: 2 }]);
	await Promise.all([ledger.apply(a), ledger.apply(b)]);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 3, '2 + 1 applied');
	assert.equal(a.participants[0].cap.overflowMult + b.participants[0].cap.overflowMult, 1);
});

test('a record that can never be saved gives LEDGER_BUSY', async () => {
	// Every write is refused, as if another award always got in first: give up rather than loop forever
	const store = { ...memoryStore(), put: async () => false };
	const ledger = createLedger({ store, clock: () => NOW });
	await assert.rejects(ledger.apply(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1 }])), { code: 'LEDGER_BUSY' });
});

test('preview shows the split without saving or changing the award', async () => {
	const { store, ledger } = setup();
	// Not posted yet, so no id. The NPC's RP goes to Aria, who is also in the award: both count against her cap.
	const award = makeAward('scene', null, NOW, [{ ...ARIA, mult: 2.5 }, { ...NPC, mult: 1 }]);
	assign('scene', award.participants[1], 'Aria', { toLevel: 10 });
	const before = structuredClone(award);
	const { award: shown } = await ledger.preview(award);
	// The second entry sees the first one's charge
	assert.equal(shown.participants[1].cap.dayBefore, 2.5);
	assert.equal(shown.participants[1].cap.appliedMult, 0.5);
	// Nothing was written anywhere
	assert.deepEqual(award, before);
	assert.deepEqual(await store.all(), []);
});

// ── Pending entries and choices ─────────────────────────────────────────

test('pending NPC and Level 20 entries are recorded but never counted', async () => {
	const { store, ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...NPC, mult: 1 }, { ...VEX, mult: 1 }]);
	await ledger.apply(award);
	// The NPC is on the player's char: null record, the Level 20 entry on its own
	assert.ok(isPending(store.day('u1', null, TODAY).awards[0]));
	assert.ok(isPending(store.day('u1', 'Vex', TODAY).awards[0]));
	// The -1 marker doesn't reach the totals or the award's amounts
	assert.equal(store.used('u1', null, TODAY, 'scene'), 0);
	assert.equal(store.used('u1', 'Vex', TODAY, 'scene'), 0);
	for (const p of award.participants)
	{
		assert.equal(p.cap, null);
		assert.equal(p.reward.xp.applied, null);
		assert.equal(p.reward.rpp.overflow, 0);
	}
	// A normal charge next to a pending one is split as if the pending one weren't there
	const kept = makeAward('scene', 'a2', NOW, [{ ...VEX, mult: 3 }]);
	assign('scene', kept.participants[0], 'keep');
	await ledger.apply(kept);
	assert.equal(kept.participants[0].cap.dayBefore, 0);
	assert.equal(store.used('u1', 'Vex', TODAY, 'scene'), 3);
	// Undo removes pending contributions too
	await ledger.revert(award);
	assert.deepEqual(await ledger.pendingOn(TODAY), []);
});

test('NPC and Level 20 entries that earned nothing don\'t wait for a choice', async () => {
	const { ledger } = setup();
	// Too little RP for any mult: there is nothing to keep, assign or convert
	const award = makeAward('scene', 'a1', NOW, [{ ...NPC, mult: 0 }, { ...VEX, mult: 0 }]);
	await ledger.apply(award);
	assert.deepEqual(await ledger.pendingOn(TODAY), []);
	assert.deepEqual(award.participants.map(p => p.reward.xp.applied), [0, 0]);
});

test('usedOn skips pending contributions and other types', () => {
	// One day with a seed, two scene charges, a pending scene entry and a duel
	const day = { seed: { scene: 0.5 }, awards: [
		{ ledger: 'scene', appliedMult: 0.1 }, { ledger: 'scene', appliedMult: 0.2 },
		{ ledger: 'scene', appliedMult: LEDGER.PENDING }, { ledger: 'duel', appliedMult: 1 },
	] };
	assert.equal(usedOn(day, 'scene'), 0.8);
	// A day that doesn't exist is unused
	assert.equal(usedOn(undefined, 'scene'), 0);
});

test('a Level 20 duelist is charged normally, not pending (§16.3)', async () => {
	const { store, ledger } = setup();
	await ledger.apply(makeAward('duel', 'a1', NOW, [{ ...VEX, mult: 0.75 }]));
	assert.equal(store.used('u1', 'Vex', TODAY, 'duel'), 0.75);
});

test('a Level 20 Keep is charged to itself, then moves on each re-pick', async () => {
	const { store, ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...VEX, mult: 1 }]);
	const [p] = award.participants;
	await ledger.apply(award);
	// Each choice is revert → change → apply. [choice, level, who ends up charged]; Nyx is a Level 20 target
	for (const [to, toLevel, charged] of [['keep', 20, 'Vex'], ['Aria', 10, 'Aria'], ['Nyx', 20, 'Nyx']])
	{
		await ledger.revert(award, ['u1:Vex']);
		assign('scene', p, to, { toLevel });
		await ledger.apply(award, ['u1:Vex']);
		// Exactly one character carries the charge; the earlier ones are back to 0
		for (const char of ['Vex', 'Aria', 'Nyx'])
			assert.equal(store.used('u1', char, TODAY, 'scene'), char === charged ? 1 : 0, `${to}: ${char}`);
	}
	// Take RPP uses no cap at all, and leaves no exp
	await ledger.revert(award, ['u1:Vex']);
	assign('scene', p, 'rpp');
	await ledger.apply(award, ['u1:Vex']);
	assert.equal(store.used('u1', 'Nyx', TODAY, 'scene'), 0);
	assert.equal(p.reward.xp.applied, 0);
});

test('changing a choice without reverting first is refused', async () => {
	const { ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...VEX, mult: 1 }]);
	await ledger.apply(award);
	// Still recorded as pending on Vex: applying "Aria" on top would leave both in place
	assign('scene', award.participants[0], 'Aria', { toLevel: 10 });
	await assert.rejects(ledger.apply(award), { code: 'LEDGER_MISMATCH' });
});

test('an NPC merged into a character already in the award charges only the difference', async () => {
	const { store, ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1 }, { ...NPC, mult: 0.9 }]);
	await ledger.apply(award);
	// Merging moves 0.4, not the NPC's own 0.9 (rules/reassign.js works that out)
	await ledger.revert(award, ['u1:Innkeeper']);
	assign('scene', award.participants[1], 'Aria', { toLevel: 10, mult: 0.4 });
	await ledger.apply(award, ['u1:Innkeeper']);
	// Aria has two contributions from one award: they are told apart by entry, not just by award
	assert.equal(store.day('u1', 'Aria', TODAY).awards.length, 2);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 1.4);
	assert.equal(award.participants[1].reward.xp.applied, 480, '0.4 × 1200');
});

// ── The 7-day window ────────────────────────────────────────────────────

test('prune deletes days past the window and records left empty', async () => {
	const { store, clock, ledger } = setup();
	// Aria earned today and 6 days ago (the oldest day kept); Bram only 6 days ago
	await ledger.apply(makeAward('scene', 'a1', daysAgo(6), [{ ...ARIA, mult: 1 }, { user: 'u2', char: 'Bram', level: 5, mult: 1 }]));
	await ledger.apply(makeAward('scene', 'a2', NOW, [{ ...ARIA, mult: 1 }]));
	await ledger.prune();
	assert.equal((await store.all()).length, 2, 'both days are still inside the window');
	// One day later the older day leaves: Aria keeps today's, Bram's record is gone
	clock.now += 86_400_000;
	assert.deepEqual(await ledger.prune(), { overdue: [] });
	const left = await store.all();
	assert.deepEqual(left.map(r => [r.char, Object.keys(r.days)]), [['Aria', [TODAY]]]);
});

test('pending entries are found by day, survive pruning, and are reported overdue', async () => {
	const { store, clock, ledger } = setup();
	const award = makeAward('scene', 'a1', NOW, [{ ...VEX, mult: 1 }]);
	await ledger.apply(award);
	const entry = { user: 'u1', char: 'Vex', dayKey: TODAY, awardId: 'a1', pid: 'u1:Vex' };
	assert.deepEqual(await ledger.pendingOn(TODAY), [entry]);
	assert.deepEqual(await ledger.pendingOn(YESTERDAY), []);
	// 10 days later (the bot was down past the deadline): the day is kept and the entry reported
	clock.now += 10 * 86_400_000;
	assert.deepEqual(await ledger.prune(), { overdue: [entry] });
	// Earning something new tidies the record on the way, but must not drop the undecided entry either
	const later = makeAward('scene', 'a2', clock.now, [{ ...VEX, mult: 1 }]);
	assign('scene', later.participants[0], 'keep');
	await ledger.apply(later);
	assert.ok(isPending(store.day('u1', 'Vex', TODAY).awards[0]));
	// Once it becomes RPP, the next prune lets the day go
	await ledger.revert(award);
	assign('scene', award.participants[0], 'rpp');
	await ledger.apply(award);
	assert.deepEqual(await ledger.prune(), { overdue: [] });
	assert.equal(store.day('u1', 'Vex', TODAY), undefined);
});

test('approving or undoing an award older than the window raises LEDGER.WINDOW', async () => {
	const { ledger } = setup();
	const award = makeAward('scene', 'a1', daysAgo(7), [{ ...ARIA, mult: 1 }]);
	const expected = { issues: [{ code: 'LEDGER.WINDOW', data: { dayKey: '2026-12-04' } }] };
	// It still applies, as if the day were unused
	assert.deepEqual(await ledger.apply(award), expected);
	assert.equal(award.participants[0].cap.appliedMult, 1);
	// Undo after the day was pruned finds nothing to remove, but still clears the award
	await ledger.prune();
	assert.deepEqual(await ledger.revert(award), expected);
	assert.equal(award.participants[0].cap, null);
});

// ── Cutover seeding ─────────────────────────────────────────────────────

test('the first charge today starts from what dailyExp already counted', async () => {
	// Aria (level 10, 1200 exp per mult) earned 3000 scene exp today under the old system: 2.5 mult
	const { store, ledger } = setup({ legacy: { exp: { 'u1:Aria:scene': 3000 }, reset: time.nextReset(NOW) } });
	const award = makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1 }]);
	await ledger.apply(award);
	assert.equal(award.participants[0].cap.dayBefore, 2.5);
	assert.equal(award.participants[0].cap.appliedMult, 0.5);
	// Undo removes this award only; the old system's usage stays counted, and isn't added a second time
	await ledger.revert(award);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 2.5);
	await ledger.apply(award);
	assert.equal(store.used('u1', 'Aria', TODAY, 'scene'), 3);
});

test('seeding ignores other days', async () => {
	// The old record is for today, so an award closed yesterday must not pick it up
	const { ledger } = setup({ legacy: { exp: { 'u1:Aria:scene': 3000 }, reset: time.nextReset(NOW) } });
	const award = makeAward('scene', 'a1', daysAgo(1), [{ ...ARIA, mult: 1 }]);
	await ledger.apply(award);
	assert.equal(award.participants[0].cap.dayBefore, 0);
});

// ── Mongo schema (no database needed) ───────────────────────────────────

test('the Mongo schema accepts what the ledger stores', async () => {
	const RewardLedger = require('../../database/rewardLedgerSchema.js');
	const { store, ledger } = setup();
	await ledger.apply(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1.5 }, { ...NPC, mult: 1 }]));
	// Both a charged and a pending record validate, and their contributions come back unchanged
	for (const rec of await store.all())
	{
		const doc = new RewardLedger(rec);
		assert.equal(doc.validateSync(), undefined);
		// Through JSON, so only the stored values are compared, not Mongoose's own object types
		const { days } = JSON.parse(JSON.stringify(doc.toObject({ flattenMaps: true })));
		assert.deepEqual(days[TODAY].awards, rec.days[TODAY].awards);
	}
	// Nothing below the pending marker is ever valid
	const [bad] = await store.all();
	bad.days[TODAY].awards[0].appliedMult = -2;
	assert.ok(new RewardLedger(bad).validateSync());
});
