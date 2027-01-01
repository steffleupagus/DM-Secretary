/// Tests for recognizing who took part in a scene: each character's player, level, amount of roleplay and multiplier, and the questions
/// that are asked when a name isn't clear.
///
/// They only use /scene and auto-closing, and read the result from the award file on the DMs' post. Edit and Assign XP are in
/// sceneApproval.test.js. So they pass or fail on what the bot
/// does, wherever the code for it lives. Discord, the databases, the roleplay and the answers are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002', NEWCOMER = '100000000000000003', BOT = '100000000000000005';
const CHANNEL = '200000000000000001', GUILD = '400000000000000001';
/// The characters that have a level on record. Alder's player has one, Corin Vale's has two, and the newcomer has none
const CHARACTERS = [
	{ name: 'Alder', user: ALDER, level: 5 },
	{ name: 'Corin Vale', user: CORIN, level: 6 },
	{ name: 'Brann', user: CORIN, level: 3 },
];
const NPC = 0, SKIP = -1;

// The scene code sets up the RPP service and reads every character when it loads, so both are replaced first. The made-up key
// also makes sure that no test can reach anyone's real balance
process.env.UBTOKEN = 'test';
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => CHARACTERS;

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChannelMeta = require('../../database/chanMetaSchema.js');
const ChanUtils = require('../../utilities/channelUtils.js');
const CharUtils = require('../../utilities/charUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const Questions = require('../../utilities/awards/closingPrompts.js');
const NameMatch = require('../../utilities/awards/participants/nameMatch.js');
const { getSceneFromAward } = require('../../utilities/awards/types/scene/award.js');
const SceneUtils = require('../../utilities/funcsScene.js');

const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;

///
/// Make the roleplay of a scene, in the shape that getRoleplayData gives it.
///   names   who posted: [{ name, user, length, posts, dates, tupper }]. Without a user, the bot couldn't tell who played the name.
///           tupper is whether it was posted through Tupperbox. The length and posts are for all the dates together
///
function makeRoleplay(names)
{
	const roleplay = { 0: { char: {} }, tupperMap: {}, start: 'https://example.com/start' };
	names.forEach(({ name, user = null, length = 10000, posts = 10, dates = ['2026-01-01'], tupper = true }) =>
	{
		const written = { length, posts, t: tupper, chan: [CHANNEL], dates: Object.fromEntries(dates.map(date => [date, {}])) };
		// A known player's posts are kept under the player, and the list of names only says who that is
		roleplay[0].char[name] = user ? { uId: user, t: tupper } : written;
		if (user)
		{
			roleplay[user] ??= { char: {} };
			roleplay[user].char[name] = written;
		}
	});
	return roleplay;
}

///
/// What the award should say about a character. The rest is as in makeRoleplay: 10,000 characters in 10 posts on one day, which
/// earns the full multiplier of 1.
///
const entry = ({ name, char = name, user, level, length = 10000, posts = 10, daily = ['2026-01-01'], xp = 1, ...rest }) =>
	({ name, char, user, level, rp: { length, posts, days: daily.length }, daily, xp, ...rest });

///
/// Read the characters from an approval post's award file. Who the bot had to choose is marked as processData marks it: isGuess, isOnly, isPartial
/// and other
///
function readEntries({ files: [file] })
{
	const award = JSON.parse(file.attachment.toString());
	return getSceneFromAward(award).map((one, i) =>
	{
		const { user, char, names } = award.participants[i];
		const marks = (award.closure.guesses ?? []).filter(guess => guess.user === user && guess.char === char && names.includes(guess.name))
			.map(({ isOnly, isPartial, other }) => ({ ...(isPartial ? { isPartial } : { isGuess: true }), ...(isOnly ? { isOnly } : {}), ...(other ? { other } : {}) }));
		return Object.assign(one, ...marks);
	});
}

/// A question as it was shown: its title, the choices in the menu, and the buttons under it
const describeQuestion = ({ embeds, components }) => ({
	title: embeds?.[0].data.title ?? null,
	options: components[0].components[0].options.map(option => option.data.value),
	buttons: (components[1]?.components ?? []).map(button => button.data.custom_id),
});

///
/// Set up a server with one scene in it. Call it once in a test.
///   names    who posted, as for makeRoleplay
///   answers  the answers to the menus and buttons, in order: a button's name, a list with the menu's choice, or null for no answer
///   players  the answers to "Who played this?", in order: a player's id, 'skip', 'cancel', or null for no answer
///   isPrivate  whether only whoever closes the scene sees its messages
/// → { asked, npcButtons, playerQuestions, told, close, autoClose }: the questions that were asked, their NPC buttons, the questions about a player as
///   { text, buttons, time, ids }, what the channel was told, and the ways to close the scene. Both give { entries, error }: the characters in the award
///   on the DMs' post, or null if there is none, and the message of the error it ended with
///
function makeServer(t, { names, answers = [], players = [], isPrivate = true })
{
	const dm = [], asked = [], npcButtons = [], playerQuestions = [], told = [];
	const dmChannel = { id: DM_PING, send: async (post) => { dm.push(post); return { edit: async () => {} }; } };
	const guild = { id: GUILD, channels: { resolve: (id) => (id === DM_PING ? dmChannel : null) } };
	const channel = { id: CHANNEL, name: 'A quiet inn', guild, isThread: () => false, send: async () => {}, toString: () => `<#${CHANNEL}>` };
	// Nothing goes wrong in these tests, so nothing may be reported
	const client = { commands: new Map(), channels: { fetch: async () => assert.fail('Something was reported') } };

	// The live code logs every character
	t.mock.method(console, 'log', () => {});
	t.mock.method(console, 'error', () => {});
	t.mock.method(ChannelMeta, 'findOne', async () => null);
	t.mock.method(ChanUtils, 'isDuelRPChannel', () => false);
	t.mock.method(ChanUtils, 'isRoleplayChannel', () => true);
	t.mock.method(ChanUtils, 'isRPExpEligible', async () => true);
	t.mock.method(MsgUtils, 'getRoleplayData', async () => makeRoleplay(names));
	t.mock.method(Prompt, 'collectAllInteractions', async (prompt) =>
	{
		asked.push(describeQuestion(prompt.post));
		// What the button for an NPC looks like in this question: [text, the emoji's name]
		const button = prompt.post.components.flatMap(row => row.toJSON().components).find(({ custom_id: id }) => id === 'npc');
		npcButtons.push(button && [button.label, button.emoji.name]);
		return answers.shift() ?? null;
	});
	/// Alder's player answers who played someone. No answer ends it, as Discord does when the time is up
	const answerPlayer = async ({ embeds, components }, { time, filter }) =>
	{
		const [menu, ...buttons] = components.flatMap(row => row.toJSON().components), answer = players.shift() ?? null;
		playerQuestions.push({ text: embeds[0].description, buttons: buttons.map(({ label }) => label), time, ids: [menu, ...buttons].map(({ custom_id: id }) => id) });
		if (answer === null)
			throw new Error('time');
		const button = buttons.find(({ label }) => label.toLowerCase() === answer);
		const choice = { customId: (button ?? menu).custom_id, user: { id: ALDER }, values: [answer], users: new Map([[answer, { bot: answer === BOT }]]), deferUpdate: async () => {} };
		assert.ok(filter(choice), 'Anyone should be able to answer');
		return choice;
	};
	// From the message menu, the staff member closes it for real
	t.mock.method(Questions, 'askCloseType', async () => 'official');
	CharUtils.charCache = CHARACTERS;

	///
	/// A command, by Corin Vale's player.
	///   isMenu   whether it came from the message menu, which doesn't ask the players to confirm
	///
	const makeInteraction = ({ isMenu = false } = {}) => ({
		id: '500000000000000001', customId: 'scene', guild, channel, client, ephemeral: isPrivate,
		user: { id: CORIN, toString: () => `<@${CORIN}>` }, member: { displayName: 'Tester', roles: { cache: new Map() } },
		isContextMenuCommand: () => isMenu, deferReply: async () => {},
		followUp: async ({ embeds }) => { told.push(embeds[0].description ?? embeds[0].data?.description ?? ''); return { delete: async () => {} }; },
		editReply: async (post) => ({ post, edit: async () => {}, awaitMessageComponent: (options) => answerPlayer(post, options) }),
	});

	// Run something that closes the scene, and read what the DMs got
	const run = async (closing) =>
	{
		let error = null;
		try { await closing(); }
		catch (err) { error = err.message; }
		return { entries: dm.length ? readEntries(dm[0]) : null, error };
	};

	return {
		asked, npcButtons, playerQuestions, told,
		close: () => run(() => SceneUtils.processScene(makeInteraction({ isMenu: true }), { id: '1' })),
		autoClose: () => run(() => SceneUtils.autoCloseScene({ channel, guild, client })),
	};
}

/// Corin Vale's player posting under a misspelled name, which isn't a close enough match to be sure
const UNCLEAR_NAME = { name: 'Corin Bale', user: CORIN };

// --- Without questions ---

// Names that match a character exactly. The highest level comes first
test('characters under their own names are recognized without asking', async (t) =>
{
	const server = makeServer(t, { names: [
		{ name: 'Alder', user: ALDER },
		{ name: 'Corin Vale', user: CORIN, dates: ['2026-01-01', '2026-01-02'] },
	] });
	const { entries, error } = await server.close();
	assert.equal(error, null);
	assert.deepEqual(entries, [
		entry({ name: 'Corin Vale', user: CORIN, level: 6, daily: ['2026-01-01', '2026-01-02'], xp: 2 }),
		entry({ name: 'Alder', user: ALDER, level: 5 }),
	]);
	assert.deepEqual(server.asked, []);
	assert.deepEqual(server.playerQuestions, []);
});

// Its only word is in the character's name, and in no other of that player. isPartial: the DMs are told
test('a short name is recognized without asking', async (t) =>
{
	const server = makeServer(t, { names: [{ name: 'Corin', user: CORIN }] });
	const { entries } = await server.close();
	assert.deepEqual(entries, [entry({ name: 'Corin', char: 'Corin Vale', user: CORIN, level: 6, isPartial: true })]);
	assert.deepEqual(server.asked, []);
});

// Below 100 characters a name is left out. A little more is listed, but earns nothing and counts as skipped
test('too little roleplay earns nothing', async (t) =>
{
	const server = makeServer(t, { names: [
		{ name: 'Alder', user: ALDER, length: 99 },
		{ name: 'Brann', user: CORIN, length: 100 },
		{ name: 'Corin Vale', user: CORIN },
	] });
	const { entries } = await server.close();
	assert.deepEqual(entries, [
		entry({ name: 'Corin Vale', user: CORIN, level: 6 }),
		entry({ name: 'Brann', user: CORIN, level: SKIP, length: 100, xp: 0 }),
	]);
});

// The lengths, posts and days are added up. The names are kept, with an invisible character between them
test('a character under two names becomes one', async (t) =>
{
	const server = makeServer(t, { names: [UNCLEAR_NAME, { name: 'Corin Vale', user: CORIN, dates: ['2026-01-02'] }], answers: ['default'] });
	const { entries } = await server.close();
	assert.deepEqual(entries, [entry({ name: 'Corin Bale\u200BCorin Vale', char: 'Corin Vale', user: CORIN, level: 6, isGuess: true,
									   length: 20000, posts: 20, daily: ['2026-01-01', '2026-01-02'], xp: 2 })]);
});

// Nothing to choose from, so it is an NPC, and its RPP is given without asking
test('a player without characters played an NPC', async (t) =>
{
	const server = makeServer(t, { names: [{ name: 'Innkeeper', user: NEWCOMER }] });
	const { entries } = await server.close();
	assert.deepEqual(entries, [entry({ name: 'Innkeeper', user: NEWCOMER, level: NPC, rpp: 1000 })]);
	assert.deepEqual(server.asked, []);
});

// --- Which character was it? ---

// Each answer, and what it makes of the unclear name. isGuess: nobody picked, so the DMs are told
const ANSWERS = [
	{ answer: ['Brann'], what: 'picking a character', expected: { char: 'Brann', level: 3 } },
	{ answer: 'default', what: 'Default', expected: { char: 'Corin Vale', level: 6, isGuess: true } },
	{ answer: null, what: 'no answer', expected: { char: 'Corin Vale', level: 6, isGuess: true } },
	{ answer: 'npc', what: 'NPC', expected: { level: NPC } },
	{ answer: 'skip', what: 'Skip', expected: { level: SKIP } },
];
for (const { answer, what, expected } of ANSWERS)
{
	test(`an unclear name is asked about: ${what}`, async (t) =>
	{
		const server = makeServer(t, { names: [UNCLEAR_NAME], answers: [answer] });
		const { entries, error } = await server.close();
		assert.equal(error, null);
		assert.deepEqual(entries, [entry({ ...UNCLEAR_NAME, ...expected })]);
		// The player's own characters, the closest name first
		assert.deepEqual(server.asked, [{ title: 'Couldn\'t find an exact match for `Corin Bale`',
										  options: ['Corin Vale', 'Brann'], buttons: ['default', 'npc', 'skip', 'cancel'] }]);
	});
}

// The percentage only decides if nobody picks, so only then is there another character to tell the DMs about
test('another character that fits is only kept if nobody picked', async (t) =>
{
	const name = { name: 'Alde', user: ALDER };
	t.mock.method(NameMatch, 'matchCharacter', () => ({ match: { name: 'Alder', level: 5 }, isSure: false, isPartial: false, other: 'Aldemar', ranked: [{ name: 'Alder', level: 5 }, { name: 'Aldemar', level: 2 }] }));
	for (const [answer, expected] of [['default', { isGuess: true, other: 'Aldemar' }], [['Alder'], {}]])
	{
		const { entries } = await makeServer(t, { names: [name], answers: [answer] }).close();
		assert.deepEqual(entries, [entry({ ...name, char: 'Alder', level: 5, ...expected })]);
	}
});

// The DMs get nothing, and the channel isn't left locked, so the scene can be closed again
test('an unclear name is asked about: Cancel', async (t) =>
{
	const { entries, error } = await makeServer(t, { names: [UNCLEAR_NAME], answers: ['cancel'] }).close();
	assert.equal(entries, null);
	assert.equal(error, 'Command cancelled.');
	assert.equal(Mutex.test(CHANNEL), false);
});

// What Default means depends on the names. Auto-closing has nobody to ask, and must choose the same
const DEFAULTS = [
	{ what: 'a name that is close enough', name: UNCLEAR_NAME, expected: { char: 'Corin Vale', level: 6 } },
	{ what: 'the player\'s only character', name: { name: 'Zyx', user: ALDER }, expected: { char: 'Alder', level: 5, isOnly: true } },
	{ what: 'an NPC, for Tupperbox', name: { name: 'Zyx', user: CORIN, tupper: true }, expected: { level: NPC } },
	{ what: 'an NPC, for a player\'s own posts', name: { name: 'Zyx', user: CORIN, tupper: false }, expected: { level: NPC } },
];
for (const { what, name, expected } of DEFAULTS)
{
	const { tupper, ...known } = name;
	test(`Default is ${what}`, async (t) =>
	{
		const { entries } = await makeServer(t, { names: [name], answers: ['default'] }).close();
		assert.deepEqual(entries, [entry({ ...known, ...expected, isGuess: true })]);
	});
	test(`with nobody to ask, it is ${what}`, async (t) =>
	{
		const server = makeServer(t, { names: [name] });
		const { entries, error } = await server.autoClose();
		assert.equal(error, null);
		assert.deepEqual(entries, [entry({ ...known, ...expected, isGuess: true })]);
		assert.deepEqual(server.asked, []);
	});
}

// --- Who played it? ---

// Each answer to the question about a name whose player isn't known
const PLAYERS = [
	{ player: ALDER, what: 'a player', expected: { user: ALDER, level: 5 }, says: `Alder: <@${ALDER}>\n-# - Selected by <@${ALDER}>` },
	{ player: NEWCOMER, what: 'a player without characters', expected: { user: NEWCOMER, level: NPC, rpp: 1000 }, says: `Alder: <@${NEWCOMER}>\n-# - Selected by <@${ALDER}>` },
	{ player: 'skip', what: 'skip', expected: { user: 'Unknown', level: SKIP }, says: `<@${ALDER}> skipped \`Alder\`, so they get nothing for now. A DM can still change that.` },
	{ player: null, what: 'no answer', expected: { user: 'Unknown', level: SKIP }, says: 'Nobody said who played `Alder`, so they get nothing for now. A DM can still change that.' },
];
for (const { player, what, expected, says } of PLAYERS)
{
	test(`an unknown player is asked for: ${what}`, async (t) =>
	{
		// The channel is told who answered, but not if the command is private
		for (const isPrivate of [false, true])
		{
			const server = makeServer(t, { names: [{ name: 'Alder' }], players: [player], isPrivate });
			const { entries, error } = await server.close();
			assert.equal(error, null);
			assert.deepEqual(entries, [entry({ name: 'Alder', ...expected })]);
			assert.deepEqual(server.playerQuestions.map(({ buttons, time }) => [buttons, time]), [[['Skip', 'Cancel'], 2 * 60 * 1000]]);
			assert.match(server.playerQuestions[0].text, /^Who played `Alder`\?/);
			assert.deepEqual(server.told.filter(text => text.includes('Alder')), isPrivate ? [] : [says]);
			t.mock.restoreAll();
		}
	});
}

test('a bot can\'t be picked as the player', async (t) =>
{
	const server = makeServer(t, { names: [{ name: 'Alder' }], players: [BOT, ALDER] });
	assert.deepEqual((await server.close()).entries, [entry({ name: 'Alder', user: ALDER, level: 5 })]);
	assert.match(server.playerQuestions[1].text, /A bot can't be a player/);
});

// A late click on the first question must not answer the second
test('two unknown players are asked for one after the other', async (t) =>
{
	let now = Date.now();
	t.mock.method(Date, 'now', () => ++now);
	const server = makeServer(t, { names: [{ name: 'Alder' }, { name: 'Brann' }], players: [ALDER, CORIN] });
	assert.deepEqual((await server.close()).entries.map(({ char, user }) => [char, user]).toSorted(), [['Alder', ALDER], ['Brann', CORIN]]);
	const [first, second] = server.playerQuestions;
	assert.ok(first.ids.every(id => !second.ids.includes(id) && !id.includes('.')));
});

test('an unknown player is asked for: cancel', async (t) =>
{
	const { entries, error } = await makeServer(t, { names: [{ name: 'Alder' }], players: ['cancel'] }).close();
	assert.equal(entries, null);
	assert.equal(error, 'Command cancelled.');
	assert.equal(Mutex.test(CHANNEL), false);
});

test('with nobody to ask, an unknown player is skipped', async (t) =>
{
	const server = makeServer(t, { names: [{ name: 'Alder' }] });
	const { entries } = await server.autoClose();
	assert.deepEqual(entries, [entry({ name: 'Alder', user: 'Unknown', level: SKIP })]);
	assert.deepEqual(server.playerQuestions, []);
});

// Closing a scene says NPC. Only Assign XP calls that button RPP
test('the button for an NPC is called NPC', async (t) =>
{
	const server = makeServer(t, { names: [UNCLEAR_NAME], answers: ['npc'] });
	await server.close();
	assert.deepEqual(server.npcButtons, [['NPC', '👥']]);
});
