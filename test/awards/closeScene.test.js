/// Tests for closing a scene automatically, as when its thread is archived: what is posted for the DMs and in the thread, and in
/// which order. Discord, the databases and the roleplay are stand-ins. The code that recognizes characters is the live one.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002', DORAN = '100000000000000003';
const THREAD = '200000000000000001', PARENT = '200000000000000002';
/// The link to the message that the scene is closed from
const CLICKED = 'https://example.com/clicked';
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
const TableMeta = require('../../database/tableSchema.js');
const CharUtils = require('../../utilities/charUtils.js');
const ExpUtils = require('../../utilities/expUtils.js');
const { LAYOUT } = require('../../utilities/awards/constants.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const command = require('../../handlers/commands/cmd_EndScene.js');
const menu = require('../../handlers/commands/menuEndSceneAuto.js');
const threadUpdate = require('../../handlers/events/threadUpdate.js');

const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;

///
/// Make the roleplay of a scene, in the shape that getRoleplayData gives it: a list of names, and each player's posts by name.
///   names      who posted: [{ name, user, length, date }]. user is null if nobody knows who played them
///   truncated  whether there were too many messages to read them all
///
function makeRoleplay(names, truncated)
{
	const roleplay = { 0: { char: {} }, tupperMap: {}, start: 'https://example.com/start', truncated };
	names.forEach(({ name, user, length = 5000, date = '2026-01-01' }) =>
	{
		const written = { length, posts: 10, t: true, chan: [THREAD], dates: { [date]: { length, posts: 10 } } };
		// Without a player, the roleplay is under the name itself
		roleplay[0].char[name] = user ? { uId: user, t: true } : written;
		if (user)
			(roleplay[user] ??= { char: {} }).char[name] = written;
	});
	return roleplay;
}

///
/// Close a scene automatically, and collect what was posted.
///   names       who posted, as for makeRoleplay, or null if there is no roleplay to read
///   characters  the characters that have a level on record
///   truncated   whether there were too many messages to read them all
///   owners      the players the channel belongs to
///   force       whether to close it even if the channel belongs to a player
///   noSummary   whether the thread refuses the summary
///   dmFails     which of the DMs' posts can't be sent, counting from 0, or null
///   noBreak     whether the thread refuses the scene break
///   award       whether the approval post gets an award file: true, false, or 'refused' if the DMs' channel takes no files. Not with shadow
///   roles       the roles of each player on the server: { id: [role ids] }. Someone who isn't in it has left. null if nobody can be looked up
///   archived    whether the scene is in an archived thread. A post in it opens it, as on Discord
///   noArchive   whether the thread can't be archived again
///   shadow      whether the scene is compared with the new code afterwards: true, false, or 'fails' if the debug channel can't be reached
/// → { dm, thread, debug, error, around, channel, archivings }: the posts in the DMs' channel, in the thread and in the debug channel, in the order
///   they arrived, the error it ended with, the link to the message whose scene was read, or null for the channel's latest scene, the scene's channel,
///   and how many posts the thread had each time it was archived again
///
async function closeScene(t, { names, truncated = false, characters = CHARACTERS, owners = [], force = false, dmFails = null, noSummary = false, noBreak = false, award = false, roles = null, archived = false, noArchive = false, shadow = false })
{
	const dm = [], thread = [], debug = [], archivings = [];
	let around = null;
	const dmChannel = { send: async (post) =>
	{
		if (award === 'refused' && post.files)
			throw new Error('No files here');
		if (dm.length === dmFails)
			throw new Error('No posts here');
		dm.push(post);
		return { delete: async () => { dm.splice(dm.indexOf(post), 1); } };
	} };
	const findMember = async (id) =>
	{
		if (!roles)
			throw new Error('Offline');
		if (!roles[id])
			throw Object.assign(new Error('Unknown Member'), { code: 10007 });
		return { roles: { cache: new Set(roles[id]) } };
	};
	const guild = { channels: { resolve: (id) => (id === DM_PING ? dmChannel : null) }, members: { fetch: findMember } };
	const channel =
	{
		id: THREAD, name: 'A quiet inn', guild, parent: { id: PARENT }, archived, isThread: () => true, toString: () => `<#${THREAD}>`,
		send: async (post) =>
		{
			if (noSummary && post.embeds)
				throw new Error('No summary');
			if (noBreak && post === SCENE_BREAK)
				throw new Error('No break');
			// A summary takes longer to arrive than a scene break, so a break that doesn't wait for it comes first
			if (post.embeds)
				await new Promise(resolve => setTimeout(resolve, 5));
			thread.push(post);
			channel.archived = false;
		},
		setArchived: async (value) =>
		{
			if (noArchive)
				throw new Error('No archiving');
			channel.archived = value;
			archivings.push(thread.length);
		},
	};

	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(ChannelMeta, 'findOne', async () => ({ userOwner: owners }));
	t.mock.method(MsgUtils, 'getRoleplayData', async (_, message) => { around = message?.url ?? null; return names && makeRoleplay(names, truncated); });
	CharUtils.charCache = characters;
	config.FEATURES.AWARDS.SCENE = award ? 'on' : shadow ? 'shadow' : 'off';
	const channels = { fetch: async () =>
	{
		// The comparison may only start once the scene is closed
		if (shadow)
			assert.equal(thread.at(-1), SCENE_BREAK);
		if (shadow === 'fails')
			throw new Error('No debug channel');
		return { send: async (post) => { debug.push(post); } };
	} };

	let error = null;
	try { await command.autoClose({ channel, guild, url: CLICKED, client: { commands: new Map(), channels } }, force); }
	catch (err) { error = err; }
	return { dm, thread, debug, error, around, channel, archivings };
}

/// The fields of every embed in a list of posts, as [{ name, value }]
const fieldsOf = (posts) => posts.flatMap(post => post.embeds ?? []).flatMap(embed => embed.data.fields ?? []);

/// Alder and Corin Vale, under the names of their characters, on two days
const FULL_NAMES = [{ name: 'Alder', user: ALDER }, { name: 'Corin Vale', user: CORIN, date: '2026-01-02' }];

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
	const { dm, thread, error, around } = await closeScene(t, { names: [{ name: 'Alder', user: ALDER }, { name: 'Corin Vale', user: CORIN }] });
	assert.equal(error, null);
	// An archived thread closes its latest scene
	assert.equal(around, null);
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

// The DMs already have their post by then, so without a break the same RP could be awarded again. The error is still passed on,
// and reported with a link
test('a summary that fails still leaves a scene break', async (t) =>
{
	t.mock.method(console, 'error', () => {});	// The fault is logged too
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, noSummary: true });
	assert.equal(error?.message, 'No summary');
	assert.equal(dm.length, 1);
	assert.deepEqual(thread, [SCENE_BREAK]);
	assert.equal(debug.length, 1);
	assert.match(debug[0].embeds[0].description, /No summary/);
	assert.deepEqual(debug[0].embeds[0].fields.map(field => field.value), [`<#${THREAD}>`, CLICKED, 'auto-close']);
});

