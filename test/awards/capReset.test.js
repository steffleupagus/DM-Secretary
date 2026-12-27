/// Tests for the timer of the daily caps (handlers/timers/capReset.js): when the message that they have reset is posted, when old days are cleared
/// out of the cap records, and that a fault doesn't stop the next reset. The clock, the timers, the database and Discord are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
// The timer loads the scene code, which reads every character when it loads
require('../../utilities/levelUtils.js').findLevelData = async () => [];
const timer = require('../../handlers/timers/capReset.js');
const CapRecordDB = require('../../utilities/awards/capRecordDB.js');
const { LEDGER } = require('../../utilities/awards/constants.js');
const { memoryStore } = require('./memoryStore.js');

const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;
const DAY = 24 * 60 * 60 * 1000;

/// Noon UTC on 30 December 2026, and the first midnight after it
const NOON = Date.UTC(2026, 11, 30, 12), MIDNIGHT = Date.UTC(2026, 11, 31);

///
/// Set up a bot at noon.
///   breaks   how many times sending the message fails first
/// → { client, clock, store, planned, posts, reports, fire }: the time now as clock.now, the cap records, the timers that are waiting, the posts in
///   the exp log and in the debug channel, and a function that moves the clock to the next timer and runs it. It can go off `late` by some ms, or
///   early (negative)
///
function setUpBot(t, { breaks = 0 } = {})
{
	const clock = { now: NOON }, store = memoryStore(), planned = [], posts = [], reports = [];
	t.mock.method(CapRecordDB, 'awardCapDB', () => store);
	t.mock.method(Date, 'now', () => clock.now);
	t.mock.method(globalThis, 'setTimeout', (run, delay) => { const entry = { run, delay }; planned.push(entry); return entry; });
	t.mock.method(globalThis, 'clearTimeout', (entry) => { if (planned.includes(entry)) planned.splice(planned.indexOf(entry), 1); });
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	t.after(() => timer.stopTimer());

	const client = { channels: { fetch: async (id) => ({ send: async (post) =>
	{
		if (id === XP_LOG && breaks-- > 0)
			throw new Error('No posts here');
		(id === XP_LOG ? posts : reports).push(post);
	} }) } };
	const fire = async (late = 0) =>
	{
		const { run, delay } = planned[0];
		planned.shift();
		clock.now += delay + late;
		await run();
	};
	return { client, clock, store, planned, posts, reports, fire };
}

/// Give a character a cap record with one award, which was closed and approved `ago` days before noon
async function addRecord(store, char, ago)
{
	const at = NOON - ago * DAY;
	const award = { awardId: char, pid: `1:${char}`, ledger: 'scene', appliedMult: 1, prevMult: 0, forgiven: false, at };
	await store.saveCapRecord({ user: '1', char, rev: null, days: { [new Date(at).toISOString().slice(0, 10)]: { awards: [award] } } });
}

/// The next reset that a post gives, in ms
const nextIn = (post) => Number(post.embeds[0].data.description.match(/<t:(\d+):R>/)[1]) * 1000;

test('the message is posted at each midnight UTC, and not at start-up', async (t) =>
{
	const { client, clock, planned, posts, reports, fire } = setUpBot(t);
	await timer.startTimer(client);
	assert.deepEqual([posts.length, planned.length], [0, 1]);
	await fire();
	assert.deepEqual([clock.now, posts.length, nextIn(posts[0])], [MIDNIGHT, 1, MIDNIGHT + DAY]);
	await fire();
	assert.deepEqual([clock.now, posts.length, nextIn(posts[1])], [MIDNIGHT + DAY, 2, MIDNIGHT + 2 * DAY]);
	assert.deepEqual([planned.length, reports], [1, []]);
	// No text outside the embed, so nobody is pinged
	assert.equal(posts[0].content, undefined);
});

test('a timer that goes off early doesn\'t post twice for one reset', async (t) =>
{
	const { client, clock, planned, posts, fire } = setUpBot(t);
	await timer.startTimer(client);
	await fire(-5);
	assert.equal(nextIn(posts[0]), MIDNIGHT + DAY);
	assert.equal(clock.now + planned[0].delay, MIDNIGHT + DAY);
});

