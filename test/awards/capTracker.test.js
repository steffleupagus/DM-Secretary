/// Tests for the daily cap record and its days. No database: the records are kept in memory.
// The host's time zone on Replit, so the tests give the same result on any machine. Set before any date is made
process.env.TZ = 'UTC';

const test = require('node:test');
const assert = require('node:assert/strict');

const { LEDGER, TIME } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/capTracker.js');
const time = require('../../utilities/awards/time.js');
const { memoryStore } = require('./memoryStore.js');

/// The real time when the cap's clock shows an hour of a day: at('2026-12-14', 23) is 11 pm that day on the cap's clock
function at(key, hour = 12)
{
	const [y, m, d] = key.split('-').map(Number);
	// That hour in UTC, then moved back by the cap clock's offset
	return Date.UTC(y, m - 1, d, hour) - TIME.OFFSET;
}

/// A ledger with its own store, and a clock that the test can move: `now.ms` is the time it gives
function makeLedger(options)
{
	const store = memoryStore(options);
	const now = { ms: at('2026-12-14') };
	return { ledger: createLedger({ store, clock: () => now.ms }), store, now };
}

/// One duel of Alder's, closed at `closedAt`, earning `earned` of a duel cap
const duel = (awardId, earned, closedAt = at('2026-12-14', 9)) =>
	({ awardId, type: 'duel', closedAt, entries: [{ user: '1', char: 'Alder', earned }] });

/// What Undo gives to take one of Alder's awards out
const undo = (awardId) => ({ awardId, users: ['1'] });

/// How much of today's duel cap Alder has used
const alderToday = async (ledger) => (await ledger.getCharCapUsed('1', 'duel')).Alder ?? 0;

// ── Counting against the cap ────────────────────────────────────────────

/// The first duel of the day fits, and the second only gets what is left of the cap
test('a second duel on one day gets only what is left of the cap', async () => {
	const { ledger } = makeLedger();
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('A', 0.75)), [{ prevMult: 0, appliedMult: 0.75 }]);
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('B', 0.75)), [{ prevMult: 0.75, appliedMult: 0.25 }]);
	// The day is full now, so a third gets nothing
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('C', 0.5)), [{ prevMult: 1, appliedMult: 0 }]);
	assert.equal(await alderToday(ledger), 1);
});

/// Real duel shares are fractions like 563 / 750. Added up, they must reach the cap exactly, or a sliver would stay free
test('fractions of the cap add up to exactly the cap', async () => {
	const { ledger } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 563 / 750));
	const [second] = await ledger.countAwardAgainstCap(duel('B', 1));
	// What was left, rounded to 9 places
	assert.equal(second.appliedMult, 0.249333333);
	assert.equal(await alderToday(ledger), 1);
});

/// Looking beforehand gives what counting would, and saves nothing. Once counted, it gives what was counted then, also after another award
test('a preview of the cap counts nothing', async () => {
	const { ledger, store } = makeLedger();
	assert.deepEqual(await ledger.previewAwardCap(duel('A', 0.75)), [{ prevMult: 0, appliedMult: 0.75, isCounted: false }]);
	assert.equal(store.records.size, 0);
	await ledger.countAwardAgainstCap(duel('A', 0.75));
	assert.deepEqual(await ledger.previewAwardCap(duel('B', 0.75)), [{ prevMult: 0.75, appliedMult: 0.25, isCounted: false }]);
	assert.deepEqual(await ledger.previewAwardCap(duel('A', 0.75)), [{ prevMult: 0, appliedMult: 0.75, isCounted: true }]);
	assert.equal(await alderToday(ledger), 0.75);
});

/// Counting the same award again, as after a restart, gives back the first result and uses nothing more
test('counting the same award twice changes nothing', async () => {
	const { ledger, store } = makeLedger();
	const first = await ledger.countAwardAgainstCap(duel('A', 0.6));
	const again = await ledger.countAwardAgainstCap(duel('A', 0.6));
	assert.deepEqual(again, first);
	assert.equal(store.records.get('1:Alder').days['2026-12-14'].awards.length, 1);
	assert.equal(await alderToday(ledger), 0.6);
});

