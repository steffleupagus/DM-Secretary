/// pipeline.js tests (stage 1f): a whole run on the dummy type, and what happens when something goes wrong.
/// No Discord connection: the channels, messages and command interaction are stand-ins that record what they are sent.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config pipeline.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { TEXT } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { close, STAGES } = require('../../utilities/awards/pipeline.js');
const { report } = require('../../utilities/awards/report.js');
const record = require('../../utilities/awards/record.js');
const types = require('../../utilities/awards/types/index.js');
const echo = require('../../utilities/awards/types/_echo.js');
const Mutex = require('../../utilities/mutexUtils.js');
const { memoryStore } = require('./helpers/ledgerHelpers.js');

const USER = '100000000000000001', SCENE = '200000000000000001';
const DEBUG = config.debug.scene;
const DM = config.DEV ? config.debug.dmPing : config.chan.dmPing;

// _echo is registered only in DEV, so register it under another name that works in both modes
types.register('test', echo);

// ── Stand-ins ───────────────────────────────────────────────────────────

let nextId = 300000000000000000n;

/// A channel that keeps every message sent to it. `messages` hold their payload, edits, and whether they were deleted.
function makeChannel(id)
{
	const channel = {
		id, messages: [],
		async send(payload)
		{
			const message = {
				id: String(nextId++), channelId: id, payload, edits: [], deleted: false,
				edit: async (p) => { message.edits.push(p); return message; },
				delete: async () => { message.deleted = true; },
			};
			channel.messages.push(message);
			return message;
		},
	};
	return channel;
}

///
/// Everything a run needs: a command used in SCENE, a client that can fetch the DM and debug channels, an in-memory
/// ledger, a separate lock table, and an `ask` that answers the confirmation.
///
function setup({ answer = true, pairs = [] } = {})
{
	const channels = new Map([SCENE, DEBUG, DM].map(id => [id, makeChannel(id)]));
	const client = { channels: { fetch: async (id) => { if (!channels.has(id)) throw new Error('Unknown Channel'); return channels.get(id); } } };
	// The command's own reply and follow-ups
	const replies = [], followUps = makeChannel(SCENE);
	const interaction = { user: { id: USER }, channel: channels.get(SCENE), client,
						  editReply: async (p) => { replies.push(p); }, followUp: (p) => followUps.send(p) };
	const asked = [];
	const deps = {
		ledger: createLedger({ store: memoryStore() }),
		mutex: new Mutex.constructor(),
		getPairs: async () => pairs,
		ask: async (message, users) => { asked.push(users); return answer; },
	};
	return { channels, client, interaction, replies, followUps, asked, deps, scene: channels.get(SCENE), debug: channels.get(DEBUG), dm: channels.get(DM) };
}

/// The award.json in a sent or edited payload
const savedAward = (payload) => record.parse(JSON.parse(payload.files[0].attachment.toString()));

/// Hide the expected error output of a failing run
const quiet = (t) => t.mock.method(console, 'error', () => {});

// ── A run that works ────────────────────────────────────────────────────

test('a dry run goes through every stage and shows a readable trace', async () => {
	const s = setup();
	const result = await close('test', { interaction: s.interaction, dryRun: true }, s.deps);
	assert.equal(result.ok, true);
	assert.deepEqual(result.trace.map(t => t.stage), STAGES);
	// The DM post went to the debug channel with its data, and the ~ keeps it from pinging anyone
	const [post] = s.debug.messages;
	assert.equal(post.payload.content, `<~&${config.role.Helper}> <~&${config.role.Staff}>`);
	assert.deepEqual(record.check(savedAward(post.payload)), []);
	// Test awards only have working buttons in DEV, where nothing they do is real
	assert.equal(post.payload.components.length > 0, config.DEV);
	// The final save has the message's own id. The trace is for the reply and error reports only.
	const final = savedAward(post.edits[0]);
	assert.deepEqual([final.id, final.messages.dm.id, final.status], [post.id, post.id, 'pending']);
	assert.equal(final.trace, undefined);
	// The session's channel is untouched, and the reply lists every stage
	assert.equal(s.scene.messages.length, 0);
	for (const key of STAGES)
		assert.ok(s.replies.at(-1).content.includes(key), key);
	// Every lock was released
	assert.ok(Object.values(s.deps.mutex.mutex).every(locked => !locked));
});