// For example, when the scene was closed already, or only has short posts. Nothing is posted but the report
test('a scene without roleplay is not closed, and reported', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { dm, thread, debug, error } = await closeScene(t, { names: null });
	assert.match(error?.message, /^No roleplay to award/);
	assert.deepEqual([dm, thread], [[], []]);
	assert.equal(debug.length, 1);
	assert.match(debug[0].embeds[0].description, /No roleplay to award/);
});

// Such as one short goodbye after the scene was closed. The DMs would get a post without any characters
test('a scene where everyone wrote too little to be counted is not closed', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { dm, thread, error } = await closeScene(t, { names: [{ name: 'Alder', user: ALDER, length: 60 }] });
	assert.match(error?.message, /^No roleplay to award/);
	assert.deepEqual([dm, thread], [[], []]);
});

// --- The thread ---

// The bot's posts open the thread, so it is archived again after the last one
test('an archived thread is archived again after the scene break', async (t) =>
{
	const { thread, channel, archivings, error } = await closeScene(t, { names: TWO_NAMES, archived: true });
	assert.equal(error, null);
	assert.equal(thread.at(-1), SCENE_BREAK);
	assert.deepEqual([channel.archived, archivings], [true, [thread.length]]);
});

// As with "Conclude Scene (Auto)", where players may still be writing
test('a thread that wasn\'t archived stays open', async (t) =>
{
	const { channel, archivings } = await closeScene(t, { names: TWO_NAMES });
	assert.deepEqual([channel.archived, archivings], [false, []]);
});

