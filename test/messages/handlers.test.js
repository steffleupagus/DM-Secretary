/// Tests for running the message handlers: one that breaks must not stop the others, and the messages that used to break some of
/// them. No Discord or database.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const RPP = require('../../database/rppTrackerSchema.js');
const TupperLog = require('../../database/tupperSchema.js');
const menu = require('../../handlers/commands/menuProcessMessage.js');
const messageCreate = require('../../handlers/events/messageCreate.js');
const messageDelete = require('../../handlers/events/messageDelete.js');
const messageUpdate = require('../../handlers/events/messageUpdate.js');
const channelPing = require('../../handlers/message/channelPingMsg.js');
const roleplay = require('../../handlers/message/roleplayMsg.js');
const tupper = require('../../handlers/message/tupperMsg.js');
const Tupper = require('../../utilities/tupperUtils.js');
const verify = require('../../utilities/funcsVerify.js');

/// The two kinds of author a message can have: a person and a bot
const PERSON = { id: '1', bot: false }, BOT = { id: '2', bot: true };

/// A message with made-up content
const makeMessage = (changes = {}) => ({ id: '10', author: PERSON, content: 'Hello', url: 'https://example.com/10', ...changes });

///
/// A handler that keeps what it was called with.
///   breaks   'should' or 'handle': where it throws an error, if it does
/// → the handler, with `calls`: [its function, what it got after the client]
///
function makeHandler(name, { breaks = null, ...settings } = {})
{
	const calls = [];
	const keep = (action) => async (client, ...args) =>
	{
		calls.push([action, args]);
		if (breaks === 'handle')
			throw new Error('Broken');
	};
	const shouldHandle = async () =>
	{
		if (breaks === 'should')
			throw new Error('Broken');
		return true;
	};
	return { name, bot: true, user: true, menu: true, calls, shouldHandle, handleCreate: keep('Create'), handleUpdate: keep('Update'),
			 handleDelete: keep('Delete'), ...settings };
}

/// The client, as far as the events use it
const makeClient = (...messageHandlers) => ({ config: { prefix: '~', ...config }, messageHandlers });

/// Keeps what is written to the error log, instead of showing it. → the lines
function readLog(t)
{
	const lines = [];
	t.mock.method(console, 'error', (...line) => { lines.push(line); });
	return lines;
}

// ── Running them ────────────────────────────────────────────────────────

/// For all three events, whether the first handler breaks while it is asked or while it works: the second one still runs with the
/// right message, and the log says which one broke, on what and where
test('a handler that breaks doesn\'t stop the next one', async (t) => {
	const log = readLog(t);
	const message = makeMessage(), old = makeMessage({ content: 'Hi' });
	const events = { Create: [messageCreate, [message]], Update: [messageUpdate, [old, message]], Delete: [messageDelete, [message]] };
	for (const [name, [event, args]] of Object.entries(events))
		for (const breaks of ['should', 'handle'])
		{
			const next = makeHandler('next');
			await event.execute(makeClient(makeHandler('broken', { breaks }), next), ...args);
			assert.deepEqual(next.calls, [[name, args]], `${name}, ${breaks}`);
			assert.equal(log.at(-1)[0], `Message handler broken failed (${name}, https://example.com/10):`);
		}
	assert.equal(log.length, 6);
});

/// [the handler's settings, whether it gets messages by a person, by a bot, and by nobody known]
const AUTHORS = [
	[{ bot: false, user: false }, true,  false, true],
	[{ bot: true,  user: false }, false, true,  true],
	[{ bot: false, user: true },  true,  false, true],
	[{ bot: true,  user: true },  true,  true,  true],
	[{ build: false },            false, false, false],
];

/// Who wrote the message decides which handlers run, as before. The author isn't known for a deleted message that the bot
/// no longer has in memory
test('handlers only get messages by the authors they are for', async () => {
	for (const [settings, ...expected] of AUTHORS)
		for (const [i, author] of [PERSON, BOT, null].entries())
		{
			const handler = makeHandler('one', settings);
			await messageDelete.execute(makeClient(handler), makeMessage({ author }));
			assert.equal(handler.calls.length === 1, expected[i], `${JSON.stringify(settings)}, author ${i}`);
		}
});