/// Scenes can use three times the limit a day, and duels once. Neither uses up the other's
test('duels and scenes have a cap of their own', async () => {
	const { ledger } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1));
	const scene = (awardId, earned) => ({ ...duel(awardId, earned), type: 'scene' });
	assert.deepEqual(await ledger.countAwardAgainstCap(scene('B', 2.5)), [{ prevMult: 0, appliedMult: 2.5 }]);
	assert.deepEqual(await ledger.countAwardAgainstCap(scene('C', 2.5)), [{ prevMult: 2.5, appliedMult: 0.5 }]);
	assert.equal(await alderToday(ledger), 1);
});

/// Both characters of a duel are counted, each on their own record
test('each character of a duel is counted on their own record', async () => {
	const { ledger, store } = makeLedger();
	const entries = [{ user: '1', char: 'Alder', earned: 0.75 }, { user: '2', char: 'Corin', earned: 0.25 }];
	const results = await ledger.countAwardAgainstCap({ awardId: 'A', type: 'duel', closedAt: at('2026-12-14'), entries });
	assert.deepEqual(results, [{ prevMult: 0, appliedMult: 0.75 }, { prevMult: 0, appliedMult: 0.25 }]);
	assert.deepEqual([...store.records.keys()], ['1:Alder', '2:Corin']);
});

/// A duel closed yesterday and approved today uses yesterday's cap, and leaves today's alone
test('a duel approved a day late counts on the day it was closed', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1, at('2026-12-13', 23)));
	assert.equal(await alderToday(ledger), 0);
	assert.deepEqual(Object.keys(store.records.get('1:Alder').days), ['2026-12-13']);
	// Today's duel still gets the full cap
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('B', 1)), [{ prevMult: 0, appliedMult: 1 }]);
});

/// Days older than LEDGER.DAYS_KEPT are cleared when the record is saved. The day being written stays, however old
test('old days are cleared when a record is saved', async () => {
	const { ledger, store } = makeLedger();
	const tooOld = time.getDayKey(at('2026-12-14') - LEDGER.DAYS_KEPT * 24 * 3600 * 1000);
	await ledger.countAwardAgainstCap(duel('A', 1, at(tooOld)));
	await ledger.countAwardAgainstCap(duel('B', 1, at('2026-12-08')));
	// The old day was the one being written the first time, so it stayed. The second save cleared it
	assert.deepEqual(Object.keys(store.records.get('1:Alder').days), ['2026-12-08']);
});

/// An amount of 0 says that it was taken back. A note goes with its day, as everything in the record
test('a note of RPP says what was paid, until it is taken back or its day is cleared', async () => {
	const { ledger } = makeLedger();
	const closedAt = at(time.getDayKey(at('2026-12-14') - LEDGER.DAYS_KEPT * 24 * 3600 * 1000));
	const note = (amount) => ledger.saveRppPaid({ awardId: 'A', type: 'scene', closedAt, user: '1', char: 'Alder', amount });
	await note(500);
	assert.deepEqual(await ledger.getRppPaid(undo('A')), [{ user: '1', char: 'Alder', amount: 500 }]);
	await note(0);
	assert.deepEqual(await ledger.getRppPaid(undo('A')), []);
	await note(500);
	await ledger.countAwardAgainstCap(duel('B', 0.5));
	assert.deepEqual(await ledger.getRppPaid(undo('A')), []);
});