// The break did arrive, and it opened the thread
test('the thread is archived again if the summary fails', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { channel, error } = await closeScene(t, { names: TWO_NAMES, archived: true, noSummary: true });
	assert.equal(error?.message, 'No summary');
	assert.equal(channel.archived, true);
});

// The scene is closed by then, so nothing is taken back. Someone can archive the thread by hand
test('a thread that can\'t be archived again is only reported', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, archived: true, noArchive: true });
	assert.equal(error, null);
	assert.deepEqual([dm.length, thread.at(-1), debug.length], [1, SCENE_BREAK, 1]);
	assert.deepEqual(debug[0].embeds[0].fields.map(field => field.value), [`<#${THREAD}>`, CLICKED, 'archive']);
});

// Someone archives the thread while /scene waits for the players' answer. Both would send the DMs a post
test('a scene that is being closed already isn\'t closed a second time', async (t) =>
{
	Mutex.lock(THREAD);
	t.after(() => Mutex.unlock(THREAD));
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, archived: true });
	assert.deepEqual([dm, thread, debug, error], [[], [], [], null]);
	assert.ok(Mutex.test(THREAD), 'The other command\'s lock stays');
});

// Otherwise /scene couldn't be used in that channel until the bot restarts
for (const noSummary of [false, true])
{
	test(`the channel is unlocked after ${noSummary ? 'a failed' : 'a'} close`, async (t) =>
	{
		t.mock.method(console, 'error', () => {});
		await closeScene(t, { names: TWO_NAMES, noSummary });
		assert.ok(!Mutex.test(THREAD));
	});
}

// Only the live bot does it, because DEV is on the same server. The last message shows whether there is anything to close: after a closed scene it is the bot's break
test('only the live bot closes the scene of an archived thread', async (t) =>
{
	t.mock.method(ChannelMeta, 'findOne', async () => ({ awardsExp: true }));
	t.mock.method(TableMeta, 'findOne', async () => null);
	t.after(((before) => () => { config.PRODUCTION = before; })(config.PRODUCTION));
	for (const [isLive, isBot, expected] of [[true, false, 1], [true, true, 0], [false, false, 0]])
	{
		config.PRODUCTION = isLive;
		const closed = [], message = { author: { bot: isBot } };
		const scene = { autoClose: async (...given) => { closed.push(given); } };
		const client = { users: { fetch: async () => null }, commands: new Map([[`scene${config.DEV ? 'dev' : ''}`, scene]]) };
		const thread = { id: THREAD, name: '🗣 A quiet inn', archived: true, isThread: () => true, parent: { id: PARENT, name: '🗣 inn' },
			messages: { fetch: async () => ({ first: () => message }) } };
		await threadUpdate.execute(client, { archived: false }, thread);
		assert.deepEqual(closed, Array(expected).fill([message]));
	}
});

// --- Channels with an owner ---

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
	const { dm, thread, error, around } = await closeScene(t, { names: TWO_NAMES, owners: [ALDER], force: true });
	assert.equal(error, null);
	// The scene around the clicked message, not the latest one
	assert.equal(around, CLICKED);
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

// --- The award file (types/scene/award.js) ---

/// The award in a post's file
const awardOf = ({ files: [file] }) => { assert.equal(file.name, 'award.json'); return JSON.parse(file.attachment.toString()); };