/// A handler without a function for the event isn't even asked, so it can't break on it
test('a handler isn\'t asked about events it doesn\'t handle', async (t) => {
	const log = readLog(t);
	await messageDelete.execute(makeClient(makeHandler('creates', { breaks: 'should', handleDelete: undefined })), makeMessage());
	assert.deepEqual(log, []);
});

/// A message can arrive before the handlers are loaded
test('nothing happens before the handlers are loaded', async () => {
	await messageCreate.execute({ config: { prefix: '~' } }, makeMessage());
});

/// The "Process message" menu also carries on after a handler that breaks, and names it in its reply
test('the menu names a handler that breaks', async (t) => {
	readLog(t);
	const next = makeHandler('next'), message = makeMessage({ author: BOT }), replies = [];
	await menu.execute({
		user: PERSON, client: makeClient(makeHandler('broken', { breaks: 'handle' }), next), targetId: '10',
		channel: { messages: { fetch: async () => message } },
		reply: async ({ content }) => { replies.push(content); }, editReply: async ({ content }) => { replies.push(content); },
	});
	assert.equal(next.calls.length, 1);
	assert.ok(replies.at(-1).includes('Handler failed: broken\n'), replies.at(-1));
	assert.ok(replies.at(-1).endsWith('Matched Handler: next\n'), replies.at(-1));
});

/// What a handler returns is added to the reply, from its own function for the menu or else from handleCreate. Only text is: one handler
/// returns the reaction it added
test('the menu\'s reply says what each handler did', async () => {
	const message = makeMessage({ author: BOT }), replies = [];
	const handlers = [
		makeHandler('creates', { handleCreate: async () => 'Created' }),
		makeHandler('menu', { handleCreate: async () => 'Not this one', handleMenu: async () => 'From the menu' }),
		makeHandler('reacts', { handleCreate: async () => ({ emoji: '❓' }) }),
		makeHandler('silent'),
	];
	await menu.execute({
		user: PERSON, client: makeClient(...handlers), targetId: '10', channel: { messages: { fetch: async () => message } },
		reply: async ({ content }) => { replies.push(content); }, editReply: async ({ content }) => { replies.push(content); },
	});
	assert.deepEqual(replies.at(-1).split('\n').slice(1, -1), [
		'Matched Handler: creates', 'Created', 'Matched Handler: menu', 'From the menu', 'Matched Handler: reacts', 'Matched Handler: silent',
	]);
});

/// The menu's reply can't be updated once the moderator has dismissed it. The handlers still run, and the command doesn't fail
test('the menu runs the handlers even if its reply is gone', async (t) => {
	readLog(t);
	const handler = makeHandler('one'), message = makeMessage({ author: BOT });
	await menu.execute({
		user: PERSON, client: makeClient(handler), targetId: '10', channel: { messages: { fetch: async () => message } },
		reply: async () => {}, editReply: async () => { throw new Error('Unknown Message'); },
	});
	assert.equal(handler.calls.length, 1);
});

// ── "Process message" on a post by Tupper ───────────────────────────────

