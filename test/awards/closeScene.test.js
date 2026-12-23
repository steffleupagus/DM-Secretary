/// Tests for closing a scene automatically, as when its thread is archived: what is posted for the DMs and in the thread, and in
/// which order. Discord, the databases and the roleplay are stand-ins. The code that recognizes characters is the live one.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002';
const THREAD = '200000000000000001', PARENT = '200000000000000002';
const SCENE_BREAK = '``` ```';
/// The characters that have a level on record
const CHARACTERS = [{ name: 'Alder', user: ALDER, level: 5 }, { name: 'Corin Vale', user: CORIN, level: 6 }];

// The scene code sets up the RPP service and reads every character when it loads, so both are replaced first. The made-up key
// also makes sure that no test can reach anyone's real balance
process.env.UBTOKEN = 'test';
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => CHARACTERS;

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChannelMeta = require('../../database/chanMetaSchema.js');
const CharUtils = require('../../utilities/charUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const command = require('../../handlers/commands/cmd_EndScene.js');
const menu = require('../../handlers/commands/menuEndSceneAuto.js');

const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;

///
/// Make the roleplay of a scene, in the shape that getRoleplayData gives it: a list of names, and each player's posts by name.
///   names   who posted: [{ name, user, length, date }]
///
function makeRoleplay(names)
{
	const roleplay = { 0: { char: {} }, tupperMap: {}, start: 'https://example.com/start' };
	names.forEach(({ name, user, length = 5000, date = '2026-01-01' }) =>
	{
		roleplay[0].char[name] = { uId: user, t: true };
		roleplay[user] ??= { char: {} };
		roleplay[user].char[name] = { length, posts: 10, t: true, chan: [THREAD], dates: { [date]: { length, posts: 10 } } };
	});
	return roleplay;
}

///
/// Close a scene automatically, and collect what was posted.
///   names       who posted, as for makeRoleplay
///   characters  the characters that have a level on record
///   owners      the players the channel belongs to
///   force       whether to close it even if the channel belongs to a player
///   noSummary   whether the thread refuses the summary
///   shadow      whether the scene is compared with the new code afterwards: true, false, or 'fails' if the debug channel can't be reached
/// → { dm, thread, debug, error }: the posts in the DMs' channel, in the thread and in the debug channel, in the order they arrived, and
///   the error it ended with
///
async function closeScene(t, { names, characters = CHARACTERS, owners = [], force = false, noSummary = false, shadow = false })
{
	const dm = [], thread = [], debug = [];
	const dmChannel = { send: async (post) => { dm.push(post); return { edit: async () => {} }; } };
	const guild = { channels: { resolve: (id) => (id === DM_PING ? dmChannel : null) } };
	const channel =
	{
		id: THREAD, name: 'A quiet inn', guild, parent: { id: PARENT }, isThread: () => true, toString: () => `<#${THREAD}>`,
		send: async (post) =>
		{
			if (noSummary && post.embeds)
				throw new Error('No summary');
			// A summary takes longer to arrive than a scene break, so a break that doesn't wait for it comes first
			if (post.embeds)
				await new Promise(resolve => setTimeout(resolve, 5));
			thread.push(post);
		},
	};

	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(ChannelMeta, 'findOne', async () => ({ userOwner: owners }));
	t.mock.method(MsgUtils, 'getRoleplayData', async () => makeRoleplay(names));
	CharUtils.charCache = characters;
	config.FEATURES.AWARDS.SCENE = shadow ? 'shadow' : 'off';
	const channels = { fetch: async () =>
	{
		// The comparison may only start once the scene is closed
		assert.equal(thread.at(-1), SCENE_BREAK);
		if (shadow === 'fails')
			throw new Error('No debug channel');
		return { send: async (post) => { debug.push(post); } };
	} };

	let error = null;
	try { await command.autoClose({ channel, guild, client: { commands: new Map(), channels } }, force); }
	catch (err) { error = err; }
	return { dm, thread, debug, error };
}

/// The fields of every embed in a list of posts, as [{ name, value }]
const fieldsOf = (posts) => posts.flatMap(post => post.embeds ?? []).flatMap(embed => embed.data.fields ?? []);

/// Alder, and Corin Vale under a short name and the full one, on two days
const TWO_NAMES = [
	{ name: 'Alder', user: ALDER },
	{ name: 'Corin', user: CORIN },
	{ name: 'Corin Vale', user: CORIN, date: '2026-01-02' },
];

// The two names are merged for the DMs and for the players, and the thread gets its break
test('a character under two names is closed as one', async (t) =>
{
	const { dm, thread, error } = await closeScene(t, { names: TWO_NAMES });
	assert.equal(error, null);

	// One post for the DMs, with Corin Vale's two names, days and lengths added up
	assert.equal(dm.length, 1);
	const corin = fieldsOf(dm).filter(field => field.name.startsWith('Corin'));
	assert.equal(corin.length, 1);
	assert.equal(corin[0].name, 'Corin Vale (6)');
	assert.match(corin[0].value, /RP as `Corin`,`Corin Vale`/);
	assert.match(corin[0].value, /\*\*Days:\*\* `2` \| \*\*Posts:\*\* `20` \| \*\*Length:\*\* `10000`/);

	// One summary with each character once, the highest level first, and then the break
	assert.equal(thread.length, 2);
	assert.deepEqual(fieldsOf(thread).map(field => field.name), ['Corin Vale (6)', 'Alder (5)']);
	assert.equal(thread[1], SCENE_BREAK);
});

// Nothing to merge: the usual case, which already worked
test('a scene where everyone used one name is closed', async (t) =>
{
	const { dm, thread, error } = await closeScene(t, { names: [{ name: 'Alder', user: ALDER }, { name: 'Corin Vale', user: CORIN }] });
	assert.equal(error, null);
	assert.equal(dm.length, 1);
	assert.deepEqual(fieldsOf(thread).map(field => field.name), ['Corin Vale (6)', 'Alder (5)']);
	assert.equal(thread.at(-1), SCENE_BREAK);
});

// 30 characters don't fit in one embed, so the summary is more than one post
test('the scene break comes after every post of a long summary', async (t) =>
{
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: `Guest ${i + 1}`, user: ALDER, level: 5 }));
	const { thread, error } = await closeScene(t, { names: characters, characters });
	assert.equal(error, null);
	assert.ok(thread.length > 2, 'The summary should take more than one post');
	assert.equal(fieldsOf(thread).length, 30);
	assert.equal(thread.filter(post => post === SCENE_BREAK).length, 1);
	assert.equal(thread.at(-1), SCENE_BREAK);
});

