/// Tests for closing a scene that is spread over two paired channels: both are read, closed and awarded as one. Discord, the databases and the
/// answers are stand-ins. The code that reads the messages is the live one, unlike in sceneCommand.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002', STAFF = '100000000000000009';
const INN = '200000000000000001', CELLAR = '200000000000000002';
const SCENE_BREAK = '``` ```';
const CHARACTERS = [{ name: 'Alder', user: ALDER, level: 5 }, { name: 'Corin', user: CORIN, level: 6 },
	{ name: 'Stranger', user: ALDER, level: 7 }, { name: 'Stranger', user: CORIN, level: 8 }];
const PLAYERS = { Alder: ALDER, Corin: CORIN };

// The scene code sets up the RPP service and reads every character when it loads, so both are replaced first. The made-up key
// also makes sure that no test can reach anyone's real balance
process.env.UBTOKEN = 'test';
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => CHARACTERS;

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const TupperLog = require('../../database/tupperSchema.js');
const Activity = require('../../utilities/activityUtils.js');
const ChanUtils = require('../../utilities/channelUtils.js');
const CharUtils = require('../../utilities/charUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const Questions = require('../../utilities/awards/closingPrompts.js');
const command = require('../../handlers/commands/cmd_EndScene.js');
const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;

/// Messages by id, newest first, as Discord gives them
class Found extends Map
{
	first() { return [...this.values()][0]; }
	last() { return [...this.values()].at(-1); }
}

///
/// A server with the inn and the cellar, which are paired.
///   written   what was written in both, oldest first: [[channel, who]], where who is 'Alder', 'Corin', 'short' for a message by Alder that is too short to
///             count, or 'break' for a scene break.
///             For a post through Tupper it is { as, by }: the name, and the player, or null if the post was never recorded. None has a picture
///   fails     a channel that takes no scene break
///   missing   a channel whose messages can't be read
///   noExp     a channel whose scenes don't award exp
/// → { close, channels, messages, dm, debug, asked }: asked has the names that there was a question about, which is always answered with Skip.
///   close(channel, { message, choice }) runs the command there, or the message menu on a message, and gives
///   { title, text, error, pings }, about its last reply. Each channel has its posts, which are its new messages
///
function makeServer(t, { written, fails = null, missing = null, noExp = null })
{
	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	t.mock.method(ChanUtils, 'isDuelRPChannel', () => false);
	t.mock.method(ChanUtils, 'isRoleplayChannel', () => true);
	t.mock.method(ChanUtils, 'isRoleplayThread', () => false);
	t.mock.method(ChanUtils, 'isRPExpEligible', async ({ id }) => id !== noExp);
	t.mock.method(Prompt, 'confirmDialog', async () => true);
	t.mock.method(Prompt, 'collectAllInteractions', async () => 'skip');
	t.mock.method(Activity, 'updateActivity', async () => {});
	CharUtils.charCache = CHARACTERS;
	t.mock.method(TupperLog, 'find', async ({ mId }) => records.filter(record => mId.$in.includes(record.mId)));
	const pairs = config.pairChannels;
	config.pairChannels = [{ NAME: 'Inn and Cellar', CHANNELS: [INN, CELLAR] }];
	t.after(() => { config.pairChannels = pairs; });

	const dm = [], debug = [], messages = [], records = [], asked = [], channels = {};
	/// Put a post in a list, which it leaves again when it is deleted
	const post = (list, view, url) => { list.push(view); return { url, delete: async () => { list.splice(list.indexOf(view), 1); } }; };
	const dmChannel = { send: async (view) => post(dm, view, `https://example.com/dm/${dm.length + 1}`) };
	const guild = { members: { fetch: async () => { throw new Error('Offline'); } },
					channels: { resolve: (id) => (id === DM_PING ? dmChannel : null), fetch: async (id) => channels[id] } };
	for (const id of [INN, CELLAR])
	{
		const posts = [];
		const fetchMessages = async ({ limit, before, after }) =>
		{
			if (missing === id)
				throw new Error('Missing Access');
			const own = messages.filter(one => one.channel.id === id && (!before || one.id < before) && (!after || one.id > after));
			const list = after ? own.slice(0, limit) : own.slice(-limit);
			return new Found(list.toReversed().map(one => [one.id, one]));
		};
		channels[id] = { id, name: id === INN ? 'inn' : 'cellar', guild, posts, isThread: () => false, toString: () => `<#${id}>`, messages: { fetch: fetchMessages },
			send: async (view) =>
			{
				if (fails === id && view === SCENE_BREAK)
					throw new Error('No break');
				return post(posts, view);
			} };
	}
	written.forEach(([channel, who], i) =>
	{
		const id = String(900000000000000000n + BigInt(i)), name = who.as ?? (PLAYERS[who] ? who : 'Alder');
		if (who.by)
			records.push({ mId: id, aId: who.by });
		const content = who === 'break' ? SCENE_BREAK : who === 'short' ? 'Alder nods.' : 'They tell a long story about the sea. '.repeat(20);
		messages.push({ id, content, channel: channels[channel], guild, url: `https://example.com/${channel}/${id}`, createdAt: new Date(2026, 0, 1), embeds: [],
						...(who.as ? { author: { id: '300', username: name, avatar: null, bot: true }, webhookId: '300', applicationId: config.bots.tupper, member: null }
								   : { author: { id: PLAYERS[name], username: name, bot: false }, member: { nickname: name } }) });
	});

	const close = async (channel, { message = null, choice = 'official' } = {}) =>
	{
		let reply = {}, error = null, pings = '';
		// A question has a menu or buttons. Nobody answers the one about who a player is
		const noteQuestion = (view) => written.forEach(([, { as }]) => { if (as && view.components?.length && JSON.stringify(view.embeds).includes(as) && !asked.includes(as)) asked.push(as); });
		t.mock.method(Questions, 'askCloseType', async () => choice);
		const interaction = {
			id: '500', guild, channel: channels[channel], user: { id: message ? STAFF : ALDER }, options: { getBoolean: () => false },
			client: { commands: new Map(), channels: { fetch: async () => ({ send: async (view) => { debug.push(view); } }) } },
			isContextMenuCommand: () => Boolean(message),
			deferReply: async ({ flags }) => { interaction.ephemeral = Boolean(flags); },
			editReply: async (view) => { noteQuestion(view); pings ||= view.embeds ? view.content : ''; reply = { ...reply, ...view }; return { ...reply, awaitMessageComponent: async () => { throw new Error('No answer'); } }; },
			followUp: async () => ({ delete: async () => {} }),
		};
		try { await command.execute(interaction, message); }
		catch (thrown) { error = thrown; }
		const embed = reply.embeds?.[0]?.data;
		return { title: embed?.title ?? null, text: embed?.description, fields: embed?.fields, error, pings };
	};
	t.after(() => assert.ok([INN, CELLAR].every(id => !Mutex.test(id)), 'No channel should stay locked'));
	return { close, channels, messages, dm, debug, asked };
}

/// The fields of the DMs' post, by name
const fieldsOf = ({ embeds: [{ data }] }) => Object.fromEntries(data.fields.map(({ name, value }) => [name, value]));
/// The award in the DMs' post
const awardOf = ({ files: [file] }) => JSON.parse(file.attachment.toString());
/// The codes of its warnings and notes
const issuesOf = (post) => (awardOf(post).issues ?? []).map(({ code }) => code);
/// What was posted in a channel: the title of an embed, or the text
const postsOf = ({ posts }) => posts.map(post => post.embeds?.[0].data.title ?? post);
const SUMMARY = `${config.emoji.xp} Scene Complete`, AUTO_SUMMARY = `${config.emoji.xp} Scene Auto-Closed`;

/// An earlier scene in both, then one with Alder in both and Corin in the cellar only
const SPLIT = [[INN, 'Corin'], [CELLAR, 'Alder'], [CELLAR, 'break'], [INN, 'break'], [INN, 'Alder'], [CELLAR, 'Corin'], [INN, 'Alder'], [CELLAR, 'Alder'], [CELLAR, 'Corin']];

// Whichever channel it is, the other one is closed like an archived thread, with its own summary
for (const [name, here, there] of [['the inn', INN, CELLAR], ['the cellar', CELLAR, INN]])
{
	test(`a scene in two channels is closed in both, and awarded as one, from ${name}`, async (t) =>
	{
		const { close, channels, dm, debug } = makeServer(t, { written: SPLIT });
		const { title, fields, error, pings } = await close(here);
		assert.deepEqual([error, debug, title], [null, [], SUMMARY]);
		assert.deepEqual([postsOf(channels[here]), postsOf(channels[there])], [[SCENE_BREAK], [AUTO_SUMMARY, SCENE_BREAK]]);
		assert.match(channels[there].posts[0].embeds[0].data.footer.text, /automatically closed/);

		// Each channel only shows who wrote in it, and nothing about the other. Only the players who can see the question are asked
		const shown = { [INN]: ['Alder (5)'], [CELLAR]: ['Corin (6)', 'Alder (5)'] };
		assert.deepEqual([fields, channels[there].posts[0].embeds[0].data.fields].map(list => list.map(field => field.name)), [shown[here], shown[there]]);
		assert.deepEqual([ALDER, CORIN].map(id => pings.includes(id)), [true, here === CELLAR]);

		// Alder has the posts of both channels in one entry. Corin wrote only in the cellar
		assert.equal(dm.length, 1);
		const post = fieldsOf(dm[0]), award = awardOf(dm[0]);
		assert.match(post['Alder (5)'], /\*\*Posts:\*\* `3`/);
		assert.match(post['Corin (6)'], /\*\*Posts:\*\* `2`/);
		assert.equal(award.participants.length, 2);

		// Both scenes start at their last break
		const starts = { [INN]: '900000000000000003', [CELLAR]: '900000000000000002' };
		assert.deepEqual(award.sources, [here, there].map(channel => ({ channel, start: starts[channel] })));
		assert.ok([here, there].every(channel => post.Scene.includes(`<#${channel}> [Start](https://example.com/${channel}/${starts[channel]})`)));
		assert.deepEqual(issuesOf(dm[0]), ['SOURCE.SPLIT']);
		assert.match(dm[0].embeds[0].data.description, /From 2 paired channels/);
	});
}

/// A post as a stranger, which both players have a character for
const asStranger = (by) => ({ as: 'Stranger', by });

// Their posts look exactly the same, so only Tupper's records tell them apart
for (const [where, written] of [['each in their own channel', [[INN, asStranger(ALDER)], [CELLAR, asStranger(CORIN)], [INN, asStranger(ALDER)]]],
	['both in one channel', [[INN, asStranger(ALDER)], [INN, asStranger(CORIN)], [INN, asStranger(ALDER)]]]])
{
	test(`characters with the same name are kept apart by their player: ${where}`, async (t) =>
	{
		const { close, channels, dm, debug } = makeServer(t, { written });
		const { error, fields } = await close(INN);
		assert.deepEqual([error, debug], [null, []]);
		const { participants } = awardOf(dm[0]);
		assert.deepEqual(participants.map(({ user, char, level, rp }) => [user, char, level, rp.posts]), [[CORIN, 'Stranger', 8, 1], [ALDER, 'Stranger', 7, 2]]);
		// Two players, so there is no warning that someone played alone
		assert.ok(!issuesOf(dm[0]).includes('PART.SOLO'));
		if (channels[CELLAR].posts.length > 0)
			assert.deepEqual([fields, channels[CELLAR].posts[0].embeds[0].data.fields].map(([{ name }]) => name), ['Stranger (7)', 'Stranger (8)']);
	});
}

// The post in the inn has no record, so it is only known whose it is once the same name is read in the cellar
test('a character is shown in each channel where they wrote, also under another name or before anyone knew who it was', async (t) =>
{
	for (const written of [[[INN, { as: 'Alder', by: null }], [CELLAR, { as: 'Alder', by: ALDER }]], [[INN, { as: 'Captain Alder', by: ALDER }], [CELLAR, 'Alder']]])
	{
		const { close, channels, dm } = makeServer(t, { written });
		const { fields } = await close(INN);
		assert.deepEqual([fields[0].name, channels[CELLAR].posts[0].embeds[0].data.fields[0].name], ['Alder (5)', 'Alder (5)']);
		assert.equal(awardOf(dm[0]).participants.length, 1);
		t.mock.restoreAll();
	}
});

// With several characters it is still one player
test('one player with several characters, in both channels, gets the warning', async (t) =>
{
	const { close, dm } = makeServer(t, { written: [[INN, 'Alder'], [CELLAR, asStranger(ALDER)]] });
	await close(INN);
	assert.deepEqual([awardOf(dm[0]).participants.length, issuesOf(dm[0])], [2, ['SOURCE.SPLIT', 'PART.SOLO']]);
});

// Otherwise the same roleplay could be awarded twice
test('while a scene is being closed, it can\'t be closed in the other channel', async (t) =>
{
	const { close, dm } = makeServer(t, { written: SPLIT });
	const [first, second] = await Promise.all([close(INN), close(CELLAR)]);
	assert.equal(first.error, null);
	assert.match(second.error, /Already processing/);
	assert.equal(dm.length, 1);
});

// A message that is too short to count is no roleplay
test('a paired channel without roleplay is left alone', async (t) =>
{
	for (const rest of [[], [[CELLAR, 'short']], [[CELLAR, 'Corin'], [CELLAR, 'break']]])
	{
		const { close, channels, dm } = makeServer(t, { written: [...rest, [INN, 'Alder'], [INN, 'Corin']] });
		const { error } = await close(INN);
		assert.deepEqual([error, postsOf(channels[INN]), postsOf(channels[CELLAR])], [null, [SCENE_BREAK], []]);
		assert.deepEqual([awardOf(dm[0]).sources.map(({ channel }) => channel), issuesOf(dm[0])], [[INN], []]);
		t.mock.restoreAll();
	}
});

// Whoever runs the command would close a scene that they know nothing about
test('a scene can\'t be closed from the channel where nobody wrote', async (t) =>
{
	for (const rest of [[], [[INN, 'short']]])
	{
		const { close, channels, dm } = makeServer(t, { written: [...rest, [CELLAR, 'Alder'], [CELLAR, 'Corin']] });
		assert.equal((await close(INN)).title, 'No Scene To Close');
		assert.deepEqual([dm, channels[INN].posts, channels[CELLAR].posts], [[], [], []]);
		t.mock.restoreAll();
	}
});

// Mystery could be several characters, and nobody knows who Nobody is. Only names from the command's own channel are asked about
test('nobody is asked about a name that was only used in the other channel', async (t) =>
{
	const written = [[INN, { as: 'Mystery', by: ALDER }], [INN, 'Corin'], [CELLAR, { as: 'Enigma', by: CORIN }], [CELLAR, { as: 'Nobody', by: null }]];
	for (const [here, names] of [[INN, ['Mystery']], [CELLAR, ['Enigma', 'Nobody']]])
	{
		const { close, dm, asked } = makeServer(t, { written });
		const { error } = await close(here);
		assert.equal(error, null);
		assert.deepEqual(asked.toSorted(), names);
		// The DMs still see everyone, and what the bot had to choose
		const { participants, closure, issues } = awardOf(dm[0]);
		assert.deepEqual(participants.flatMap(p => p.names).toSorted(), ['Corin', 'Enigma', 'Mystery', 'Nobody']);
		assert.ok(issues.some(({ code }) => code === 'PART.UNKNOWN_USER'));
		assert.deepEqual(closure.guesses.map(({ name }) => name), [here === INN ? 'Enigma' : 'Mystery']);
		t.mock.restoreAll();
	}
});

test('without roleplay in either channel, there is nothing to close', async (t) =>
{
	const { close, channels, dm } = makeServer(t, { written: [[INN, 'Alder'], [INN, 'break'], [CELLAR, 'short']] });
	assert.equal((await close(INN)).title, 'No Scene To Close');
	assert.deepEqual([dm, channels[INN].posts, channels[CELLAR].posts], [[], [], []]);
});

// With a break in only one of them, the other could be awarded again
test('if either channel takes no scene break, the scene stays open in both', async (t) =>
{
	for (const fails of [INN, CELLAR])
	{
		const { close, channels, dm, debug } = makeServer(t, { written: SPLIT, fails });
		assert.equal((await close(INN)).title, 'Scene Not Closed');
		assert.deepEqual([dm, channels[INN].posts, channels[CELLAR].posts, debug.length], [[], [], [], 1]);
		t.mock.restoreAll();
	}
});

// The DMs have to know that something may be missing. The Builders can find out why in the debug channel
test('if the paired channel can\'t be read, the scene is closed without it, with a warning', async (t) =>
{
	const { close, channels, dm, debug } = makeServer(t, { written: [[INN, 'Alder'], [INN, 'Corin'], [CELLAR, 'Corin']], missing: CELLAR });
	assert.equal((await close(INN)).error, null);
	assert.deepEqual([postsOf(channels[INN]), channels[CELLAR].posts, debug.length], [[SCENE_BREAK], [], 1]);
	assert.deepEqual(issuesOf(dm[0]), ['SOURCE.PAIR_MISSING']);
	assert.match(debug[0].embeds[0].description, /Missing Access/);
});

// DEV closes scenes in any channel, so that it can be tried anywhere
test('a paired channel whose scenes don\'t award exp isn\'t added', { skip: config.DEV }, async (t) =>
{
	const { close, channels, dm, debug } = makeServer(t, { written: SPLIT, noExp: CELLAR });
	assert.equal((await close(INN)).error, null);
	assert.deepEqual([channels[CELLAR].posts, issuesOf(dm[0]), debug.length], [[], ['SOURCE.PAIR_MISSING', 'PART.SOLO'], 1]);
});

/// Two scenes, each in both channels. The second is still going on
const TWO_SCENES = [[INN, 'Alder'], [CELLAR, 'Corin'], [INN, 'Alder'], [CELLAR, 'break'], [INN, 'break'], [CELLAR, 'Alder'], [INN, 'Corin'], [CELLAR, 'Alder'], [CELLAR, 'Alder']];

// No break is posted, because another scene may be going on
test('from the message menu, both channels are read at the time of the message', async (t) =>
{
	for (const [at, alder, corin] of [[0, 2, 1], [6, 3, 1]])
	{
		const { close, channels, messages, dm } = makeServer(t, { written: TWO_SCENES });
		assert.equal((await close(INN, { message: messages[at] })).error, null);
		const post = fieldsOf(dm[0]);
		assert.match(post['Alder (5)'], new RegExp(`\\*\\*Posts:\\*\\* \`${alder}\``));
		assert.match(post['Corin (6)'], new RegExp(`\\*\\*Posts:\\*\\* \`${corin}\``));
		assert.deepEqual([channels[INN].posts, channels[CELLAR].posts], [[], []]);
		assert.deepEqual(issuesOf(dm[0]), ['SOURCE.SPLIT', 'CLOSE.FORCED']);
		t.mock.restoreAll();
	}
});

// What was written in the cellar before or after the scene in the inn belongs to another one
test('from the message menu, a scene in the other channel at another time isn\'t added', async (t) =>
{
	const { close, messages, dm } = makeServer(t, { written: [[CELLAR, 'Corin'], [CELLAR, 'break'], [INN, 'Alder'], [INN, 'Corin'], [INN, 'break'], [CELLAR, 'Alder']] });
	await close(INN, { message: messages[3] });
	assert.deepEqual(awardOf(dm[0]).sources.map(({ channel }) => channel), [INN]);
});

// In the cellar, two scenes were closed during the one in the inn. Each message in the inn goes with the one that is closer. The first message is closer
// to an older scene, from before the one in the inn, which must not be added
test('from the message menu, the scene around the closest post in the other channel is added', async (t) =>
{
	const written = [[CELLAR, 'Corin'], [CELLAR, 'Corin'], [CELLAR, 'Corin'], [CELLAR, 'break'], [INN, 'break'], [INN, 'Alder'], [INN, 'Alder'], [INN, 'Alder'], [INN, 'Alder'], [CELLAR, 'Corin'], [INN, 'Alder'], [CELLAR, 'break'],
					 [INN, 'Alder'], [CELLAR, 'Corin'], [CELLAR, 'Corin'], [CELLAR, 'break'], [INN, 'break']];
	for (const [at, corin] of [[5, 1], [10, 1], [12, 2]])
	{
		const { close, messages, dm } = makeServer(t, { written });
		await close(INN, { message: messages[at] });
		assert.match(fieldsOf(dm[0])['Corin (6)'], new RegExp(`\\*\\*Posts:\\*\\* \`${corin}\``));
		t.mock.restoreAll();
	}
});

test('a test names both channels, and posts nothing', async (t) =>
{
	const { close, channels, messages, dm } = makeServer(t, { written: SPLIT });
	const { title, text } = await close(INN, { message: messages[6], choice: 'test' });
	assert.equal(title, 'Scene Test');
	assert.ok(text.includes(`From <#${INN}> and <#${CELLAR}>.`));
	// Only the staff member sees it, so it shows everyone
	assert.ok(text.includes('**Alder**') && text.includes('**Corin**'));
	assert.deepEqual([dm, channels[INN].posts, channels[CELLAR].posts], [[], [], []]);
});