// The file has what the post shows, with the two names merged. The debug channel only hears of problems
test('the approval post gets an award file', async (t) =>
{
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, award: true });
	assert.equal(error, null);
	assert.equal(thread.at(-1), SCENE_BREAK);
	assert.deepEqual(debug, []);

	assert.equal(dm.length, 1);
	assert.ok(!fieldsOf(dm).some(field => field.value.includes('[Data]')), 'The file replaces the Data links');
	assert.equal(dm[0].embeds[0].data.description, AUTO_TEXT);
	assert.deepEqual(dm[0].components[0].components.map(button => button.label), ['Approve', 'Reject', 'Edit', 'Note']);
	const { type, status, sources, participants } = awardOf(dm[0]);
	assert.deepEqual([type, status, sources], ['scene', 'pending', [{ channel: THREAD, start: 'start' }]]);
	assert.deepEqual(participants.map(p => [p.char, p.user, p.level, p.names]),
		[['Corin Vale', CORIN, 6, ['Corin', 'Corin Vale']], ['Alder', ALDER, 5, ['Alder']]]);
	assert.deepEqual(participants[0].rp, { posts: 20, length: 10000, days: 2, dates: ['2026-01-01', '2026-01-02'] });
	// What the live bot would pay, with the multiplier the post shows
	for (const p of participants)
	{
		assert.ok(p.mult > 0);
		assert.equal(p.reward.xp.calc, ExpUtils.calculateRoleplayExp(p.level, p.mult));
		assert.ok(fieldsOf(dm).find(field => field.name.startsWith(p.char)).value.includes(`\`${p.mult}x\` Cap`));
	}
});

// The posts are approved separately, so each file must have exactly the characters on its own post. The DMs are pinged once
test('each post of a long scene has a file with its own characters', async (t) =>
{
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: `Guest ${i + 1}`, user: ALDER, level: 5 }));
	const { dm, error } = await closeScene(t, { names: characters, characters, award: true });
	assert.equal(error, null);
	assert.ok(dm.length > 1, 'The scene should take more than one post');
	const everyone = dm.flatMap(post =>
	{
		const shown = fieldsOf([post]).map(field => field.name).filter(name => !['Scene', 'Approval'].includes(name));
		const own = awardOf(post).participants;
		assert.deepEqual(own.map(p => `${p.char} (${p.level})`), shown);
		return own;
	});
	assert.equal(new Set(everyone.map(p => p.char)).size, 30);
	assert.equal(dm.filter(post => post.content).length, 1);
});

// --- The warnings and the closing time ---

/// The color of a post with a warning
const ORANGE = 0xE67E22;

/// What is at the top of a post if the only warning there is that the scene closed by itself, and that warning in the award file
const AUTO_TEXT = `### ⚠️ Warnings\n- Auto-closed (unconfirmed)\n${LAYOUT.SPACER}`, AUTO_ISSUE = { code: 'CLOSE.AUTO', data: {} };

// Nobody was asked anything, so the DMs should look twice. Nothing else was unusual
test('the DMs are warned that a scene closed by itself', async (t) =>
{
	const { dm: [post] } = await closeScene(t, { names: FULL_NAMES, award: true });
	const { color, description, fields } = post.embeds[0].data;
	assert.deepEqual([color, description], [ORANGE, AUTO_TEXT]);
	assert.deepEqual(fields.map(field => field.name), ['Corin Vale (6)', 'Alder (5)', 'Scene', 'Approval']);
	const award = awardOf(post);
	assert.deepEqual([award.closure, award.issues], [{ mode: 'archive', by: null }, [AUTO_ISSUE]]);
});

