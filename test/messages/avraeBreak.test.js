/// Tests for the scene breaks that Avrae posts (handlers/message/avraeBreakMsg.js): which are deleted, and when the players are told about /scene.
/// Discord and the databases are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChannelMeta = require('../../database/chanMetaSchema.js');
const TableMeta = require('../../database/tableSchema.js');
const handler = require('../../handlers/message/avraeBreakMsg.js');
const activity = require('../../handlers/message/channelActivityMsg.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');

const SCENE_BREAK = '``` ```', CHANNEL = '200000000000000001';
const AVRAE = { id: config.bots.avrae, bot: true };

///
/// Post a message in a channel, and let the handler do its work if the message is for it.
///   content, author   the message
///   channel           what is different about the channel, such as its name or id
///   isThread          whether it is in a thread. The channel's name is then the thread's
///   awardsExp         whether scenes in the channel earn exp
///   isTable           whether it is a table's thread
///   hasRoleplay       whether there is roleplay to award
///   error             what deleting the message fails with
/// → { handled, tracked, steps, debug }: whether it was for the handler, and for the one that tracks activity, what was done in order, and the posts in the debug channel
///
async function post(t, { content = SCENE_BREAK, author = AVRAE, channel = {}, isThread = false, awardsExp = true, isTable = false, hasRoleplay = true, error = null } = {})
{
	const steps = [], debug = [];
	t.mock.method(ChannelMeta, 'findOne', async () => ({ awardsExp }));
	t.mock.method(TableMeta, 'findOne', async () => (isTable ? {} : null));
	t.mock.method(MsgUtils, 'getRoleplayData', async () => { steps.push('read'); return hasRoleplay ? { start: 'https://example.com/start' } : null; });
	const place = { id: CHANNEL, name: '🗣 inn', parent: { id: '200000000000000002', name: '🗣 town' }, isThread: () => isThread, ...channel,
		send: async ({ embeds: [{ description }] }) => { steps.push(description); return { delete: async () => { steps.push('advice gone'); } }; } };
	const message = { author, content, channel: place, url: 'https://example.com/break', delete: async () => { if (error) throw error; steps.push('deleted'); } };
	const client = { channels: { fetch: async () => ({ send: async (one) => { debug.push(one); } }) } };
	const tracked = await activity.shouldHandle(client, message);
	const handled = await handler.shouldHandle(client, message);
	if (handled)
		await handler.handleCreate(client, message);
	return { handled, tracked, steps, debug };
}

// Deleted before the roleplay is read, which would otherwise stop at the break. The advice can't stay, or archiving wouldn't close the scene
test('Avrae\'s break is deleted, and the players are told about /scene for a minute', async (t) =>
{
	t.mock.timers.enable({ apis: ['setTimeout'] });
	for (const isThread of [false, true])
	{
		const { handled, tracked, steps } = await post(t, { isThread });
		assert.deepEqual([handled, tracked], [true, false]);
		assert.deepEqual([steps.slice(0, 2), steps.length], [['deleted', 'read'], 3]);
		assert.match(steps[2], /`\/scene`/);
		t.mock.timers.tick(59 * 1000);
		assert.equal(steps.length, 3);
		t.mock.timers.tick(2 * 1000);
		assert.equal(steps.at(-1), 'advice gone');
	}
});

// Such as a second break after /scene
test('without anything to award, the break is only deleted', async (t) =>
{
	assert.deepEqual((await post(t, { hasRoleplay: false })).steps, ['deleted', 'read']);
});

test('nobody is told about /scene while it is running', async (t) =>
{
	Mutex.lock(CHANNEL);
	t.after(() => Mutex.unlock(CHANNEL));
	assert.deepEqual((await post(t)).steps, ['deleted']);
});

/// What is different, and whether the message still counts as activity
const LEFT_ALONE = {
	'a break that someone typed': [{ author: { id: '1', bot: false } }, true],
	'another post by Avrae': [{ content: 'Corin attacks with a dagger!' }, true],
	'a longer post by Avrae with a line in it': [{ content: 'Corin\n------\nHP: 10' }, true],
	'the mark of a finished combat': [{ content: '```-----COMBAT ENDED-----```' }, true],
	'a break in a channel without exp': [{ awardsExp: false }, true],
	'a break in a table\'s thread': [{ isThread: true, isTable: true }, true],
	'a break in a duel\'s channel': [{ channel: { id: config.duelChannels[0].RP } }, true],
	'a break in a mechanics thread': [{ isThread: true, channel: { name: '⚙ inn' } }, false],
	'a break outside of roleplay': [{ channel: { name: 'chat' } }, false],
};
for (const [name, [changes, isTracked]] of Object.entries(LEFT_ALONE))
{
	test(`${name} is left alone`, async (t) =>
	{
		const { handled, tracked, steps } = await post(t, changes);
		assert.deepEqual([handled, tracked, steps], [false, isTracked, []]);
	});
}

// The bot may not be allowed to delete there. Then the break stays, so advice would only confuse
test('a break that can\'t be deleted is reported', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { steps, debug } = await post(t, { error: Object.assign(new Error('Missing Permissions'), { code: 50013 }) });
	assert.deepEqual([steps, debug.length], [[], 1]);
	assert.match(debug[0].embeds[0].description, /Missing Permissions/);
});

test('a break that is gone already is no fault', async (t) =>
{
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { steps, debug } = await post(t, { error: Object.assign(new Error('Unknown Message'), { code: 10008 }) });
	assert.deepEqual([steps.length, debug], [2, []]);
});

// DEV is on the same server
test('only the live bot has this handler', () =>
{
	assert.equal(handler.build, config.PRODUCTION);
});