/// RPP is no exp, so it uses none of the cap. If the character also earned exp in the award, the note is next to that
test('noting RPP leaves the cap as it was', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 0.5));
	for (const awardId of ['A', 'B'])
		await ledger.saveRppPaid({ awardId, type: 'duel', closedAt: at('2026-12-14'), user: '1', char: 'Alder', amount: 100 });
	assert.equal(await alderToday(ledger), 0.5);
	assert.deepEqual(store.records.get('1:Alder').days['2026-12-14'].awards.map(c => [c.awardId, c.appliedMult, c.rppPaid]), [['A', 0.5, undefined], ['A', 0, 100], ['B', 0, 100]]);
	// Counting again after a cut-off still finds the exp, and the exp can be taken back without losing the note
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('A', 0.5)), [{ prevMult: 0, appliedMult: 0.5 }]);
	await ledger.refundEntryCap({ awardId: 'A', user: '1', char: 'Alder' });
	assert.deepEqual([await alderToday(ledger), await ledger.getRppPaid(undo('A'))], [0, [{ user: '1', char: 'Alder', amount: 100 }]]);
});

/// If another approval saves the record in between, the save is tried again with the new copy, up to LEDGER.MAX_SAVE_ATTEMPTS times
test('a save that collides with another approval is tried again', async () => {
	const ok = makeLedger({ busy: LEDGER.MAX_SAVE_ATTEMPTS - 1 });
	assert.deepEqual(await ok.ledger.countAwardAgainstCap(duel('A', 0.5)), [{ prevMult: 0, appliedMult: 0.5 }]);
	const stuck = makeLedger({ busy: LEDGER.MAX_SAVE_ATTEMPTS });
	await assert.rejects(stuck.ledger.countAwardAgainstCap(duel('A', 0.5)), /kept changing/);
});

// ── The nightly clean-up ────────────────────────────────────────────────

/// Unlike the clearing above, this reaches characters who earn nothing any more
test('the clean-up removes days that are too old, and records with no days left', async () => {
	const { ledger, store, now } = makeLedger();
	const birch = { awardId: 'B', type: 'scene', closedAt: at('2026-12-14'), entries: [{ user: '2', char: 'Birch', earned: 1 }] };
	await ledger.countAwardAgainstCap(duel('A', 0.5));
	await ledger.countAwardAgainstCap(birch);
	now.ms += 5 * time.DAY_MS;
	await ledger.countAwardAgainstCap(duel('C', 0.5, now.ms));

	// The last day that the 14th is kept: nothing changes, so nothing is saved either
	now.ms = at('2026-12-14') + (LEDGER.DAYS_KEPT - 1) * time.DAY_MS;
	const before = structuredClone([...store.records]);
	await ledger.clearOldDays();
	assert.deepEqual([...store.records], before);

	// A day later it goes. Birch had nothing else, so the whole record goes. Doing it again changes nothing
	now.ms += time.DAY_MS;
	for (let i = 0; i < 2; i++)
	{
		await ledger.clearOldDays();
		assert.deepEqual([...store.records.keys()], ['1:Alder']);
		assert.deepEqual(Object.keys(store.records.get('1:Alder').days), ['2026-12-19']);
	}
});

/// An approval that was cut off needs its notes for the next click, also when the scene was closed too long ago. Otherwise RPP is paid twice
test('the clean-up keeps an old day while something was added to it lately', async () => {
	const { ledger, now } = makeLedger();
	const closedAt = now.ms - 2 * LEDGER.DAYS_KEPT * time.DAY_MS;
	await ledger.saveRppPaid({ awardId: 'A', type: 'scene', closedAt, user: '1', char: 'Alder', amount: 500 });
	await ledger.clearOldDays();
	assert.deepEqual(await ledger.getRppPaid(undo('A')), [{ user: '1', char: 'Alder', amount: 500 }]);
	now.ms += LEDGER.DAYS_KEPT * time.DAY_MS;
	await ledger.clearOldDays();
	assert.deepEqual(await ledger.getRppPaid(undo('A')), []);
});

/// A waiting note for the NPC Guard, in an award closed on a day
const waitFor = (awardId, day) => ({ awardId, type: 'scene', closedAt: at(day), entries: [{ user: '1', char: 'Guard' }] });