// The DMs already have their post by then, so without a break the same RP could be awarded again. The error is still passed on
test('a summary that fails still leaves a scene break', async (t) =>
{
	const { dm, thread, error } = await closeScene(t, { names: TWO_NAMES, noSummary: true });
	assert.equal(error?.message, 'No summary');
	assert.equal(dm.length, 1);
	assert.deepEqual(thread, [SCENE_BREAK]);
});

// Only channels without an owner are closed automatically
test('a channel that belongs to a player is left alone', async (t) =>
{
	const { dm, thread, error } = await closeScene(t, { names: TWO_NAMES, owners: [ALDER] });
	assert.equal(error, null);
	assert.deepEqual([dm, thread], [[], []]);
});

// As the DEV menu command does, so that it can be tried in any channel
test('a forced close also works in a channel that belongs to a player', async (t) =>
{
	const { dm, thread, error } = await closeScene(t, { names: TWO_NAMES, owners: [ALDER], force: true });
	assert.equal(error, null);
	assert.equal(dm.length, 1);
	assert.equal(thread.at(-1), SCENE_BREAK);
});

// Making the DMs' post changes the list of characters, so this also shows that the comparison got its own copy
test('an auto-closed scene is compared with the new code', async (t) =>
{
	const { debug, error } = await closeScene(t, { names: TWO_NAMES, shadow: true });
	assert.equal(error, null);
	assert.equal(debug.length, 1);
	assert.equal(debug[0].embeds[0].title, 'Scene shadow: no differences');
	assert.match(debug[0].embeds[0].description, /\*\*Corin Vale\*\* \(6\)/);
});

test('no comparison is made when the setting is off', async (t) =>
{
	const { debug, thread } = await closeScene(t, { names: TWO_NAMES });
	assert.deepEqual(debug, []);
	assert.equal(thread.at(-1), SCENE_BREAK);
});

// Neither the comparison nor the report about it can be posted. Closing doesn't notice
test('a comparison that fails leaves the scene closed', async (t) =>
{
	const log = t.mock.method(console, 'error', () => {});
	const { dm, thread, error } = await closeScene(t, { names: TWO_NAMES, shadow: 'fails' });
	assert.equal(error, null);
	assert.equal(dm.length, 1);
	assert.equal(thread.at(-1), SCENE_BREAK);
	assert.ok(log.mock.callCount() > 0, 'The fault should be logged');
});

// "Conclude Scene (Auto)", the menu command for trying this in DEV. Closing needs the message, not its channel. The steps are kept in
// order: Discord wants an answer before the closing starts
test('the DEV menu command forces a close, and answers privately', async () =>
{
	const message = { id: '300000000000000001' }, steps = [];
	const scene = { autoClose: async (...given) => { steps.push(given); } };
	await menu.execute({
		targetId: message.id,
		channel: { messages: { fetch: async (id) => (id === message.id ? message : null) } },
		client: { commands: new Map([[`scene${config.DEV ? 'dev' : ''}`, scene]]) },
		deferReply: async ({ ephemeral }) => { steps.push(ephemeral ? 'private' : 'public'); },
		editReply: async ({ content }) => { steps.push(content); },
	});
	assert.deepEqual(steps, ['private', [message, true], 'Scene closed.']);
});