///
/// Set up a post by Tupper in an RP channel, and the channel with Tupper's logs. The databases are stand-ins.
///   logs      Tupper's log messages, oldest first: [{ id, post, text }]. post is the id of the post it is about
///   channel   the name of the channel the post is in
///   noAccess  whether the log channel can't be read
/// → { post, client, process, processLog, records, counted, searches }: the post and the client, two functions that use the menu on the
///   post or on the first log and give the reply, the recorded posts by id, what was added to the players' counts, and each search in
///   the log channel
///
function makeTupperPost(t, { logs = [], channel: name = '🗣 inn', noAccess = false } = {})
{
	const records = new Map(), counted = [], searches = [];
	t.mock.method(console, 'log', () => {});
	t.mock.method(TupperLog, 'findOne', async ({ mId }) => records.get(mId) ?? null);
	t.mock.method(TupperLog, 'findOneAndUpdate', async ({ mId }, data) => { records.set(mId, data); return data; });
	t.mock.method(RPP, 'findOneAndUpdate', async ({ user }, { $inc }) => { counted.push([user, $inc]); return null; });

	const channel = { id: '20', name, isThread: () => false };
	const guild = { members: { resolve: () => null }, channels: { resolve: (id) => (id === '20' ? channel : null) } };
	const post = makeMessage({ author: BOT, applicationId: config.bots.tupper, webhookId: '30', channel, guild });
	const logMessages = logs.map(({ id, post: about = '10', text = 'Hello' }) => makeMessage({
		id, guild, author: { id: config.bots.tupper, bot: true }, channel: { id: config.chan.tupperLog }, react: async () => {},
		embeds: [{ title: 'Alder', description: text, footer: { text: `Message ID ${about}` },
				   fields: [{ name: 'Registered by', value: '<@1>' }, { name: 'Channel', value: '<#20>' }] }],
	}));
	const logChannel = { messages: { fetch: async (search) =>
	{
		searches.push(search);
		if (noAccess)
			throw new Error('Missing Access');
		// As Discord does: the newest first
		return new Map(logMessages.toReversed().map(log => [log.id, log]));
	} } };
	const client = { ...makeClient(tupper), channels: { fetch: async (id) => (id === config.chan.tupperLog ? logChannel : null) } };

	// Use the menu on a message. → the last reply
	const run = async (message) =>
	{
		const replies = [];
		await menu.execute({
			user: PERSON, client, targetId: message.id, channel: { messages: { fetch: async () => message } },
			reply: async ({ content }) => { replies.push(content); }, editReply: async ({ content }) => { replies.push(content); },
		});
		return replies.at(-1);
	};
	return { post, client, process: () => run(post), processLog: () => run(logMessages[0]), records, counted, searches };
}

/// The first log is about another post. The post was edited later, so it has two logs, and the first of those counts
test('the menu records a post by Tupper from its log', async (t) => {
	const { process, records, counted, searches } = makeTupperPost(t, { logs: [
		{ id: '11', post: '9' }, { id: '12' }, { id: '13', text: 'Proxy Edited After:    Hello...' },
	] });
	assert.ok((await process()).endsWith('Matched Handler: tupperMsg\nRecorded for <@1>\n'));
	// One search, right after the post
	assert.deepEqual(searches, [{ limit: 100, cache: false, after: '10' }]);
	assert.deepEqual([...records.keys()], ['10']);
	assert.deepEqual([records.get('10').aId, records.get('10').len], ['1', 5]);
	assert.deepEqual(counted, [['1', { posts: 1, proxy: 1, chars: 5 }]]);
});

/// The second time, the post is already recorded. Nothing is added, and the log channel isn't searched again
test('the menu never counts a post by Tupper twice', async (t) => {
	const { process, counted, searches } = makeTupperPost(t, { logs: [{ id: '12' }] });
	await process();
	assert.ok((await process()).endsWith('Already recorded for <@1>\n'));
	assert.deepEqual([counted.length, searches.length], [1, 1]);
});

/// [what is special, the settings for makeTupperPost, the end of the reply]
const NOT_RECORDED = [
	['has no log', { logs: [{ id: '11', post: '9' }] }, 'Not recorded: Tupper\'s log message wasn\'t found\n'],
	['isn\'t in an RP channel', { logs: [{ id: '12' }], channel: 'ooc' }, 'Not recorded: this isn\'t an RP channel\n'],
	['has a log that can\'t be read', { logs: [{ id: '12' }], noAccess: true }, 'Handler failed: tupperMsg\n'],
];
for (const [what, settings, ending] of NOT_RECORDED)
{
	test(`the menu says so if a post by Tupper ${what}`, async (t) => {
		readLog(t);
		const { process, records, counted } = makeTupperPost(t, settings);
		const reply = await process();
		assert.ok(reply.endsWith(ending), reply);
		assert.deepEqual([records.size, counted], [0, []]);
	});
}

/// The menu on Tupper's log message needs no search. The reply says what was counted
test('the menu still records from the log message itself', async (t) => {
	const { processLog, records, counted, searches } = makeTupperPost(t, { logs: [{ id: '12' }] });
	assert.ok((await processLog()).endsWith('Matched Handler: tupperMsg\nCounted a post of 5 characters for <@1>\n'));
	assert.deepEqual([[...records.keys()], counted.length, searches.length], [['10'], 1, 0]);
});