// The scene's warnings are a list at the top, and who wrote too little is marked on the line that says how much they wrote
test('the DMs are warned about an unusual scene', async (t) =>
{
	const names = [{ name: 'Alder', user: ALDER }, { name: 'Brann', user: ALDER, length: 300 }];
	const characters = [...CHARACTERS, { name: 'Brann', user: ALDER, level: 3 }];
	const { dm: [post] } = await closeScene(t, { names, characters, truncated: true, award: true });
	const { color, description, fields } = post.embeds[0].data;
	assert.equal(color, ORANGE);
	assert.equal(description, `### ⚠️ Warnings\n- Auto-closed (unconfirmed)\n- Only partly read: RP\n- Only one player\n${LAYOUT.SPACER}`);
	assert.deepEqual(fields.map(field => field.name), ['Alder (5)', 'Brann (Skip)', 'Scene', 'Approval']);
	assert.ok(!fields[0].value.includes('Low RP'));
	assert.ok(fields[1].value.endsWith('**Length:** `300` ⚠️ Low RP'), fields[1].value);
	assert.deepEqual(awardOf(post).issues.map(({ code }) => code), ['CLOSE.AUTO', 'SOURCE.TRUNCATED', 'PART.SOLO', 'RP.INSUFFICIENT']);
});

// The warning is below what they wrote. If nobody can be looked up, there is no warning, and the scene closes all the same
test('an NPC gets a warning if their player has no role for it', async (t) =>
{
	t.mock.method(console, 'error', () => {});	// Who can't be looked up is logged
	const [NPC_ROLE] = config.role.npcRoles, [LEGACY_ROLE] = config.role.legacyRoles;
	const names = [...FULL_NAMES, { name: 'Innkeeper', user: DORAN }];
	for (const [roles, isWarned] of [[[], true], [[config.role.Staff], true], [[NPC_ROLE], false], [[LEGACY_ROLE], false], [null, false]])
	{
		// Alder and Corin have no role either, but they aren't NPCs
		const { dm: [post], debug } = await closeScene(t, { names, award: true, roles: roles && { [ALDER]: [], [CORIN]: [], [DORAN]: roles } });
		const { description, fields } = post.embeds[0].data;
		assert.deepEqual([description, debug], [AUTO_TEXT, []]);
		const warned = fields.filter(field => field.value.includes('⚠️ No NPC role'));
		assert.deepEqual(warned.map(field => field.name), isWarned ? ['Innkeeper (NPC)'] : []);
		assert.ok(warned.every(field => /\*\*Length:\*\* `\d+`\n⚠️ No NPC role$/.test(field.value)));
		assert.deepEqual(awardOf(post).issues, [AUTO_ISSUE, ...(isWarned ? [{ code: 'PART.NO_NPC_ROLE', data: { user: DORAN, char: 'Innkeeper' } }] : [])]);
	}
});

// Only worth knowing, so it is a note and not a warning. It is about any player, and an NPC of theirs gets nothing about roles
test('the DMs see which players aren\'t on the server', async (t) =>
{
	const names = [...FULL_NAMES, { name: 'Innkeeper', user: DORAN }];
	const { dm: [post] } = await closeScene(t, { names, award: true, roles: { [ALDER]: [] } });
	const { description, fields } = post.embeds[0].data;
	assert.equal(description, AUTO_TEXT);
	assert.deepEqual(fields.filter(field => /\*\*Length:\*\* `\d+`\nℹ️ Not in server$/.test(field.value)).map(field => field.name), ['Corin Vale (6)', 'Innkeeper (NPC)']);
	assert.deepEqual(awardOf(post).issues.map(({ code, data }) => [code, data.user]), [['CLOSE.AUTO', undefined], ['PART.NOT_IN_SERVER', CORIN], ['PART.NOT_IN_SERVER', DORAN]]);
});

// Nobody can be asked when a scene closes by itself. An unknown player has no roles to look up, so that is their only warning
test('the DMs are warned about an unknown player', async (t) =>
{
	const { dm: [post] } = await closeScene(t, { names: [...FULL_NAMES, { name: 'Stranger', user: null }], award: true });
	const { fields } = post.embeds[0].data;
	const stranger = fields.find(field => field.name === 'Stranger (Skip)');
	assert.match(stranger.value, /\*\*Length:\*\* `\d+`\n⚠️ Unknown player$/);
	assert.deepEqual(awardOf(post).issues, [AUTO_ISSUE, { code: 'PART.UNKNOWN_USER', data: { user: 'Unknown', char: 'Stranger' } }]);
});