/// Scene 6 finds the entries that nobody chose for by these notes. So neither the clean-up nor another award on the same record may clear their day
test('a day with a waiting note is never cleared, and goes once the note is removed', async () => {
	const { ledger, store, now } = makeLedger();
	await ledger.saveWaitingNotes(waitFor('A', '2026-12-13'));
	const days = () => Object.keys(store.records.get('1:Guard')?.days ?? {});
	now.ms += 3 * LEDGER.DAYS_KEPT * time.DAY_MS;
	await ledger.clearOldDays();
	await ledger.countAwardAgainstCap({ ...duel('B', 0.5, now.ms), entries: [{ user: '1', char: 'Guard', earned: 0.5 }] });
	assert.deepEqual(days(), ['2026-12-13', time.getDayKey(now.ms)]);
	await ledger.removeWaitingNote({ awardId: 'A', user: '1', char: 'Guard' });
	assert.deepEqual(days(), [time.getDayKey(now.ms)]);
});

/// Writing a note twice, as after a cut-off, leaves one. It uses none of the cap, and only the award's own note is removed
test('a waiting note is written once, uses no cap, and Undo takes it out', async () => {
	const { ledger, store } = makeLedger();
	const notes = () => Object.values(store.records.get('1:Guard').days).flatMap(day => day.awards).map(c => [c.awardId, c.appliedMult, c.waiting]);
	for (const award of ['A', 'A', 'B'])
		await ledger.saveWaitingNotes(waitFor(award, '2026-12-14'));
	assert.deepEqual(notes(), [['A', 0, true], ['B', 0, true]]);
	assert.deepEqual(await ledger.getCharCapUsed('1', 'scene'), { Guard: 0 });
	assert.equal(await ledger.refundAwardCap(undo('A')), 1);
	assert.deepEqual(notes(), [['B', 0, true]]);
});

/// Whoever got RPP must stay noted, or it could be paid again. Only the mark goes
test('removing a waiting note keeps the note of RPP that was paid', async () => {
	const { ledger, store } = makeLedger();
	await ledger.saveWaitingNotes(waitFor('A', '2026-12-14'));
	await ledger.saveRppPaid({ awardId: 'A', type: 'scene', closedAt: at('2026-12-14'), user: '1', char: 'Guard', amount: 500 });
	await ledger.removeWaitingNote({ awardId: 'A', user: '1', char: 'Guard' });
	assert.deepEqual(await ledger.getRppPaid(undo('A')), [{ user: '1', char: 'Guard', amount: 500 }]);
	assert.equal(store.records.get('1:Guard').days['2026-12-14'].awards[0].waiting, undefined);
	// Also that it was taken back: the file may still say that it was paid
	await ledger.saveRppPaid({ awardId: 'A', type: 'scene', closedAt: at('2026-12-14'), user: '1', char: 'Guard', amount: 0 });
	await ledger.saveWaitingNotes(waitFor('A', '2026-12-14'));
	await ledger.removeWaitingNote({ awardId: 'A', user: '1', char: 'Guard' });
	assert.deepEqual(await ledger.getRppPaid({ ...undo('A'), withTakenBack: true }), [{ user: '1', char: 'Guard', amount: 0 }]);
});

/// An NPC can have the name of the character who gets its exp. Its note is then in the same record, and must not be taken for exp that was counted
test('an NPC\'s exp is counted and taken back without touching anything else', async () => {
	const { ledger, store } = makeLedger();
	const scene = { awardId: 'A', type: 'scene', closedAt: at('2026-12-14') };
	await ledger.saveWaitingNotes({ ...scene, entries: [{ user: '1', char: 'Alder' }] });
	await ledger.countAwardAgainstCap({ ...scene, entries: [{ user: '1', char: 'Alder', earned: 0.5, pid: '1:Guard' }] });
	assert.deepEqual(await ledger.countAwardAgainstCap({ ...scene, entries: [{ user: '1', char: 'Alder', earned: 1 }] }), [{ prevMult: 0.5, appliedMult: 1 }]);
	await ledger.refundEntryCap({ awardId: 'A', user: '1', char: 'Alder' });
	const left = store.records.get('1:Alder').days['2026-12-14'].awards.map(c => [c.pid, c.appliedMult, c.waiting === true]);
	assert.deepEqual(left, [['1:Alder', 0, true], ['1:Guard', 0.5, false]]);
});

