/// Tests for closing a scene with /scene and from the message menu: officially, as a test, and when something breaks. What is on the
/// approval post is tested in closeScene.test.js. Discord, the databases, the roleplay and the answers are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', NEWCOMER = '100000000000000003', STAFF = '100000000000000009';
const CHANNEL = '200000000000000001';
/// The link to the scene's last message
const END = 'https://example.com/end';
const SCENE_BREAK = '``` ```';
const CHARACTERS = [{ name: 'Alder', user: ALDER, level: 5 }];

// The scene code sets up the RPP service and reads every character when it loads, so both are replaced first. The made-up key
// also makes sure that no test can reach anyone's real balance
process.env.UBTOKEN = 'test';
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => CHARACTERS;

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const Activity = require('../../utilities/activityUtils.js');
const ChanUtils = require('../../utilities/channelUtils.js');
const CharUtils = require('../../utilities/charUtils.js');
const ExpUtils = require('../../utilities/expUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const { LAYOUT } = require('../../utilities/awards/constants.js');
const Questions = require('../../utilities/awards/closingPrompts.js');
const command = require('../../handlers/commands/cmd_EndScene.js');

/// The real one, because close() replaces it
const { confirmDialog } = Prompt;
const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;

/// A scene with a character of level 5, and an NPC whose player has no characters. @length: How much each wrote
function makeRoleplay(length = 10000)
{
	const written = () => ({ length, posts: 10, t: true, chan: [CHANNEL], dates: { '2026-01-01': {} } });
	return { 0: { char: { Alder: { uId: ALDER, t: true }, Innkeeper: { uId: NEWCOMER, t: true } } }, tupperMap: {},
			 [ALDER]: { char: { Alder: written() } }, [NEWCOMER]: { char: { Innkeeper: written() } },
			 start: 'https://example.com/start', end: END };
}

///
/// Close the scene with the command.
///   fromMenu   whether it is run from the message menu, on a message in the scene
///   choice     the answer to "Close this scene for real?": 'official', 'test', 'approval' or null
///   isPrivate  the "private" option, which only DEV has
///   by         who runs it
///   confirmed  whether the players confirm
///   clicks     who clicks on the players' question, in order, instead of confirmed: [{ by, button, roles }]. After them, the time is up
///   breaks     what fails: 'dm' the DMs' channel, 'break' the scene break, or 'read' reading the roleplay
///   written    what there is to award: 'nothing', or 'little' if everyone wrote too little to be counted. Otherwise a whole scene
///   wrong      whether it is run in a channel that isn't for roleplay
/// → { dm, channel, debug, answered, reply, seen, asked, isPrivate, error, active }: the posts in the DMs' channel, in the scene's channel and in the
///   debug channel, who gave an answer that counted, the command's last reply, what only the person who ran it was sent, what was asked, whether the reply is private, the
///   error, and whether the channel's activity was updated
///
async function close(t, { fromMenu = false, choice = 'official', isPrivate = false, by = ALDER, confirmed = true, clicks = null, breaks = null, written = null, wrong = false } = {})
{
	const dm = [], posts = [], debug = [], seen = [], asked = [], answered = [];
	let reply = {}, active = false;
	const dmChannel = { send: async (post) =>
	{
		if (breaks === 'dm')
			throw new Error('No posts here');
		dm.push(post);
		return { url: `https://example.com/dm/${dm.length}`, delete: async () => { dm.splice(dm.indexOf(post), 1); } };
	} };
	const guild = { channels: { resolve: (id) => (id === DM_PING ? dmChannel : null) } };
	const channel = { id: CHANNEL, name: 'A quiet inn', guild, isThread: () => false, toString: () => `<#${CHANNEL}>`, send: async (post) =>
	{
		if (breaks === 'break')
			throw new Error('No break');
		posts.push(post);
	} };
	// The players' question. Each click goes through the filter of the code that waits for it, and is an answer if that lets it through
	const question = { id: '700', delete: async () => {}, edit: async () => {}, createMessageComponentCollector: ({ filter }) =>
	{
		const on = {};
		let isStopped = false;
		const run = async () =>
		{
			for (const { by: user, button, roles = [] } of clicks)
			{
				const one = { customId: button, message: { id: '700' }, user: { id: user }, member: { roles: { cache: new Set(roles) } }, deferUpdate: () => {} };
				if (isStopped || !filter(one))
					continue;
				answered.push(user);
				await on.collect(one);
			}
			on.end();
		};
		setImmediate(run);
		return { on: (name, listener) => { on[name] = listener; }, stop: () => { isStopped = true; } };
	} };
	const interaction = {
		id: '500', guild, channel, user: { id: by, toString: () => `<@${by}>` }, options: { getBoolean: () => isPrivate },
		client: { commands: new Map(), channels: { fetch: async () => ({ send: async (post) => { debug.push(post); } }) } },
		isContextMenuCommand: () => fromMenu,
		deferReply: async ({ flags }) => { interaction.ephemeral = Boolean(flags); },
		editReply: async (view) => { reply = { ...reply, ...view }; return reply; },
		followUp: async (view) => { if (view.flags) seen.push(view.content); return question; },
	};

	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	t.mock.method(ChanUtils, 'isDuelRPChannel', () => false);
	t.mock.method(ChanUtils, 'isRoleplayChannel', () => !wrong);
	t.mock.method(ChanUtils, 'isRoleplayThread', () => false);
	t.mock.method(ChanUtils, 'isRPExpEligible', async () => true);
	t.mock.method(MsgUtils, 'getRoleplayData', async () => { if (breaks === 'read') throw new Error('No messages'); return written === 'nothing' ? null : makeRoleplay(written === 'little' ? 60 : undefined); });
	// With clicks, the real question is asked
	t.mock.method(Prompt, 'confirmDialog', async (...args) => { asked.push('players'); return clicks ? await confirmDialog(...args) : confirmed; });
	t.mock.method(Questions, 'askCloseType', async (_, type) => { asked.push(type); return choice; });
	t.mock.method(Activity, 'updateActivity', async () => { active = true; });
	CharUtils.charCache = CHARACTERS;

	let error = null;
	try { await command.execute(interaction, fromMenu ? { id: '1', url: 'https://example.com/clicked' } : null); }
	catch (thrown) { error = thrown; }
	assert.equal(Mutex.test(CHANNEL), false, 'The channel should never stay locked');
	return { dm, channel: posts, debug, answered, reply, seen, asked, isPrivate: interaction.ephemeral, error, active };
}

/// The title of the command's last reply, or null if it has no embed
const titleOf = ({ reply }) => reply.embeds?.[0]?.data.title ?? null;

test('/scene sends the scene to the DMs, and posts the scene break', async (t) =>
{
	const closed = await close(t);
	assert.deepEqual([closed.error, closed.debug, closed.asked], [null, [], ['players']]);
	assert.deepEqual([closed.dm.length, closed.channel, closed.isPrivate, closed.active], [1, [SCENE_BREAK], false, true]);
	assert.doesNotMatch(closed.dm[0].content, /Test close/);
});

/// The DMs' post: its description, and the names of its fields
const viewOf = ({ dm: [post] }) => [post.embeds[0].data.description, post.embeds[0].data.fields.map(field => field.name)];

// Whoever took part may close it, and when is behind the footer's last word
test('/scene by a player has no warnings, and says when it was closed', async (t) =>
{
	const closed = await close(t);
	assert.deepEqual(viewOf(closed), [LAYOUT.SPACER, ['Alder (5)', 'Innkeeper (NPC)', 'Scene', 'Approval']]);
	const { footer, timestamp } = closed.dm[0].embeds[0].data;
	assert.match(footer.text, /^ProcTime: .* seconds\.\nClosed$/);
	assert.ok(Math.abs(Date.now() - Date.parse(timestamp)) < 60 * 1000);
});

// From the message menu it is staff, who usually didn't take part, so that is only a note
test('the DMs see if someone else closed the scene', async (t) =>
{
	const command = await close(t, { by: STAFF });
	assert.deepEqual(viewOf(command), [`### ⚠️ Warnings\n- Closed by non-participant <@${STAFF}>\n${LAYOUT.SPACER}`, ['Alder (5)', 'Innkeeper (NPC)', 'Scene', 'Approval']]);

	const menu = await close(t, { by: STAFF, fromMenu: true });
	assert.deepEqual(viewOf(menu), [`**ℹ️ Info**\n- Force close by <@${STAFF}>\n${LAYOUT.SPACER}`, ['Alder (5)', 'Innkeeper (NPC)', 'Scene', 'Approval']]);
	assert.equal(menu.dm[0].embeds[0].data.color, undefined);
});

test('/scene that the players don\'t confirm is canceled, without a report', async (t) =>
{
	const closed = await close(t, { confirmed: false });
	assert.equal(closed.error, 'Command cancelled.');
	assert.deepEqual([closed.dm, closed.channel, closed.debug], [[], [], []]);
});

// The scene has two players. One of them is enough, and so is whoever ran the command or Staff. The clicks after the first answer change nothing
test('one answer decides whether /scene goes on', async (t) =>
{
	const OTHER = '100000000000000004', later = { by: NEWCOMER, button: '👎' };
	for (const first of [{ by: ALDER }, { by: NEWCOMER }, { by: STAFF }, { by: OTHER, roles: [config.role.Staff] }])
	{
		const yes = await close(t, { by: STAFF, clicks: [{ ...first, button: '👍' }, later] });
		assert.deepEqual([yes.error, yes.answered, yes.dm.length], [null, [first.by], 1]);
		const no = await close(t, { by: STAFF, clicks: [{ ...first, button: '👎' }] });
		assert.deepEqual([no.error, no.answered, no.dm.length], ['Command cancelled.', [first.by], 0]);
	}
	// Someone who has nothing to do with it can't answer. Without an answer, it goes on once the time is up
	const stranger = await close(t, { by: STAFF, clicks: [{ by: OTHER, button: '👎' }] });
	assert.deepEqual([stranger.error, stranger.answered, stranger.dm.length], [null, [], 1]);
});

test('/scene in the wrong channel is refused, without a report', async (t) =>
{
	const closed = await close(t, { wrong: true });
	assert.match(closed.error, /Not an RP channel/);
	assert.deepEqual([closed.dm, closed.channel, closed.debug], [[], [], []]);
});

// It used to answer with a scene break, as if it had closed something. The channel's activity stays too, because no scene ended
for (const written of ['nothing', 'little'])
{
	test(`there is no scene to close if there is ${written} to award`, async (t) =>
	{
		for (const fromMenu of [false, true])
		{
			const closed = await close(t, { written, fromMenu });
			assert.deepEqual([titleOf(closed), closed.reply.content, closed.error], ['No Scene To Close', '', null]);
			assert.deepEqual([closed.dm, closed.channel, closed.seen, closed.debug, closed.asked, closed.active], [[], [], [], [], [], false]);
		}
	});
}

// Another scene may be going on, so only the staff member sees the break
test('closing officially from the message menu posts nothing in the channel', async (t) =>
{
	const closed = await close(t, { fromMenu: true });
	assert.deepEqual([closed.error, closed.asked, closed.isPrivate], [null, ['scene'], true]);
	assert.deepEqual([closed.dm.length, closed.channel, closed.seen], [1, [], [SCENE_BREAK]]);
});

// The exp is what level 5 earns for the full multiplier, and the NPC's player gets RPP
test('a test shows what the scene would earn, and posts nothing', async (t) =>
{
	const closed = await close(t, { fromMenu: true, choice: 'test' });
	assert.equal(titleOf(closed), 'Scene Test');
	const { description } = closed.reply.embeds[0].data;
	assert.ok(description.includes(`**Alder** (5) <@${ALDER}> - \`${ExpUtils.calculateRoleplayExp(5, 1)}\`xp`));
	assert.match(description, /\*\*Innkeeper\*\* \(NPC\).*`1000`/);
	assert.deepEqual([closed.dm, closed.channel, closed.seen, closed.debug, closed.active], [[], [], [], [], false]);
});

test('a test with approval sends the DMs a post that says so, and links to it', async (t) =>
{
	const closed = await close(t, { fromMenu: true, choice: 'approval' });
	assert.equal(titleOf(closed), 'Scene Test');
	assert.equal(closed.dm.length, 1);
	assert.match(closed.dm[0].content, /Test close, the scene is still open/);
	assert.match(closed.reply.embeds[0].data.description, /\[Open it\]\(https:\/\/example\.com\/dm\/1\)/);
	assert.deepEqual([closed.dm[0].files.length, closed.channel, closed.seen, closed.active], [1, [], [], false]);
});

test('no answer to "for real?" cancels', async (t) =>
{
	const closed = await close(t, { fromMenu: true, choice: null });
	assert.equal(titleOf(closed), 'Scene Canceled');
	assert.deepEqual([closed.dm, closed.channel, closed.debug, closed.error], [[], [], [], null]);
});

// Nobody else sees it, so the players aren't asked to confirm
test('/scene with "private" is a test', { skip: !config.DEV }, async (t) =>
{
	const closed = await close(t, { isPrivate: true });
	assert.deepEqual([titleOf(closed), closed.isPrivate, closed.asked], ['Scene Test', true, []]);
	assert.deepEqual([closed.dm, closed.channel], [[], []]);
});

// The scene stays open: no break, and no approval post either. The report links to the channel, and to the last message if it is known
for (const [breaks, link] of [['dm', END], ['break', END], ['read', null]])
{
	test(`a scene that can't be closed stays open, and is reported: ${breaks}`, async (t) =>
	{
		const closed = await close(t, { breaks });
		assert.deepEqual([titleOf(closed), closed.error, closed.active], ['Scene Not Closed', null, false]);
		assert.deepEqual([closed.dm, closed.channel], [[], []]);
		assert.deepEqual(closed.debug.at(-1).embeds[0].fields.map(field => field.value), [`<#${CHANNEL}>`, ...(link ? [link] : []), 'close']);
	});
}

// Its buttons would do nothing without the award. createSceneAward reports why, so there is no second report
test('a scene whose award can\'t be made stays open, and is reported once', async (t) =>
{
	t.mock.method(ExpUtils, 'calculateRoleplayExp', () => 1);
	const closed = await close(t);
	assert.deepEqual([titleOf(closed), closed.error, closed.active], ['Scene Not Closed', null, false]);
	assert.deepEqual([closed.dm, closed.channel, closed.debug.length], [[], [], 1]);
	assert.match(closed.debug[0].embeds[0].description, /stays open/);
});
