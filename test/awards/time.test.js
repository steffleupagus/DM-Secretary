/// time.js tests (stage 1b): day keys and resets at host-local midnight.
/// TZ is pinned so the results don't depend on the machine: America/Chicago is UTC-6 (CST) / UTC-5 (CDT),
/// and US DST started on 2026-03-08, so that day is 23 hours long.
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');
const time = require('../../utilities/awards/time.js');

// Shorthand: an ISO UTC string → ms timestamp
const utc = (iso) => Date.parse(iso);

test('the TZ pin is in effect', () => {
	// Guard for every other test: in December, Chicago is 360 minutes (6 h) behind UTC
	assert.equal(new Date(utc('2026-12-10T12:00:00Z')).getTimezoneOffset(), 360);
});

test('dayKey flips at local midnight, not UTC midnight', () => {
	// The last ms of the 10th and the first ms of the 11th, local time
	assert.equal(time.dayKey(utc('2026-12-11T05:59:59.999Z')), '2026-12-10', '23:59:59.999 CST');
	assert.equal(time.dayKey(utc('2026-12-11T06:00:00.000Z')), '2026-12-11', '00:00 CST');
	// 19:00 CST on the 10th is already the 11th in UTC; the local day wins
	assert.equal(time.dayKey(utc('2026-12-11T01:00:00.000Z')), '2026-12-10', 'already the 11th in UTC');
});

test('dayKey refuses second timestamps', () => {
	// A unix-seconds value (what luxon's toSeconds gives) and a non-number both throw
	assert.throws(() => time.dayKey(1_765_000_000), TypeError);
	assert.throws(() => time.dayKey(NaN), TypeError);
});

test('nextReset is the next local midnight', () => {
	// From midday, from exactly midnight (→ the following one, not itself), and across the year end
	assert.equal(time.nextReset(utc('2026-12-10T18:00:00Z')), utc('2026-12-11T06:00:00Z'));
	assert.equal(time.nextReset(utc('2026-12-11T06:00:00Z')), utc('2026-12-12T06:00:00Z'), 'exactly midnight → the next one');
	assert.equal(time.nextReset(utc('2026-12-31T18:00:00Z')), utc('2027-01-01T06:00:00Z'), 'year end');
});

test('nextReset across the DST change', () => {
	// Before the change, midnight is 06:00 UTC; on the 23-hour day the next midnight is at 05:00 UTC.
	// Adding a fixed 24 h would land at 01:00 local instead.
	assert.equal(time.nextReset(utc('2026-03-07T18:00:00Z')), utc('2026-03-08T06:00:00Z'), 'CST midnight');
	assert.equal(time.nextReset(utc('2026-03-08T17:00:00Z')), utc('2026-03-09T05:00:00Z'), 'CDT midnight after a 23 h day');
});

test('dayStart is the local midnight of a key', () => {
	// Local midnight of the 11th, in UTC
	assert.equal(time.dayStart('2026-12-11'), utc('2026-12-11T06:00:00Z'));
	// dayStart and dayKey are inverses, even the day after the DST change
	assert.equal(time.dayKey(time.dayStart('2026-03-09')), '2026-03-09');
	// A malformed key (one-digit day) throws
	assert.throws(() => time.dayStart('2026-12-1'), TypeError);
});

test('daysBetween counts calendar days, ignoring DST', () => {
	// Same day, across a year end, across the 23-hour DST day, and backwards
	assert.equal(time.daysBetween('2026-12-10', '2026-12-10'), 0);
	assert.equal(time.daysBetween('2026-12-30', '2027-01-02'), 3);
	assert.equal(time.daysBetween('2026-03-07', '2026-03-09'), 2);
	assert.equal(time.daysBetween('2026-12-11', '2026-12-10'), -1);
});

test('addDays crosses months and years', () => {
	// Forward over a year end, back over a month end (non-leap February), and back a full ledger window
	assert.equal(time.addDays('2026-12-31', 1), '2027-01-01');
	assert.equal(time.addDays('2026-03-01', -1), '2026-02-28');
	assert.equal(time.addDays('2026-12-10', -7), '2026-12-03');
});

test('inWindow keeps the last N close days', () => {
	const now = utc('2026-12-10T18:00:00Z');	// noon CST on the 10th
	// With a 7-day window: today and up to 6 days old are kept, 7 days old is not; a future day counts as kept
	assert.equal(time.inWindow('2026-12-10', 7, now), true, 'today');
	assert.equal(time.inWindow('2026-12-04', 7, now), true, '6 days old');
	assert.equal(time.inWindow('2026-12-03', 7, now), false, '7 days old');
	assert.equal(time.inWindow('2026-12-11', 7, now), true, 'future');
});

test('isDayKey', () => {
	// The one valid format, then near misses and non-strings
	assert.equal(time.isDayKey('2026-12-10'), true);
	for (const bad of ['2026-12-1', '12/10/2026', '', null, undefined])
		assert.equal(time.isDayKey(bad), false, String(bad));
});