/// The clean-up works from a copy. What an approval saves after that copy was read must not be lost
test('the clean-up leaves a record alone that an approval saves at the same moment', async () => {
	const { ledger, store, now } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 0.5));
	now.ms += LEDGER.DAYS_KEPT * time.DAY_MS;
	const loadAll = store.loadAllCapRecords;
	store.loadAllCapRecords = async () =>
	{
		const copies = await loadAll();
		await ledger.countAwardAgainstCap(duel('B', 0.75, now.ms));
		return copies;
	};
	await ledger.clearOldDays();
	assert.equal(await alderToday(ledger), 0.75);
});

// ── Staff's reset ───────────────────────────────────────────────────────

/// A reset gives the full cap back for today, and keeps the contributions, only marked as forgiven
test('a reset gives back the cap but keeps the record of what was approved', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1));
	await ledger.resetDayCap('1', 'Alder', ['duel']);
	assert.equal(await alderToday(ledger), 0);
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('B', 0.75)), [{ prevMult: 0, appliedMult: 0.75 }]);
	const [a, b] = store.records.get('1:Alder').days['2026-12-14'].awards;
	assert.deepEqual([a.awardId, a.forgiven, b.awardId, b.forgiven], ['A', true, 'B', false]);
});

/// A reset only forgives today. A duel closed yesterday and approved later still counts on yesterday
test('a reset leaves other days alone', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1, at('2026-12-13')));
	await ledger.resetDayCap('1', 'Alder', ['duel']);
	assert.equal(store.records.get('1:Alder').days['2026-12-13'].awards[0].forgiven, false);
});

/// Each type is given back on its own, or both at once
test('a reset only gives back the types it is given', async () => {
	const { ledger } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1));
	await ledger.countAwardAgainstCap({ ...duel('B', 2), type: 'scene' });
	const used = async () => [await alderToday(ledger), (await ledger.getCharCapUsed('1', 'scene')).Alder];
	await ledger.resetDayCap('1', 'Alder', ['scene']);
	assert.deepEqual(await used(), [1, 0]);
	await ledger.resetDayCap('1', 'Alder', ['duel', 'scene']);
	assert.deepEqual(await used(), [0, 0]);
});

// ── Undo ────────────────────────────────────────────────────────────────

/// Taking a duel back out frees the cap it used, and approving it again gets the same share as the first time
test('undo frees the cap, and approving again gets the same share', async () => {
	const { ledger } = makeLedger();
	const first = await ledger.countAwardAgainstCap(duel('A', 0.75));
	assert.equal(await ledger.refundAwardCap(undo('A')), 1);
	assert.equal(await alderToday(ledger), 0);
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('A', 0.75)), first);
});

/// Undoing twice, as after a restart, takes nothing more out the second time
test('undoing the same duel twice changes nothing', async () => {
	const { ledger } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 0.5));
	await ledger.countAwardAgainstCap(duel('B', 0.25));
	assert.equal(await ledger.refundAwardCap(undo('A')), 1);
	assert.equal(await ledger.refundAwardCap(undo('A')), 0);
	assert.equal(await alderToday(ledger), 0.25);
});

/// Undoing one duel leaves the day's other duels as they were, including one that only got what was left of the cap
test('undoing one duel leaves the day\'s other duels alone', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 0.75));
	await ledger.countAwardAgainstCap(duel('B', 0.75));
	await ledger.refundAwardCap(undo('A'));
	const [b] = store.records.get('1:Alder').days['2026-12-14'].awards;
	assert.deepEqual([b.awardId, b.prevMult, b.appliedMult], ['B', 0.75, 0.25]);
	// What A used is free again, so a new duel gets it
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('C', 1)), [{ prevMult: 0.25, appliedMult: 0.75 }]);
});

