/// Tests for reading profiles (utilities/profileUtils.js), and for the commands that use it: /exportprofiles, /parseprofiles and /demographics. All names are made up.
const test = require('node:test');
const assert = require('node:assert/strict');

// charUtils.js reads every character from the database as soon as it is loaded. The tests have none
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => [];

const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { parseProfile, readProfiles, fetchProfiles } = require('../../utilities/profileUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const CharUtils = require('../../utilities/charUtils.js');
const Utils = require('../../utilities/utilFuncs.js');
const CharMeta = require('../../database/charMetaSchema.js');
const exportCommand = require('../../handlers/commands/admincmd_ExportProfiles.js');
const parseCommand = require('../../handlers/commands/admincmd_ParseProfiles.js');
const demographicsCommand = require('../../handlers/commands/admincmd_Demographics.js');
const PieChart = require('../../utilities/pieChart.js');

const CORIN = '100000000000000002', ALDER = '100000000000000001';

/// Every test logs a lot
test.beforeEach((t) => t.mock.method(console, 'log', () => {}));

/// A post. @id: Its id, which its link ends with
const makePost = (content, { id = '1', user = CORIN, channel = config.chan.pcProfile } = {}) =>
	({ content, id, url: `url/${id}`, createdTimestamp: 1000, author: { id: user }, channel: { id: channel } });

/// What is posted, and the name that is read from it. null: no name
const NAMES = [
	['Name: Corin Vale\nRace: Elf', 'Corin Vale'],
	['**Name:** Corin Vale', 'Corin Vale'],
	['Race: Elf\nCharacter Name: Corin Vale', 'Corin Vale'],
	['Full Name: Corin Vale', 'Corin Vale'],
	['Name: Corin (the Red) Vale (6)', 'Corin Vale'],
	['Name: 𝓒𝓸𝓻𝓲𝓷', 'Corin'],
	['Nameless Wanderer\nRace: Elf', 'Nameless Wanderer'],	// No line is marked as the name, so it is the first
	['...', null],
	['!!!', null],
	['', null],
	['Age: 20\nRace: Elf', null],
];
for (const [content, name] of NAMES)
{
	test(`the name in ${JSON.stringify(content)} is ${name}`, () =>
	{
		const post = makePost(content);
		assert.equal(parseProfile(post).name || null, name);
		// The bot keeps the posts it has seen, so changing one would change it for everything else
		assert.equal(post.content, content);
	});
}

test('a profile has its fields, its post and how it starts', () =>
{
	const content = `Name: Corin Vale\nGender: Male\nRace: Elf\nClass: Rogue\n${'x'.repeat(500)}`;
	assert.deepEqual(parseProfile(makePost(content, { id: '7' })), { name: 'Corin Vale', user: CORIN, profileId: '7', url: 'url/7', time: 1000,
		start: content.slice(0, 200), gender: 'Male', race: 'Elf', class: 'Rogue', type: 'PC' });
});

/// How players write a field, which one it is, and what is read
const FIELDS = [
	['Species: Elf', 'race', 'Elf'],
	['**Race:** Tiefling', 'race', 'Tiefling'],
	['Race: Half-Elf (Drow)', 'race', 'Half-Elf (Drow)'],
	['Class(es): Fighter', 'class', 'Fighter'],
	['Class: Fighter (Battlemaster) / Wizard', 'class', 'Fighter (Battlemaster) / Wizard'],
	['Race/Class: Elf Fighter', 'class', 'Elf Fighter'],
	['Level & Class: 5 Bard', 'class', '5 Bard'],
	['Sexuality: Straight\nGender: Female', 'gender', 'Female'],
	['She was a class apart', 'class', null],
];
for (const [content, field, value] of FIELDS)
{
	test(`the ${field} in ${JSON.stringify(content)} is ${value}`, () => assert.equal(parseProfile(makePost(`Name: Corin\n${content}`))[field], value));
}

// A picture before the first profile used to stop everything
test('posts in a row belong to one profile, and a post without a name is listed apart', () =>
{
	const posts = [makePost('', { id: '1' }), makePost('Name: Corin Vale', { id: '2' }), makePost('More about them', { id: '3' }), makePost('', { id: '4' }),
		makePost('Name: Alder', { id: '5', user: ALDER }), makePost('', { id: '6' }), makePost('Name: Brann', { id: '7' })];
	const getResult = ({ profiles, unnamed }) => [profiles.map(({ name, url }) => [name, url]), unnamed.map(({ url }) => url)];
	assert.deepEqual(getResult(readProfiles(posts)),
		[[['Corin Vale', 'url/2\nurl/3\nurl/4'], ['Alder', 'url/5'], ['Brann', 'url/7']], ['url/1', 'url/6']]);
	assert.deepEqual(getResult(readProfiles(posts, ALDER)), [[['Alder', 'url/5']], []]);
});

/// Run one of the commands. @posts: What is in each channel, by its id. @options: What was picked. @members: Who is still on the server, by id
/// → { reply, sent, saved }: the last answer, what was posted in the debug channel, and what the database got
async function runCommand(t, command, { posts, options = {}, members = {} })
{
	//The commands keep what they read, which would be the posts of another test
	options = { refresh: true, ...options };
	const sent = [], saved = [];
	let reply = null;
	t.mock.method(MsgUtils, 'fetchAll', async ({ id }) =>
	{
		const list = posts[id] ?? [], found = new Map(list.map(post => [post.id, post]));
		return Object.assign(found, { first: () => list[0], last: () => list.at(-1) });
	});
	t.mock.method(Utils, 'slowdown', async () => {});
	const before = [CharUtils.charCache, CharMeta.collection];
	CharUtils.charCache = [{ name: 'Corin Vale', user: CORIN, level: 6 }];
	CharMeta.collection = { bulkWrite: async (list) => saved.push(...list) };
	t.after(() => [CharUtils.charCache, CharMeta.collection] = before);

	const fetchChannel = async (id) => ({ id, toString: () => id, send: async (view) => sent.push(view), messages: { fetch: async () => ({ first: () => ({ id: null }) }) } });
	const fetchMember = async (id) => members[id] ?? Promise.reject(new Error('Unknown Member'));
	await command.execute({
		options: { getBoolean: (name) => options[name] ?? null, getInteger: (name) => options[name] ?? null, getString: (name) => options[name] ?? null, getUser: (name) => options[name] ?? null, getMember: () => null }, member: { id: CORIN, user: { id: CORIN } },
		guild: { channels: { fetch: fetchChannel }, members: { fetch: fetchMember } },
		deferReply: async () => {}, editReply: async (view) => reply = view, followUp: async () => {},
	});
	return { reply, sent, saved };
}

/// Two PC posts and an NPC
const POSTS = {
	[config.chan.pcProfile]: [makePost('', { id: '1' }), makePost('Name: Corin Vale', { id: '2' }), makePost('Name: Brann', { id: '3' })],
	[config.chan.npcProfile]: [makePost('Name: Guard', { id: '4', user: ALDER, channel: config.chan.npcProfile })],
};

test('the file has the profiles of both channels, and nothing is saved', async (t) =>
{
	const { reply, sent, saved } = await runCommand(t, exportCommand, { posts: POSTS });
	assert.equal(reply.content.replace(/<t:\d+:R>/, 'NOW'), 'Read 4 posts NOW:\n- PC profiles: 2\n- NPC profiles: 1\n- Posts without a name: 1');
	const [{ name, attachment }] = reply.files;
	assert.equal(name, 'profiles.json');
	const { profiles, unnamed } = JSON.parse(attachment);
	assert.deepEqual(profiles.map(({ name, type, user }) => [name, type, user]), [['Corin Vale', 'PC', CORIN], ['Brann', 'PC', CORIN], ['Guard', 'NPC', ALDER]]);
	assert.deepEqual(unnamed.map(({ url }) => url), ['url/1']);
	assert.deepEqual([sent, saved], [[], []]);
});

test('the file can have only one player', async (t) =>
{
	const { reply } = await runCommand(t, exportCommand, { posts: POSTS, options: { user: { id: ALDER } } });
	assert.deepEqual(JSON.parse(reply.files[0].attachment).profiles.map(({ name }) => name), ['Guard']);
});

/// Three PCs, one with two classes and one with a race that isn't known, and an NPC
const PEOPLE = {
	[config.chan.pcProfile]: ['Race: Elf\nClass: Fighter / Wizard\nGender: Female', 'Race: Elf\nClass: Fighter\nGender: M', 'Race: Teapot\nClass: Bard']
		.map((text, i) => makePost(`Name: PC ${i}\n${text}`, { id: `${i}` })),
	[config.chan.npcProfile]: [makePost('Name: Guard\nRace: Vampire Lich', { id: '9', channel: config.chan.npcProfile })],
};

test('races, classes and genders are counted for PCs and NPCs', async (t) =>
{
	const { reply, sent, saved } = await runCommand(t, demographicsCommand, { posts: PEOPLE, options: { mergelimit: 0, logunknown: true, logprofiles: false } });
	assert.equal(reply.content.replace(/<t:\d+:R>/, 'NOW'), 'Counted 4 profiles, read NOW');
	assert.deepEqual(reply.files.map(({ name }) => name), ['demographics.json']);
	assert.deepEqual(JSON.parse(reply.files[0].attachment), {
		PC: { race: { elf: 2, 'other/unknown': 1 }, class: { bard: 1, fighter: 2, wizard: 1 }, gender: { female: 1, male: 1 } },
		NPC: { race: { lich: 1 }, class: {}, gender: {} },
		unknown: { PC: { race: { 'url/2': 'Teapot' } }, NPC: {} },
	});
	assert.deepEqual([sent, saved], [[], []]);
});

// Both commands share what was read, also for one player
test('the channels are only read again with refresh', async (t) =>
{
	const getNames = ({ reply }) => JSON.parse(reply.files.at(-1).attachment).profiles.map(({ name }) => name);
	const before = { [config.chan.pcProfile]: [makePost('Name: Corin'), makePost('Name: Brann', { id: '2', user: ALDER })] };
	const after = { [config.chan.pcProfile]: [makePost('Name: Dessa')] };

	assert.deepEqual(getNames(await runCommand(t, demographicsCommand, { posts: before })), ['Corin', 'Brann']);
	assert.deepEqual(getNames(await runCommand(t, demographicsCommand, { posts: after, options: { refresh: null } })), ['Corin', 'Brann']);
	assert.deepEqual(getNames(await runCommand(t, exportCommand, { posts: after, options: { refresh: null, user: { id: ALDER } } })), ['Brann']);
	assert.deepEqual(getNames(await runCommand(t, exportCommand, { posts: after })), ['Dessa']);
});

// A fault while reading again must not lose or half replace what was kept
test('what was read is kept if reading again fails', async (t) =>
{
	const guild = { channels: { fetch: async (id) => ({ id }) } };
	t.mock.method(MsgUtils, 'fetchAll', async () => new Map([['1', makePost('Name: Corin')]]));
	await fetchProfiles(guild, { refresh: true });
	t.mock.method(MsgUtils, 'fetchAll', async () => { throw new Error('Discord is down'); });
	await assert.rejects(fetchProfiles(guild, { refresh: true }), /Discord is down/);
	assert.equal((await fetchProfiles(guild)).profiles[0].name, 'Corin');
});

// "Half-Elf" also has the word "elf" in it. Several classes are still counted each
test('a race with the name of another in it is counted once', async (t) =>
{
	const texts = ['Race: Elf', 'Race: Half-Elf (Drow)', 'Race: Half-Orc', 'Race: Hobgoblin', 'Race: Goblin\nClass: Bard / Rogue'];
	const posts = { [config.chan.pcProfile]: texts.map((text, i) => makePost(`Name: PC ${i}\n${text}`, { id: `${i}` })) };
	const { reply } = await runCommand(t, demographicsCommand, { posts, options: { mergelimit: 0 } });
	const { PC } = JSON.parse(reply.files[0].attachment);
	assert.deepEqual([PC.race, PC.class], [{ elf: 1, goblin: 1, 'half-elf': 1, 'half-orc': 1, hobgoblin: 1 }, { bard: 1, rogue: 1 }]);
});

// Needs the drawing packages, so npm install must have run. Nobody has a gender here, so there is no picture of it
test('a pie chart is attached for each field that has counts', async (t) =>
{
	const posts = { [config.chan.pcProfile]: [makePost('Name: Corin\nRace: Elf\nClass: Bard')], [config.chan.npcProfile]: [] };
	const { reply } = await runCommand(t, demographicsCommand, { posts, options: { mergelimit: 0, logprofiles: false, piecharts: true } });
	assert.match(reply.content, /^Counted 1 profiles, read <t:\d+:R>$/);
	assert.deepEqual(reply.files.map(({ name }) => name), ['demographics.json', 'PC_race.png', 'PC_class.png']);
	reply.files.slice(1).forEach(({ attachment }) => assert.equal(attachment.subarray(1, 4).toString(), 'PNG'));
});

test('only the picked field and group are counted and drawn', async (t) =>
{
	const { reply } = await runCommand(t, demographicsCommand, { posts: PEOPLE, options: { field: 'race', group: 'NPC', mergelimit: 0, logprofiles: false, piecharts: true } });
	assert.match(reply.content, /^Counted 1 profiles/);
	assert.deepEqual(reply.files.map(({ name }) => name), ['demographics.json', 'NPC_race.png']);
	assert.deepEqual(JSON.parse(reply.files[0].attachment), { NPC: { race: { lich: 1 } } });
});

// Nothing is merged, so the chart has the same numbers as the file
test('a pie has a slice for every name, sorted, with other/unknown last', () =>
{
	const counts = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`race ${30 - i}`, i + 1]));
	const slices = PieChart.makeSlices({ 'other/unknown': 5, ...counts });
	assert.deepEqual(slices.map(({ name }) => name), [...Object.keys(counts).sort(), 'other/unknown']);
	assert.equal(slices.reduce((sum, { count }) => sum + count, 0), 470);
	slices.slice(1).forEach(({ color }, i) => assert.notEqual(color, slices[i].color));
});