test('a real run posts to the DMs and the players, then closes the channel', async () => {
	const s = setup();
	const closed = [];
	types.register('closing', { ...echo, closeSource: (ctx, source) => closed.push(source.channel.id) });
	const { award } = await close('closing', { interaction: s.interaction }, s.deps);
	const [post] = s.dm.messages;
	// Helpers and Staff are pinged. In DEV the text is the same, but with a ~ so that nobody is.
	const mark = config.DEV ? '~' : '@';
	assert.equal(post.payload.content, `<${mark}&${config.role.Helper}> <${mark}&${config.role.Staff}>`);
	// The summary is in the session's channel, and its id is saved with the award
	assert.equal(s.scene.messages.length, 1);
	assert.deepEqual(savedAward(post.edits[0]).messages.player, [{ channel: SCENE, id: s.scene.messages[0].id }]);
	assert.deepEqual(closed, [SCENE]);
	assert.equal(s.replies.at(-1).content, TEXT.INSTRUCT.SENT);
	// The person who closed it took part, so they aren't flagged as an outsider
	assert.equal(award.closure.involved, true);
	assert.ok(!award.issues.some(i => i.code === 'CLOSE.UNINVOLVED'));
});

test('DMs see projected caps, but the saved award has none', async () => {
	const s = setup();
	await close('test', { interaction: s.interaction }, s.deps);
	const { embeds, files } = s.dm.messages[0].payload;
	assert.ok(embeds[0].fields.some(f => f.value.includes('Projected: ')));
	// The real split is made on approval; saving the projection would look like it already happened
	assert.ok(savedAward({ files }).participants.every(p => p.cap === null));
	assert.deepEqual(await s.deps.ledger.pendingOn(savedAward({ files }).dayKey), [], 'nothing reached the ledger');
});

test('players are asked once each, and the question is removed afterwards', async () => {
	const s = setup();
	await close('test', { interaction: s.interaction }, s.deps);
	// All three characters belong to the same player
	assert.deepEqual(s.asked, [[USER]]);
	assert.ok(s.followUps.messages.length > 0 && s.followUps.messages.every(m => m.deleted));
});

test('an automatic close asks nobody and is marked as auto-closed', async () => {
	const s = setup();
	// No interaction at all, as when a thread is archived. The dummy type needs a user for its characters.
	const { ok, award } = await close('test', { channel: s.scene, client: s.client, by: USER }, s.deps);
	assert.equal(ok, true);
	assert.equal(award.closure.mode, 'archive');
	assert.deepEqual(s.asked, []);
	assert.ok(award.issues.some(i => i.code === 'CLOSE.AUTO'));
});

test('a large award uses several messages, with the data only on the last', async () => {
	const s = setup();
	const { award, message } = await close('test', { interaction: s.interaction, args: { characters: 60 } }, s.deps);
	const posts = s.dm.messages;
	assert.ok(posts.length > 1);
	assert.deepEqual(posts.map(p => !!p.payload.files), posts.map((_, i) => i === posts.length - 1));
	assert.equal(message, posts.at(-1));
	// The earlier pages are remembered, so they can be updated or deleted later
	assert.deepEqual(award.messages.pages.map(p => p.id), posts.slice(0, -1).map(p => p.id));
});

// ── Paired channels ─────────────────────────────────────────────────────

test('paired channels become one award; an unusable pair is noted', async () => {
	const pair = makeChannel('200000000000000002'), bad = makeChannel('200000000000000003');
	// The session's own channel is listed again, which must not count it twice
	const s = setup({ pairs: [pair, makeChannel(SCENE), bad] });
	types.register('picky', { ...echo, resolveSource: (ctx, channel) => { if (channel === bad) throw new Error('No access'); } });
	const { ok, award } = await close('picky', { interaction: s.interaction }, s.deps);
	assert.equal(ok, true);
	assert.deepEqual(award.sources.map(x => x.channel), [SCENE, pair.id]);
	assert.equal(award.split, true);
	assert.deepEqual(award.issues.filter(i => i.code.startsWith('SOURCE.')),
					 [{ code: 'SOURCE.PAIR_MISSING', data: { channel: bad.id } }, { code: 'SOURCE.SPLIT', data: { count: 2 } }]);
	// Both channels get the summary
	assert.deepEqual([s.scene.messages.length, pair.messages.length], [1, 1]);
});

// ── When something goes wrong ───────────────────────────────────────────

test('a player saying no cancels: nothing is posted and the channel is unlocked', async () => {
	const s = setup({ answer: false });
	const { ok, error } = await close('test', { interaction: s.interaction }, s.deps);
	assert.equal(ok, false);
	assert.equal(error.code, 'DECLINED');
	// They are told how to fix their level
	assert.ok(s.replies.at(-1).content.includes('!xp'));
	assert.ok(s.followUps.messages.every(m => m.deleted));
	// A cancel isn't an error, so there is no debug report either
	assert.deepEqual([s.dm.messages.length, s.debug.messages.length, s.scene.messages.length], [0, 0, 0]);
	assert.equal(s.deps.mutex.test(SCENE), false);
});