/// Only the duel being undone is touched, on the record of each of its characters
test('undo takes a duel out of each of its characters, and leaves other days alone', async () => {
	const { ledger, store } = makeLedger();
	const entries = [{ user: '1', char: 'Alder', earned: 0.75 }, { user: '2', char: 'Corin', earned: 0.25 }];
	const closedAt = at('2026-12-13', 23);
	await ledger.countAwardAgainstCap({ awardId: 'A', type: 'duel', closedAt, entries });
	await ledger.countAwardAgainstCap(duel('B', 1));
	assert.equal(await ledger.refundAwardCap({ awardId: 'A', users: ['1', '2'] }), 2);
	// The emptied day is dropped, and today's duel is still there
	assert.deepEqual(Object.keys(store.records.get('1:Alder').days), ['2026-12-14']);
	assert.deepEqual(store.records.get('2:Corin').days, {});
});

/// A duel the cap record never counted, or whose day was cleared long ago, has nothing to take out, and nothing is saved
test('undoing a duel that isn\'t in the record saves nothing', async () => {
	const { ledger, store } = makeLedger();
	assert.equal(await ledger.refundAwardCap(undo('A')), 0);
	assert.equal(store.records.size, 0);
	await ledger.countAwardAgainstCap(duel('B', 0.5));
	const { rev } = store.records.get('1:Alder');
	assert.equal(await ledger.refundAwardCap(undo('A')), 0);
	assert.equal(store.records.get('1:Alder').rev, rev);
});

/// The exp of an NPC is counted next to what the character earned in the same scene. Counting it again changes nothing, and Undo also finds it
/// on a character who wasn't in the scene
test('an NPC\'s exp is counted under the NPC\'s name, and undo finds it', async () => {
	const { ledger, store } = makeLedger();
	const scene = (entry) => ledger.countAwardAgainstCap({ awardId: 'A', type: 'scene', closedAt: at('2026-12-14'), entries: [{ user: '1', ...entry }] });
	await scene({ char: 'Alder', earned: 1 });
	const guard = { char: 'Alder', earned: 0.5, pid: '1:Guard' };
	assert.deepEqual(await scene(guard), [{ prevMult: 1, appliedMult: 0.5 }]);
	assert.deepEqual(await scene(guard), [{ prevMult: 1, appliedMult: 0.5 }]);
	await scene({ char: 'Brann', earned: 1, pid: '1:Innkeeper' });
	assert.deepEqual(await ledger.getCharCapUsed('1', 'scene'), { Alder: 1.5, Brann: 1 });

	assert.equal(await ledger.refundAwardCap(undo('A')), 3);
	assert.deepEqual([...store.records.values()].map(rec => rec.days), [{}, {}]);
});

/// When the time of the reset moves, a closing time can fall on another day than the one it was counted on. Here a later closing time stands for that
test('an award is found on the day it was counted, also when its day would be another one now', async () => {
	const { ledger, store } = makeLedger();
	const first = await ledger.countAwardAgainstCap(duel('A', 0.6, at('2026-12-13')));
	assert.deepEqual(await ledger.countAwardAgainstCap(duel('A', 0.6, at('2026-12-14'))), first);
	assert.deepEqual(Object.keys(store.records.get('1:Alder').days), ['2026-12-13']);
	assert.equal(await ledger.refundAwardCap(undo('A')), 1);
	assert.deepEqual(store.records.get('1:Alder').days, {});
});

/// A duel forgiven by Staff's reset can still be undone. It no longer counted, so that frees nothing more
test('a forgiven duel can be undone', async () => {
	const { ledger, store } = makeLedger();
	await ledger.countAwardAgainstCap(duel('A', 1));
	await ledger.resetDayCap('1', 'Alder', ['duel']);
	await ledger.countAwardAgainstCap(duel('B', 0.5));
	assert.equal(await ledger.refundAwardCap(undo('A')), 1);
	assert.equal(await alderToday(ledger), 0.5);
	assert.deepEqual(store.records.get('1:Alder').days['2026-12-14'].awards.map(c => c.awardId), ['B']);
});