// What is over the limit was recognized, so it isn't added to other/unknown
test('with a limit, the biggest get a slice and the rest share one', () =>
{
	const getSlices = (limit) => PieChart.makeSlices({ dwarf: 2, elf: 9, 'other/unknown': 20, gnome: 1, human: 5 }, limit).map(({ name, count }) => [name, count]);
	assert.deepEqual(getSlices(2), [['elf', 9], ['human', 5], ['2 more', 3], ['other/unknown', 20]]);
	assert.deepEqual(getSlices(4), [['dwarf', 2], ['elf', 9], ['gnome', 1], ['human', 5], ['other/unknown', 20]]);
});

test('the slices option limits the charts and not the file', async (t) =>
{
	const drawPie = t.mock.method(PieChart, 'drawPie', () => Buffer.from('chart'));
	const options = { field: 'class', group: 'PC', mergelimit: 0, piecharts: true, slices: 1 };
	const { reply } = await runCommand(t, demographicsCommand, { posts: PEOPLE, options });
	assert.deepEqual(drawPie.mock.calls[0].arguments, ['PC class', { bard: 1, fighter: 2, wizard: 1 }, 1]);
	assert.deepEqual(JSON.parse(reply.files[0].attachment), { PC: { class: { bard: 1, fighter: 2, wizard: 1 } } });
});