/// Every new post by Tupper goes through the same handler. It must not search, as the log message often doesn't exist yet
test('a new post by Tupper isn\'t looked up', async (t) => {
	const { post, client, records, counted, searches } = makeTupperPost(t, { logs: [{ id: '12' }] });
	await messageCreate.execute(client, post);
	assert.deepEqual([records.size, counted, searches], [0, [], []]);
});

// ── Handlers that report a failure ──────────────────────────────────────

/// A roll check whose result can't be posted throws, so that the menu can name it as failed. A reaction that fails doesn't matter
test('a roll check that can\'t post its result fails', async (t) => {
	readLog(t);
	t.mock.method(console, 'log', () => {});
	const fail = async () => { throw new Error('Missing Access'); };
	const sent = [];
	// Six dice and their total. The hash is made up, so the roll is rejected
	const roll = (send) => makeMessage({
		embeds: [{ title: 'Alder rolled!', description: '<@1>\n`1` `2` `3` `4` `5` `6` `21`', footer: { text: '1X2X3' } }],
		guild: { id: '1' }, channel: { send }, react: fail,
	});
	await assert.rejects(verify.handleCreate(makeClient(), roll(fail)), /Missing Access/);
	await verify.handleCreate(makeClient(), roll(async (post) => { sent.push(post); }));
	assert.equal(sent.length, 1);
});

// ── Messages that used to break them ────────────────────────────────────

/// Edit a post of 5 characters into one of 8. `before` is null for a post the bot no longer has in memory, whose old text isn't
/// known. → how much is added to the player's character count
async function editPost(t, handler, before, changes = {})
{
	const updates = [];
	t.mock.method(RPP, 'findOneAndUpdate', async (query, update) => { updates.push(update); return null; });
	const message = makeMessage({ content: 'Hello...', channel: { id: '20' }, ...changes });
	await handler.handleUpdate(makeClient(), { ...message, content: before }, message);
	assert.equal(updates.length, 1);
	return updates[0].$inc.chars;
}

/// The count changes by the difference. If the old text isn't known, a player's own post changes nothing, and for Tupper's the
/// length stored from its log is used
test('editing a post never counts all of it again', async (t) => {
	assert.equal(await editPost(t, roleplay, 'Hello'), 3);
	assert.equal(await editPost(t, roleplay, null), 0);

	t.mock.method(Tupper, 'getTupperData', async () => ({ aId: '1', cId: '20', mId: '10', len: 5 }));
	const proxy = { author: BOT, applicationId: config.bots.tupper, webhookId: '30' };
	assert.equal(await editPost(t, tupper, 'Hello', proxy), 3);
	assert.equal(await editPost(t, tupper, null, proxy), 3);
});

/// Only Avrae's rolls in the roll and respec channels are checked, and only with a footer to check them against
test('a roll without a footer isn\'t checked', () => {
	const isRoll = (changes, footer) => verify.shouldHandle(makeClient(), makeMessage({ author: { id: config.bots.avrae, bot: true },
		channel: { id: config.chan.roll }, embeds: [{ title: 'Alder rolled!', footer }], ...changes }));
	assert.equal(isRoll({}, { text: '1X2X3' }), true);
	assert.equal(isRoll({}, null), false);
	assert.equal(isRoll({ channel: { id: '20' } }, null), false);
	assert.equal(isRoll({ author: BOT }, { text: '1X2X3' }), false);
});

/// A link to a channel that can't be found is skipped, and the notice still lists the other one, which players can't see
test('a link to an unknown channel is skipped', async () => {
	const sent = [];
	const hidden = { id: '40', name: 'hidden', permissionsFor: () => ({ has: () => false }) };
	// Discord's collections are Maps with more functions. The handler uses these two
	const mentions = new Map();
	mentions.filter = (test) => ({ map: (change) => [...mentions.values()].filter(test).map(change) });
	const link = (id) => `https://discord.com/channels/1/${id}`;
	const message = makeMessage({
		content: `${link('39')} ${link('40')}`, mentions: { channels: mentions },
		guild: { channels: { fetch: async (id) => { if (id !== '40') throw new Error('Unknown Channel'); return hidden; } } },
		channel: { send: async (post) => { sent.push(post); } },
	});
	await channelPing.handleCreate({ commands: new Map() }, message);
	assert.equal(sent.length, 1);
	assert.ok(sent[0].embeds[0].data.footer.text.endsWith('\nhidden'));
});