// Nobody could be asked, so the bot chose. "Corin Bale" is close to Corin Vale. "Corin" can only be Corin Vale, so that is a note of its own. "Zyx" is like none of the player's characters, and so an NPC who waits for a choice
test('the DMs see where the bot had to choose who someone is', async (t) =>
{
	const characters = [...CHARACTERS, { name: 'Brann', user: CORIN, level: 3 }];
	const { dm: [post] } = await closeScene(t, { names: [...TWO_NAMES, { name: 'Corin Bale', user: CORIN }, { name: 'Zyx', user: CORIN }], characters, award: true });
	const { fields } = post.embeds[0].data;
	const lastLine = (name) => fields.find(field => field.name === name).value.split('\n').at(-1);
	assert.match(fields.find(field => field.name === 'Corin Vale (6)').value, /\nℹ️ Unsure match: `Corin Bale`\nℹ️ Partial Match: `Corin`$/);
	assert.equal(lastLine('Zyx (NPC)'), 'ℹ️ No close match');
	assert.ok(!lastLine('Alder (5)').includes('ℹ️'));
	const award = awardOf(post);
	assert.deepEqual(award.closure.guesses, [{ user: CORIN, name: 'Corin', char: 'Corin Vale', isPartial: true }, { user: CORIN, name: 'Corin Bale', char: 'Corin Vale' }, { user: CORIN, name: 'Zyx', char: 'Zyx' }]);
	assert.equal(award.participants.find(p => p.char === 'Zyx').reward.rpp.calc, 0);
});

// "Des" fits two characters, and the percentage decided. The DMs see who else it could be
test('the DMs see the other character a name could be', async (t) =>
{
	const characters = [...CHARACTERS, { name: 'Desmond', user: CORIN, level: 3 }, { name: 'Desdemona', user: CORIN, level: 4 }];
	const { dm: [post] } = await closeScene(t, { names: [{ name: 'Alder', user: ALDER }, { name: 'Des', user: CORIN }], characters, award: true });
	const field = post.embeds[0].data.fields.find(({ name }) => name === 'Desmond (3)');
	assert.equal(field.value.split('\n').at(-1), 'ℹ️ Unsure match: `Des` (or `Desdemona`)');
	assert.deepEqual(awardOf(post).closure.guesses, [{ user: CORIN, name: 'Des', char: 'Desmond', other: 'Desdemona' }]);
});

// Any name becomes a player's only character, so the note says that instead of the name. It doesn't matter how alike the names are, if it isn't sure
for (const name of ['Corin Bale', 'Zyx'])
{
	test(`the DMs see that ${name} became the player's only character`, async (t) =>
	{
		const { dm: [post] } = await closeScene(t, { names: [{ name: 'Alder', user: ALDER }, { name, user: CORIN }], award: true });
		const { fields } = post.embeds[0].data;
		assert.equal(fields.find(field => field.name === 'Corin Vale (6)').value.split('\n').at(-1), 'ℹ️ Matched user\'s only character');
		assert.deepEqual(awardOf(post).closure.guesses, [{ user: CORIN, name, char: 'Corin Vale', isOnly: true }]);
	});
}

// DMs decide each post on its own, so what is about the whole scene is on all of them, and what is about one character only on theirs
test('every post of a long scene has the warnings that are about it', async (t) =>
{
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: `Guest ${i + 1}`, user: ALDER, level: 5 }));
	const names = characters.map((one, i) => ({ ...one, length: i === 29 ? 300 : 5000 }));
	const { dm } = await closeScene(t, { names, characters, award: true });
	assert.ok(dm.length > 1, 'The scene should take more than one post');
	for (const post of dm)
	{
		const { color, description, fields } = post.embeds[0].data;
		assert.equal(color, ORANGE);
		assert.ok(description.includes('- Auto-closed (unconfirmed)\n- Only one player'));
		const isLowHere = awardOf(post).participants.some(p => p.char === 'Guest 30');
		assert.equal(fields.some(field => field.value.includes('Low RP')), isLowHere);
		assert.equal(awardOf(post).issues.some(({ code }) => code === 'RP.INSUFFICIENT'), isLowHere);
	}
});