test('closing a session that is already being closed is refused, and the first run carries on', async () => {
	const s = setup();
	// Start the second run while the first waits for its players
	let second;
	const ask = async () => { second = await close('test', { interaction: s.interaction }, s.deps); return true; };
	const first = await close('test', { interaction: s.interaction }, { ...s.deps, ask });
	assert.equal(second.error.code, 'LOCKED');
	assert.equal(first.ok, true);
	assert.equal(s.dm.messages.length, 1);
	// The refused run didn't release the first one's lock early, and the first released it at the end
	assert.equal(s.deps.mutex.test(SCENE), false);
});

test('an error is reported with the award and trace, and unlocks', async (t) => {
	quiet(t);
	const s = setup();
	const { ok } = await close('test', { interaction: s.interaction, debug: { failAt: 'CALCULATE' } }, s.deps);
	assert.equal(ok, false);
	// The user gets the general text, not the details
	assert.equal(s.replies.at(-1).content, TEXT.ERROR.UNKNOWN);
	const [{ payload }] = s.debug.messages;
	assert.equal(payload.embeds[0].fields.find(f => f.name === 'Stage').value, 'CALCULATE');
	assert.ok(payload.embeds[0].description.includes('Test failure in CALCULATE'));
	assert.equal(savedAward(payload).participants.length, 3);
	// The report names people without pinging them
	assert.deepEqual(payload.allowedMentions, { parse: [] });
	assert.equal(s.dm.messages.length, 0);
	assert.equal(s.deps.mutex.test(SCENE), false);
});

test('a problem after the DM post is reported, but the award stands', async (t) => {
	quiet(t);
	const s = setup();
	// The summary can't be posted in the session's channel
	s.scene.send = async () => { throw new Error('Missing Access'); };
	const { ok, trace } = await close('test', { interaction: s.interaction }, s.deps);
	assert.equal(ok, true);
	assert.equal(trace.find(x => x.stage === 'POST_PLAYER').note, 'failed: UNKNOWN');
	// The later stage still ran, staff got the report, and the user isn't told to try again
	assert.equal(trace.at(-1).stage, 'CLOSE');
	assert.equal(s.debug.messages.length, 1);
	assert.equal(s.replies.at(-1).content, TEXT.INSTRUCT.SENT);
});

test('if the last DM page fails, the earlier ones are removed', async (t) => {
	quiet(t);
	const s = setup();
	const send = s.dm.send;
	// Only the last page carries a file
	s.dm.send = async (payload) => { if (payload.files) throw new Error('Too large'); return send(payload); };
	const { ok } = await close('test', { interaction: s.interaction, args: { characters: 60 } }, s.deps);
	assert.equal(ok, false);
	assert.ok(s.dm.messages.length > 0 && s.dm.messages.every(m => m.deleted));
});

test('bad data from a type never reaches the DMs', async (t) => {
	quiet(t);
	const s = setup();
	types.register('broken', { ...echo, calculate: (award) => { award.participants[0].mult = NaN; } });
	const { error } = await close('broken', { interaction: s.interaction }, s.deps);
	assert.equal(error.code, 'RECORD_INVALID');
	assert.equal(s.dm.messages.length, 0);
});

test('stop_at cancels before the stage', async () => {
	const s = setup();
	const { error, trace } = await close('test', { interaction: s.interaction, debug: { stopAt: 'GATHER' } }, s.deps);
	assert.equal(error.code, 'DEBUG_STOP');
	assert.equal(trace.at(-1).note, 'stopped: DEBUG_STOP');
	assert.equal(s.deps.mutex.test(SCENE), false);
});

test('report never throws, even if the debug channel is gone', async (t) => {
	quiet(t);
	const client = { channels: { fetch: async () => { throw new Error('Unknown Channel'); } } };
	const error = await report({ type: 'scene', client }, new Error('boom'));
	assert.equal(error.code, 'UNKNOWN');
});

// ── Registry ────────────────────────────────────────────────────────────

test('register refuses an incomplete or mistyped definition', () => {
	assert.throws(() => types.register('x', { ...echo, gather: undefined }), /missing gather/);
	assert.throws(() => types.register('x', { ...echo, type: 'raid' }), /unknown award type/);
	assert.throws(() => types.get('nope'), TypeError);
});