// ── Days ────────────────────────────────────────────────────────────────

/// The day changes at midnight on the cap's clock, not at midnight on the host
test('the day changes at midnight on the cap\'s clock', () => {
	assert.equal(time.getDayKey(at('2026-12-14', 23)), '2026-12-14');
	assert.equal(time.getDayKey(at('2026-12-14', 23) + 3600 * 1000), '2026-12-15');
	// The cap's clock is UTC
	assert.equal(time.getDayKey(Date.UTC(2026, 11, 14, 23, 59)), '2026-12-14');
	assert.equal(time.getDayKey(Date.UTC(2026, 11, 15)), '2026-12-15');
	assert.equal(time.getNextCapReset(Date.UTC(2026, 11, 14, 23, 59)), Date.UTC(2026, 11, 15));
});

/// The host's time zone can't move the cap day or the reset, also in summer, when hosts that change their clocks are an hour off
test('the cap day doesn\'t depend on the host', (t) => {
	t.after(() => { process.env.TZ = 'UTC'; });
	const times = [Date.UTC(2026, 6, 14, 5, 30), Date.UTC(2026, 6, 14, 6, 30), Date.UTC(2026, 11, 14, 12)];
	const onHost = (zone) => { process.env.TZ = zone; return times.map(ms => [time.getDayKey(ms), time.getNextCapReset(ms)]); };
	assert.deepEqual(onHost('America/New_York'), onHost('UTC'));
	assert.deepEqual(onHost('Asia/Tokyo'), onHost('UTC'));
});

/// The reset is the next midnight on the cap's clock, also at the end of a month
test('the reset is the next midnight on the cap\'s clock', () => {
	assert.equal(time.getNextCapReset(at('2026-12-14', 9)), at('2026-12-15', 0));
	assert.equal(time.getNextCapReset(at('2026-12-31', 23)), at('2027-01-01', 0));
	// Always in the future, so a duel closed just now never shows a reset in the past
	const now = Date.now();
	assert.ok(time.getNextCapReset(now) > now && time.getNextCapReset(now) - now <= 24 * 3600 * 1000);
});

/// The old duel code's times are on the server clock. Moving one there and back gives the same time
test('a time moved onto the server clock and back is unchanged', () => {
	const ms = Date.UTC(2026, 11, 14, 3);
	assert.equal(time.fromServerClock(time.toServerClock(ms)), ms);
	// On Replit the server clock is 6 hours behind
	assert.equal(time.toServerClock(ms), ms - 6 * 3600 * 1000);
});

/// A time in seconds by mistake would give a day in 1970, so it is refused
test('a time in seconds is refused', () => {
	assert.throws(() => time.getDayKey(1765700000), /milliseconds/);
});

/// The deadline is the reset at which the day has the age that the clean-up goes by, also if the scene was closed right before or after a reset
test('players can choose until the day of the session is too old', () => {
	for (const closedAt of [Date.UTC(2026, 11, 14), Date.UTC(2026, 11, 14, 23, 59)])
	{
		const deadline = time.getChoiceDeadline(closedAt);
		assert.equal(deadline, Date.UTC(2026, 11, 14 + LEDGER.DAYS_KEPT));
		assert.deepEqual([deadline - 1, deadline].map(now => time.getCapDayAge('2026-12-14', now)), [LEDGER.DAYS_KEPT - 1, LEDGER.DAYS_KEPT]);
	}
});

/// Age counts whole days, also across a clock change
test('a day\'s age counts whole days', () => {
	assert.equal(time.getCapDayAge('2026-12-14', at('2026-12-14')), 0);
	assert.equal(time.getCapDayAge('2026-03-07', at('2026-03-09')), 2);
	assert.equal(time.getCapDayAge('2026-12-15', at('2026-12-14')), -1);
});