// Discord puts the time behind the footer. Every post of a long scene has one. The time is there without a file too
test('the approval post says when the scene was closed', async (t) =>
{
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: `Guest ${i + 1}`, user: ALDER, level: 5 }));
	for (const award of [true, false])
	{
		const { dm } = await closeScene(t, award ? { names: characters, characters, award } : { names: TWO_NAMES });
		for (const post of dm)
		{
			const { footer, timestamp, title } = post.embeds[0].data;
			assert.match(footer.text, /^ProcTime: .* seconds\.\nScene auto-closed$/);
			assert.ok(title.endsWith('Scene Auto-Closed'));
			if (award)
				assert.equal(Date.parse(timestamp), awardOf(post).loggedAt);
			else
				assert.ok(Math.abs(Date.now() - Date.parse(timestamp)) < 60 * 1000);
		}
	}
});

// The post is sent as before, without the file, and the debug channel gets the reason and the award
test('a file that can\'t be sent is left out, and reported', async (t) =>
{
	t.mock.method(console, 'error', () => {});	// The fault is logged too
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, award: 'refused' });
	assert.equal(error, null);
	assert.deepEqual([dm.length, dm[0].files], [1, undefined]);
	// Its buttons then work from the links
	assert.equal(fieldsOf(dm).filter(field => field.value.includes('[Data]')).length, 2);
	assert.equal(thread.at(-1), SCENE_BREAK);
	assert.equal(debug.length, 1);
	assert.match(debug[0].embeds[0].description, /No files here/);
	assert.equal(awardOf(debug[0]).participants.length, 2);
});

// The live bot is said to pay 1 exp to everyone. The buttons use the live result, so a file that says something else must not go out
test('there is no file if the new code gets another result', async (t) =>
{
	t.mock.method(ExpUtils, 'calculateRoleplayExp', () => 1);
	const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, award: true });
	assert.equal(error, null);
	assert.deepEqual([dm.length, dm[0].files], [1, undefined]);
	assert.equal(thread.at(-1), SCENE_BREAK);
	assert.equal(debug.length, 1);
	assert.equal(debug[0].embeds[0].title, 'Scene shadow: different');
	assert.match(debug[0].embeds[0].description, /has no award file/);
});

// --- When posting fails ---

// Nothing in the thread, so the scene can be closed again. The report links to the channel and to the last message
for (const award of [true, false])
{
	test(`a scene whose approval post can't be sent stays open, ${award ? 'with' : 'without'} a file`, async (t) =>
	{
		t.mock.method(console, 'error', () => {});
		const { dm, thread, debug, error } = await closeScene(t, { names: TWO_NAMES, dmFails: 0, award });
		assert.equal(error?.message, 'No posts here');
		assert.deepEqual([dm, thread], [[], []]);
		assert.deepEqual(debug.at(-1).embeds[0].fields.map(field => field.value), [`<#${THREAD}>`, CLICKED, 'auto-close']);
	});
}

// Otherwise closing the scene again would award the characters on the first post twice
test('if a later post of a long scene can\'t be sent, the first is deleted again', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: `Guest ${i + 1}`, user: ALDER, level: 5 }));
	const { dm, thread, error } = await closeScene(t, { names: characters, characters, dmFails: 1, award: true });
	assert.equal(error?.message, 'No posts here');
	assert.deepEqual([dm, thread], [[], []]);
});

// Without a break the scene is still open, so for the same reason the DMs' post may not stay
test('if the scene break can\'t be sent, the approval post is deleted again', async (t) =>
{
	t.mock.method(console, 'error', () => {});
	const { dm, debug, error } = await closeScene(t, { names: TWO_NAMES, noBreak: true });
	assert.equal(error?.message, 'No break');
	assert.deepEqual([dm.length, debug.length], [0, 1]);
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
		deferReply: async ({ flags }) => { steps.push(flags ? 'private' : 'public'); },
		editReply: async ({ content }) => { steps.push(content); },
	});
	assert.deepEqual(steps, ['private', [message, true], 'Scene closed.']);
});