test('resets that were missed are skipped', async (t) =>
{
	const { client, clock, planned, posts, fire } = setUpBot(t);
	await timer.startTimer(client);
	await fire(2 * DAY + 1000);
	assert.deepEqual([posts.length, nextIn(posts[0])], [1, MIDNIGHT + 3 * DAY]);
	assert.equal(clock.now + planned[0].delay, MIDNIGHT + 3 * DAY);
});

test('starting twice leaves one message planned, and stopping leaves none', async (t) =>
{
	const { client, planned } = setUpBot(t);
	await timer.startTimer(client);
	await timer.startTimer(client);
	assert.equal(planned.length, 1);
	timer.stopTimer();
	assert.equal(planned.length, 0);
});

test('a message that can\'t be sent is reported, and the next one still comes', async (t) =>
{
	const { client, posts, reports, fire } = setUpBot(t, { breaks: 1 });
	await timer.startTimer(client);
	await fire();
	assert.deepEqual([posts.length, reports.length], [0, 1]);
	await fire();
	assert.deepEqual([posts.length, reports.length], [1, 1]);
});

// At start-up it catches up on resets while the bot was down
test('old days are cleared at start-up and at each reset', async (t) =>
{
	const { client, store, reports, fire } = setUpBot(t);
	await addRecord(store, 'Alder', LEDGER.DAYS_KEPT);
	await addRecord(store, 'Birch', LEDGER.DAYS_KEPT - 1);
	await timer.startTimer(client);
	assert.deepEqual([...store.records.keys()], ['1:Birch']);
	// At the first midnight, Birch's award is not a full 30 days old yet, as it was approved at noon. At the second one it is
	await fire();
	assert.deepEqual([...store.records.keys()], ['1:Birch']);
	await fire();
	assert.deepEqual([[...store.records.keys()], reports], [[], []]);
});

test('a clean-up that fails is reported, and the message and the next clean-up still come', async (t) =>
{
	const { client, store, planned, posts, reports, fire } = setUpBot(t);
	await addRecord(store, 'Alder', LEDGER.DAYS_KEPT);
	const load = store.loadAllCapRecords;
	store.loadAllCapRecords = async () => { throw new Error('No database'); };
	await timer.startTimer(client);
	await fire();
	assert.deepEqual([posts.length, reports.length, planned.length, store.records.size], [1, 2, 1, 1]);
	store.loadAllCapRecords = load;
	await fire();
	assert.deepEqual([posts.length, reports.length, store.records.size], [2, 2, 0]);
});

// A scene whose approval post is gone needs no award file, so it shows that the job for undecided choices runs, and before the days are cleared
test('expired choices are handled before old days are cleared', async (t) =>
{
	const { client, store, reports } = setUpBot(t);
	client.channels.fetch = async (id) => ({ id, send: async (post) => { reports.push(post); },
		messages: { fetch: async () => { throw Object.assign(new Error('Gone'), { code: 10008 }); } } });
	const at = NOON - LEDGER.DAYS_KEPT * DAY;
	const note = { awardId: 'A', pid: '1:Guard', ledger: 'scene', appliedMult: 0, prevMult: 0, forgiven: false, waiting: true, at };
	await store.saveCapRecord({ user: '1', char: 'Guard', rev: null, days: { [new Date(at).toISOString().slice(0, 10)]: { awards: [note] } } });
	await timer.startTimer(client);
	assert.equal(reports.length, 1);
	// A note from before the amount was kept
	assert.match(reports[0].embeds[0].description, /`Guard`.*amount unknown/);
	assert.equal(store.records.size, 0);
});

// bot.js only starts a timer with a name, and leaves out one with build set to false
test('the file has what bot.js needs', () =>
{
	assert.deepEqual([timer.name, typeof timer.startTimer, 'build' in timer], ['capReset', 'function', false]);
});