test('labels are moved apart and stay in the picture', () =>
{
	assert.deepEqual(PieChart.spreadLabels([100, 300], 50, 500), [100, 300]);
	assert.deepEqual(PieChart.spreadLabels([10, 100, 101, 102], 50, 500), [50, 100, 124, 148]);
	assert.deepEqual(PieChart.spreadLabels([490, 495, 499], 50, 500), [452, 476, 500]);
});

// The counts took a while to make, so they are given anyway
test('the counts are given even if the pie charts fail', async (t) =>
{
	t.mock.method(PieChart, 'drawPie', () => { throw new Error('No font'); });
	t.mock.method(console, 'error', () => {});
	const { reply } = await runCommand(t, demographicsCommand, { posts: PEOPLE, options: { logprofiles: false, piecharts: true } });
	assert.match(reply.content, /pie charts failed: No font/);
	assert.deepEqual(reply.files.map(({ name }) => name), ['demographics.json']);
});

// Without NPCs, the old command stopped
test('small counts are merged, and the profiles are attached unless turned off', async (t) =>
{
	const { reply } = await runCommand(t, demographicsCommand, { posts: { ...PEOPLE, [config.chan.npcProfile]: [] }, options: { mergelimit: 1 } });
	assert.deepEqual(reply.files.map(({ name }) => name), ['demographics.json', 'profiles.json']);
	const { PC, NPC, unknown } = JSON.parse(reply.files[0].attachment);
	assert.deepEqual([PC.race, PC.class, NPC, unknown], [{ elf: 2, 'other/unknown': 1 }, { 'other/unknown': 2, fighter: 2 }, { race: {}, class: {}, gender: {} }, undefined]);
});

// Both players left the server, and the first post is a picture. Each used to stop the command
test('a batch goes on for players who left, and saves each profile in a record of its own', async (t) =>
{
	const { sent, saved } = await runCommand(t, parseCommand, { posts: POSTS, options: { batch: true } });
	assert.deepEqual(saved.map(({ updateOne: { filter, update } }) => [filter, update.$set.name, update.$set.profileId]),
		[[{ profileId: '2' }, 'Corin Vale', '2'], [{ profileId: '3' }, 'Brann', '3'], [{ profileId: '4' }, 'Guard', '4']]);
	assert.ok(sent.some(({ embeds }) => embeds?.[0].data.title === `Character Data: ${CORIN}`));
});

test('a player without profiles can be looked up', async (t) =>
{
	const { saved } = await runCommand(t, parseCommand, { posts: { ...POSTS, [config.chan.pcProfile]: [makePost('Name: Guard', { user: ALDER })] } });
	assert.deepEqual(saved, []);
});
