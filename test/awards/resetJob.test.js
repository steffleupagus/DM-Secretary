/// resetJob.js tests (stage 2a-2): when the daily clean-up runs, and that one bad night doesn't stop the next.
// Pin the time zone before anything uses Date: its midnights and clock changes are what is being tested
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createLedger } = require('../../utilities/awards/ledger.js');
const { createResetJob } = require('../../utilities/awards/resetJob.js');
const { memoryStore, makeAward } = require('./helpers/ledgerHelpers.js');

const HOUR = 3_600_000;

///
/// A job on a clock the test controls. `timers` holds the timeouts that are waiting; tick() jumps to the next one and
/// runs it. `runs` has the time of every clean-up.
///
function setup(start, { ledger = null } = {})
{
	const clock = { now: Date.parse(start) };
	const timers = [], runs = [], errors = [];
	const job = createResetJob({
		ledger: ledger?.(clock) ?? { prune: async () => { runs.push(clock.now); } },
		onError: async (err) => { errors.push(err.message); },
		clock: () => clock.now,
		setTimer: (run, delay) => { const timer = { run, delay }; timers.push(timer); return timer; },
		clearTimer: (timer) => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1); },
	});
	const tick = async () =>
	{
		const timer = timers.shift();
		clock.now += timer.delay;
		await timer.run();
	};
	return { job, clock, timers, runs, errors, tick };
}

test('runs at start-up, then every local midnight', async () => {
	// Noon on 11 December in Chicago
	const s = setup('2026-12-11T18:00:00Z');
	await s.job.start();
	await s.tick();
	await s.tick();
	assert.deepEqual(s.runs.map(t => new Date(t).toISOString()),
					 ['2026-12-11T18:00:00.000Z', '2026-12-12T06:00:00.000Z', '2026-12-13T06:00:00.000Z']);
	// Always exactly one timeout waiting
	assert.equal(s.timers.length, 1);
});

test('stays on midnight when the clocks change', async () => {
	// 1 November 2026 has 25 hours in Chicago, and 14 March 2027 has 23
	for (const [start, hours] of [['2026-11-01T05:00:00Z', 25], ['2027-03-14T06:00:00Z', 23]])
	{
		const s = setup(start);
		await s.job.start();
		assert.equal(s.timers[0].delay, hours * HOUR);
		await s.tick();
		assert.equal(new Date(s.runs[1]).getHours(), 0);
	}
});

test('an error is reported, and the next night still runs', async () => {
	const s = setup('2026-12-11T18:00:00Z', { ledger: () => ({ prune: async () => { throw new Error('Mongo is down'); } }) });
	// Neither the start nor the midnight run may throw: nothing would catch it
	await s.job.start();
	await s.tick();
	assert.deepEqual(s.errors, ['Mongo is down', 'Mongo is down']);
	assert.equal(s.timers.length, 1);
});

test('starting twice keeps one timer, and stop removes it', async () => {
	const s = setup('2026-12-11T18:00:00Z');
	await s.job.start();
	await s.job.start();
	assert.equal(s.timers.length, 1);
	s.job.stop();
	assert.equal(s.timers.length, 0);
});

test('the midnight a day leaves the window, its usage is deleted', async () => {
	const store = memoryStore();
	const s = setup('2026-12-11T18:00:00Z', { ledger: (clock) => createLedger({ store, clock: () => clock.now }) });
	const ledger = createLedger({ store, clock: () => s.clock.now });
	await ledger.apply(makeAward('scene', 'a1', s.clock.now, [{ user: 'u1', char: 'Aria', level: 10, mult: 1 }]));
	await s.job.start();
	// The ledger keeps 7 days counting today, so the 11th is still there after the midnight that starts the 17th
	for (let night = 12; night <= 17; night++)
		await s.tick();
	assert.equal((await store.all()).length, 1);
	// And gone, with its empty record, after the one that starts the 18th
	await s.tick();
	assert.deepEqual(await store.all(), []);
});

test('the timer file has what bot.js needs', () => {
	const timer = require('../../handlers/timers/awardReset.js');
	assert.equal(timer.name, 'awardReset');
	assert.equal(typeof timer.startTimer, 'function');
	// Stopping before it ever started does nothing
	timer.stopTimer();
});
