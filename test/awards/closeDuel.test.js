/// Tests for closing a whole duel with the live code: what is posted where, for a normal run, a test run and a cancel. Then
/// approving it, from the Data link or from the award file, and the daily cap of a duel with a file.
/// The sample duel is level 5 Alder beating level 6 Corin Vale. Discord, the level database and the answers are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags, RESTJSONErrorCodes } = require('discord.js');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChanUtils = require('../../utilities/channelUtils.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const ExpUtils = require('../../utilities/expUtils.js');
const command = require('../../handlers/commands/cmd_EndDuel.js');
const LevelUtils = require('../../utilities/levelUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const { EDIT, LAYOUT, STAGE, THUMB } = require('../../utilities/awards/constants.js');
const LedgerStore = require('../../utilities/awards/ledgerStore.js');
const { checkAward } = require('../../utilities/awards/record.js');
const StatusStore = require('../../utilities/awards/statusStore.js');
const time = require('../../utilities/awards/time.js');
const { memoryStore, memoryStatus } = require('./memoryStore.js');
const log = require('../../data/tests/duelMessages.json');

// The setting as the code read it when it loaded. Some tests change config.DEV afterwards
const LOADED_IN_DEV = config.DEV;
const ALDER = '100000000000000001', CORIN = '100000000000000002';
const RP = '200000000000000001', MECH = '200000000000000002';
const DM_PING = LOADED_IN_DEV ? config.debug.dmPing : config.chan.dmPing;
/// A message for the message menu to be run on
const MESSAGE = { id: log.messages[0].id, content: '', channel: { id: MECH, guild: { id: log.guild } } };

///
/// Close the sample duel, and collect what was posted in each channel.
///   dev         whether the bot runs in DEV
///   isPrivate   whether the command's reply is private
///   message     the message it was run on, if it came from the message menu
///   answer      how the 👍 / 👎 question is answered
///   corinHp     the HP Corin Vale has left. Above 0, both are standing and the winner is asked for
///   pick        what is picked then: a character's place in the list, 'cancel' or 'abort'
///   closeAs     from the message menu: 'official', 'test', 'testApproval', or null for no answer
///   instead     if the duel can't be closed: 'abort', 'leave', or null for no answer
///   rp          how much each player wrote
///   unknown     a character that has no level on record
///   setting     config.FEATURES.AWARDS.DUEL: "on" puts an award file on the DMs' post
///   newLevel    the level the new code finds for Alder, if it should differ from the live bot's. 0 means none on record
///               null makes looking it up fail
///   wolfPlayer  the player of the wolf, if it is a third character with a level
///   noFiles     whether the DMs' channel refuses posts with a file
///   noBreak     whether the mechanics channel refuses the scene break
///   deleted     collects the channel of each post that is deleted, for a run that ends in an error
///   pins        the pinned messages. Avrae pins the initiative while a duel is going on
///   whileAsking  run while the 👍 / 👎 question is open. It gets closeAgain(channelId), which runs /duel once more in that channel
/// → { reply, rp, mech, dm, debug, followUps, progress, closed, isClosed }: the command's reply, the posts in each channel,
///   what was sent through the command, what the reply said meanwhile, the finished duel, and whether it went through to the DMs
///
async function closeDuel(t, { dev, isPrivate = false, message = null, answer = '👍', corinHp = 0, pick = '0', closeAs = 'official',
	rp = { posts: 10, length: 5000 }, unknown = null, setting = 'off', newLevel = 5, wolfPlayer = null, noFiles = false,
	noBreak = false, deleted = [], pins = [], whileAsking = null, instead = 'leave' })
{
	// Put the settings back afterwards: every test shares the config
	const before = config.DEV, settingBefore = config.FEATURES.AWARDS.DUEL;
	config.DEV = dev;
	config.FEATURES.AWARDS.DUEL = setting;
	t.after(() => { config.DEV = before; config.FEATURES.AWARDS.DUEL = settingBefore; });

	// Channels that remember what was posted in them
	const posts = { [RP]: [], [MECH]: [], [DM_PING]: [], [config.debug.duel]: [] };
	const makeChannel = (id) => ({
		id, isThread: () => false, messages: { fetchPins: async () => ({ items: pins, hasMore: false }) },
		send: async (post) =>
		{
			if (noFiles && id === DM_PING && post.files)
				throw new Error('Missing Permissions');
			if (noBreak && id === MECH && hasBreak([post]))
				throw new Error('No scene break');
			posts[id].push(post);
			return { id: `${id}-${posts[id].length}`, url: 'https://example.com/post', delete: async () => { deleted.push(id); } };
		},
	});
	const channels = Object.fromEntries(Object.keys(posts).map(id => [id, makeChannel(id)]));
	const guild = { channels: { resolve: (id) => channels[id] }, client: { channels: { fetch: async (id) => channels[id] } } };
	Object.values(channels).forEach(channel => { channel.guild = guild; });

	// The sample duel's messages, with the parts of a Discord message that the reader uses
	const messages = log.messages.map(({ id, author, content, embed }) => ({
		id, url: `https://example.com/${id}`, embeds: embed ? [embed] : [],
		content: content.replace('<0/47 HP>', `<${corinHp}/47 HP>`),
		author: { id: author === 'avrae' ? config.bots.avrae : author },
		channel: { id: MECH, guild: { id: log.guild } },
	}));
	// The new code finds the duel by its first message
	channels[MECH].messages.fetch = async (id) => messages.find(message => message.id === id);
	const people = { 'Alder': { user: ALDER, level: 5 }, 'Corin Vale': { user: CORIN, level: 6 } };
	delete people[unknown];
	if (wolfPlayer)
		people.Wolf = { user: wolfPlayer, level: 3 };
	// Whether the players have confirmed. The new code looks the levels up after that, and the live code before
	let confirmed = false;

	t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP, MECHANICS: MECH }));
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) =>
	{
		if (newLevel === null && confirmed)
			throw new Error('No database');
		if (name === 'Alder' && newLevel !== 5 && confirmed)
			return newLevel ? { user: ALDER, level: newLevel } : null;
		return people[name] ?? null;
	});
	t.mock.method(MsgUtils, 'getRoleplayData', async () => ({ [ALDER]: rp, [CORIN]: rp, start: 'https://example.com/rp', startId: '9' }));
	// From the menu it searches around the message, and otherwise back to the last scene break
	t.mock.method(MsgUtils, 'findLastBreak', async () => ({ messages }));
	t.mock.method(MsgUtils, 'findNextBreak', async () => ({ messages }));
	t.mock.method(MsgUtils, 'findFenceposts', async () => ({ messages }));
	t.mock.method(Prompt, 'promptUserButton', async () =>
	{
		await whileAsking?.((id) => DuelUtils.processDuel({ ...interaction, channel: channels[id] }));
		confirmed = true;
		return { react: answer, user: { id: ALDER } };
	});

	const followUps = [], progress = [];
	let closed = null;
	const interaction = {
		guild, channel: channels[MECH], user: { id: ALDER }, ephemeral: isPrivate,
		editReply: async ({ content }) => { progress.push(content); }, deleteReply: async () => {},
		followUp: async (post) => { followUps.push(post); return { id: '1', url: 'https://example.com/private',
			// Answers the question it belongs to. Only the winner question has a menu instead of buttons
			awaitMessageComponent: async () =>
			{
				if (post.embeds[0].title === 'Who won the duel?')
					return { values: [pick], user: { id: ALDER } };
				const button = post.embeds[0].title === 'This duel can\'t be closed' ? instead : closeAs;
				if (!button)
					throw new Error('time');
				return { customId: button, user: { id: ALDER } };
			} }; },
	};
	const reply = await DuelUtils.processDuel(interaction, message, data => { closed = data; });
	return { reply, rp: posts[RP], mech: posts[MECH], dm: posts[DM_PING], debug: posts[config.debug.duel], followUps, progress, closed, isClosed: closed !== null };
}

/// Whether a list of posts has a scene break. That is what marks a duel as closed
const hasBreak = (posts) => posts.some(post => (post.content ?? post) === '``` ```');

// ── What is posted ──────────────────────────────────────────────────────

/// The normal way: the transcript and a scene break in the mechanics channel, the summary and the Start New Duel button
/// (with its own scene break) in the RP channel, and one post for the DMs.
test('closing a duel posts the transcript, the summary and both scene breaks', async (t) => {
	const { rp, mech, dm, isClosed } = await closeDuel(t, { dev: false });
	assert.ok(mech.length >= 2);
	assert.ok(hasBreak(mech));
	assert.equal(rp.length, 2);
	assert.ok(hasBreak(rp));
	assert.equal(dm.length, 1);
	assert.equal(isClosed, true);
});

/// DEV's "private" option is a test: the person who ran it gets the result and the transcript, and nothing is posted anywhere,
/// not even for the DMs. It isn't asked whether it is for real.
test('a private /duel in DEV posts nothing', async (t) => {
	const { reply, rp, mech, dm, followUps, isClosed } = await closeDuel(t, { dev: true, isPrivate: true });
	assert.equal(reply.embeds[0].data.title, 'Duel Test');
	assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [0, 0, 0, false]);
	// The confirmation, then the transcript
	assert.ok(followUps.length >= 2);
	assert.ok(followUps.every(post => 'flags' in post));
	assert.ok(!followUps.some(post => post.embeds[0].title === 'Close this duel for real?'));
});

/// The message menu is private too, but it closes the duel for real, on live and in DEV.
test('the message menu still closes the duel for everyone', async (t) => {
	for (const dev of [false, true])
	{
		const { rp, mech } = await closeDuel(t, { dev, isPrivate: true, message: MESSAGE });
		assert.ok(hasBreak(mech));
		assert.ok(hasBreak(rp));
	}
});

/// The DMs' post pings the Helper role on live. DEV breaks the ping on purpose.
test('the DMs\' post only pings on live', async (t) => {
	const { dm: [post] } = await closeDuel(t, { dev: LOADED_IN_DEV });
	assert.equal(post.content, `<${LOADED_IN_DEV ? '~' : '@'}&${config.role.Helper}>`);
});

/// While a duel is still going on its initiative is pinned, and it can't be closed yet.
test('a duel that is still active is refused', async (t) => {
	await assert.rejects(closeDuel(t, { dev: false, pins: [{ message: {} }] }), { message: /Duel Active/ });
});

/// A /duel that is refused must leave the lock of another one alone, which is still waiting for 👍. Otherwise a third could close the same
/// duel again. Tries one in the RP channel, and one while something is pinned
test('a refused /duel doesn\'t let the same duel be closed twice', async (t) => {
	const pins = [];
	const { dm, isClosed } = await closeDuel(t, { dev: false, pins, whileAsking: async (closeAgain) =>
	{
		await assert.rejects(closeAgain(RP), { message: /run this in the Mechanics channel/ });
		await assert.rejects(closeAgain(MECH), { message: /Already processing/ });
		pins.push({ message: {} });
		await assert.rejects(closeAgain(MECH), { message: /Duel Active/ });
		pins.pop();
		await assert.rejects(closeAgain(MECH), { message: /Already processing/ });
	} });
	// The first one still goes through, once
	assert.deepEqual([dm.length, isClosed], [1, true]);
	assert.equal(Mutex.test(MECH), false);
});

/// Without a mechanics channel, /duel is refused too. A scene being closed in the RP channel keeps its lock
test('a /duel without a mechanics channel leaves the RP channel\'s lock', async (t) => {
	Mutex.lock(RP);
	t.after(() => Mutex.unlock(RP));
	await closeDuel(t, { dev: false, whileAsking: async (closeAgain) =>
	{
		const pair = t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP, MECHANICS: 'none' }));
		await assert.rejects(closeAgain(RP), { message: /No duel found/ });
		pair.mock.restore();
	} });
	assert.equal(Mutex.test(RP), true);
});

// ── The message menu: for real or as a test ─────────────────────────────

/// A test shows the moderator the exp and the transcript. Nothing is posted anywhere, not even for the DMs, on live and in DEV.
test('a test close from the message menu posts nothing', async (t) => {
	for (const dev of [false, true])
	{
		const { reply, rp, mech, dm, followUps, isClosed } = await closeDuel(t, { dev, isPrivate: true, message: MESSAGE, closeAs: 'test' });
		assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [0, 0, 0, false]);
		assert.ok(followUps.every(post => 'flags' in post));
		assert.ok(followUps.some(post => JSON.parse(JSON.stringify(post.embeds[0])).title === 'Duel Transcript'));
		assert.equal(reply.embeds[0].data.title, 'Duel Test');
		assert.ok(reply.embeds[0].data.fields[0].value.includes('`450`xp'));
	}
});

/// In DEV, a test can still send the DMs their post, with the award file, to try approving. The duel's channels get nothing,
/// and the transcript is private, so the DMs' post has no link to it.
test('a test with approval in DEV only sends the DMs\' post', async (t) => {
	const { rp, mech, dm: [post], followUps, isClosed } = await closeDuel(t,
		{ dev: true, isPrivate: true, message: MESSAGE, closeAs: 'testApproval', setting: 'on' });
	assert.deepEqual([rp.length, mech.length, isClosed], [0, 0, true]);
	assert.ok(post.content.startsWith('🧪 Test close'));
	assert.deepEqual(post.files.map(file => file.name), ['award.json']);
	assert.equal(JSON.parse(post.files[0].attachment.toString()).sources[0].transcript, null);
	assert.ok(post.embeds[0].data.fields.some(field => field.name === 'Transcript' && field.value === 'None'));
	assert.ok(followUps.some(post => JSON.parse(JSON.stringify(post.embeds[0])).title === 'Duel Transcript'));
});

/// The button is only offered in DEV. A real close still has no test text on the DMs' post.
test('test with approval is only offered in DEV', async (t) => {
	for (const dev of [false, true])
	{
		const { followUps, dm: [post] } = await closeDuel(t, { dev, isPrivate: true, message: MESSAGE });
		const question = followUps.find(post => post.embeds[0].title === 'Close this duel for real?');
		const ids = question.components[0].components.map(button => button.data.custom_id);
		assert.equal(ids.includes('testApproval'), dev);
		assert.ok(!post.content.includes('Test'));
	}
});

/// Without an answer the duel isn't closed, because nobody said it was for real.
test('no answer to the last question closes nothing', async (t) => {
	const { reply, rp, mech, dm } = await closeDuel(t, { dev: false, isPrivate: true, message: MESSAGE, closeAs: null });
	assert.equal(reply.embeds[0].data.title, 'Duel Canceled');
	assert.deepEqual([rp.length, mech.length, dm.length], [0, 0, 0]);
});

/// Aborting posts scene breaks, so from the menu it is asked there too.
test('aborting from the message menu can be a test too', async (t) => {
	const abort = { dev: false, isPrivate: true, message: MESSAGE, corinHp: 30, pick: 'abort' };
	const tested = await closeDuel(t, { ...abort, closeAs: 'test' });
	assert.deepEqual([tested.rp.length, tested.mech.length], [0, 0]);
	const official = await closeDuel(t, abort);
	assert.ok(hasBreak(official.rp) && hasBreak(official.mech));
});

/// /duel never asks this: players can't close a duel as a test.
test('/duel doesn\'t ask whether it is for real', async (t) => {
	const { followUps } = await closeDuel(t, { dev: false });
	assert.ok(!followUps.some(post => post.embeds[0].title === 'Close this duel for real?'));
});

// ── The award file on the DMs' post ─────────────────────────────────────

/// With the setting on, the post carries the whole award: who fought, the result, the amounts, how much each wrote, and where
/// everything is. The post itself is the same as before, with its Data link, and the debug channel stays quiet.
test('with the setting on, the DMs\' post has the award file', async (t) => {
	const { dm: [post], debug, closed, isClosed } = await closeDuel(t, { dev: false, setting: 'on' });
	assert.deepEqual(post.files.map(file => file.name), ['award.json']);
	const award = checkAward(JSON.parse(post.files[0].attachment.toString()));

	assert.deepEqual([award.type, award.status, award.loggedAt], ['duel', 'pending', time.fromServerClock(closed.logDate)]);
	assert.deepEqual(award.participants.map(p => [p.char, p.user, p.win, p.reward.xp.calc, p.hp, p.maxHp]),
		[['Alder', ALDER, true, 450, 47, 55], ['Corin Vale', CORIN, false, 150, 0, 47]]);
	assert.deepEqual(award.participants[0].rp, { posts: 10, length: 5000 });
	assert.deepEqual(award.sources, [{ channel: MECH, start: log.messages[0].id,
		roleplay: { channel: RP, start: '9' }, transcript: `${MECH}-1` }]);

	assert.ok(post.embeds[0].data.fields.some(field => field.name === 'Data'));
	// The footer only explains the buttons that are there: Edit replaces 👑 ⏸️ 💀 🔀
	const { text } = post.embeds[0].data.footer;
	assert.ok(text.endsWith('✅ Approve | ❌ Reject (no exp)'), text);
	assert.deepEqual([debug.length, isClosed], [0, true]);
});

/// "off" and "shadow" leave the post as it was, with the old buttons explained in the footer
test('without the setting, the DMs\' post has no file', async (t) => {
	for (const setting of ['off', 'shadow'])
	{
		const { dm: [post] } = await closeDuel(t, { dev: false, setting });
		assert.ok(!('files' in post));
		assert.ok(post.embeds[0].data.footer.text.includes('👑 Winner exp only'), setting);
	}
});

/// The approval post is sent with its buttons on it, so it can never be left without any
test('the DMs\' post has its buttons from the start', async (t) => {
	for (const [setting, withFile] of [['on', true], ['off', false]])
	{
		const { dm: [post] } = await closeDuel(t, { dev: false, setting });
		assert.deepEqual(buttonIds(post), buttonIds({ components: DuelUtils.getApprovalButtons(withFile) }));
	}
});

// ── A duel that can't be awarded stays open ─────────────────────────────

/// Without an award, nothing may be posted in the duel's channels or for the DMs. Tries a result that differs, a refusal, and a fault.
/// Each time whoever closed it is told why, and the debug channel gets the details. Once the cause is gone, it can be closed.
test('a duel that can\'t be awarded stays open', async (t) => {
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	const problems = [
		// What goes wrong, what the reply says, and what the debug channel says
		[{ newLevel: 4 }, /two different results/, /Level: `5` live, `4` new/],
		[{ newLevel: 0 }, /No level on record: Alder, Wolf/, /DUEL_PARTICIPANTS/],
		[{ newLevel: null }, /Something went wrong/, /Award error/],
	];
	for (const [problem, told, reported] of problems)
	{
		const { reply, rp, mech, dm, debug, isClosed } = await closeDuel(t, { dev: false, setting: 'on', ...problem });
		assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [0, 0, 0, false]);
		const { title, description } = reply.embeds[0].data;
		assert.equal(title, 'Duel Not Closed');
		assert.ok(told.test(description), description);
		assert.equal(debug.length, 1);
		assert.ok(reported.test(JSON.stringify(debug[0].embeds)), JSON.stringify(debug[0].embeds));
	}
	assert.equal(Mutex.test(MECH), false);
	assert.equal((await closeDuel(t, { dev: false, setting: 'on' })).isClosed, true);
});

/// The DMs' channel takes no files. The transcript is out by then, but without a scene break the duel is still open.
test('a duel stays open if its approval post can\'t be sent', async (t) => {
	t.mock.method(console, 'error', () => {});
	const { reply, rp, mech, dm, debug, isClosed } = await closeDuel(t, { dev: false, setting: 'on', noFiles: true });
	assert.equal(reply.embeds[0].data.title, 'Duel Not Closed');
	assert.deepEqual([rp.length, hasBreak(mech), dm.length, isClosed], [0, false, 0, false]);
	assert.ok(JSON.stringify(debug[0].embeds).includes('Missing Permissions'));
});

/// Without its scene break the duel is still open, so its approval post must go. Otherwise it could be closed and awarded twice.
test('the approval post is deleted if the scene break can\'t be sent', async (t) => {
	const deleted = [];
	await assert.rejects(closeDuel(t, { dev: false, setting: 'on', noBreak: true, deleted }), { message: 'No scene break' });
	assert.deepEqual(deleted, [DM_PING]);
});

/// Three characters with a level, each with a player. Not even staff can close it from the message menu, and nobody is asked who won.
test('only a 1v1 can be closed, also from the message menu', async (t) => {
	for (const from of [{}, { isPrivate: true, message: MESSAGE }])
		await assert.rejects(closeDuel(t, { dev: false, corinHp: 30, wolfPlayer: '100000000000000003', pick: '2', ...from }),
							 { message: /Not a 1v1 duel[^]*`Wolf` \(3\)/ });
});

/// A duel that can't be closed can be aborted, by its players with /duel and by staff from the message menu: one with a third
/// character, one that can't be awarded, and one whose approval post can't be sent. They are told why first. Only the scene breaks are
/// posted, and nothing for the DMs.
test('a duel that can\'t be closed can be aborted', async (t) => {
	t.mock.method(console, 'error', () => {});
	const problems = [
		[{ wolfPlayer: '100000000000000003' }, /Not a 1v1 duel/],
		[{ newLevel: 4 }, /two different results/],
		[{ noFiles: true }, /couldn't be sent to the DMs/],
	];
	for (const from of [{}, { isPrivate: true, message: MESSAGE }])
		for (const [problem, reason] of problems)
		{
			const { reply, rp, mech, dm, followUps, isClosed } = await closeDuel(t,
				{ dev: false, setting: 'on', instead: 'abort', ...from, ...problem });
			assert.ok(reason.test(followUps.at(-1).embeds[0].description), followUps.at(-1).embeds[0].description);
			assert.equal(reply.embeds[0].data.title, 'Duel Aborted');
			assert.ok(reply.embeds[0].data.description.includes(`<@${ALDER}>`));
			assert.ok(hasBreak(rp) && hasBreak(mech));
			assert.deepEqual([dm.length, isClosed], [0, false]);
		}
});

/// Too little roleplay only stops /duel, so its players can abort then too. DEV has no minimum, so there it can't be refused.
test('a duel with too little roleplay can be aborted', { skip: LOADED_IN_DEV }, async (t) => {
	const { reply, rp, mech } = await closeDuel(t, { dev: false, rp: { posts: 2, length: 500 }, instead: 'abort' });
	assert.equal(reply.embeds[0].data.title, 'Duel Aborted');
	assert.ok(hasBreak(rp) && hasBreak(mech));
});

/// Leave Open and no answer both leave the duel as it was, with the reason as the reply.
test('a duel that can\'t be closed stays open unless it is aborted', async (t) => {
	for (const instead of ['leave', null])
	{
		const { reply, rp, mech } = await closeDuel(t, { dev: false, isPrivate: true, message: MESSAGE, setting: 'on', newLevel: 4, instead });
		assert.equal(reply.embeds[0].data.title, 'Duel Not Closed');
		assert.deepEqual([rp.length, mech.length], [0, 0]);
	}
});

/// A test must never post anything in the duel's channels, so it only says why: a test with approval, and DEV's private /duel.
test('a test doesn\'t offer to abort', async (t) => {
	const test = { dev: true, isPrivate: true, instead: 'abort' };
	const { reply, rp, mech } = await closeDuel(t, { ...test, message: MESSAGE, closeAs: 'testApproval', setting: 'on', newLevel: 4 });
	assert.equal(reply.embeds[0].data.title, 'Duel Not Closed');
	assert.deepEqual([rp.length, mech.length], [0, 0]);
	await assert.rejects(closeDuel(t, { ...test, wolfPlayer: '100000000000000003' }), { message: /Not a 1v1 duel/ });
});

// ── Approving ───────────────────────────────────────────────────────────

///
/// Close the sample duel, then click a button on the DMs' post, the way Discord would send it to /duel.
/// The old daily cap is in the database, which is left out: from the Data link, each character gets everything they earned.
/// Posts with a file use the cap record, kept in memory here.
///   setting   "on" gives the post an award file, so the click goes to the new code
///   button    the button's id
///   change    if given, changes the award file before the click, for example its status
///   clicks    how many clicks arrive at once
///   then      a button clicked once more after those
///   fails     an error that the old approval code throws
///   rejectAs  what the DM picks in Reject's private menu: 'explain' (and types "Too little RP"), 'none', 'silent', 'cancel',
///             or null for no answer
///   logCutOff  sending the exp log post fails the first time, as if the bot restarted just before it
///   store     the cap record, to share it between duels. A new empty one if not given
///   postId    the DMs' post. The cap record knows a duel by it, so two duels need two
///   first     buttons clicked one at a time before the others, such as DEV's Day Back
///   dev       whether the bot runs in DEV while the buttons are clicked. The mode the tests run in if not given
///   undoCutOff  Undo fails the first time it deletes the exp log post, as if the bot restarted in the middle
///   noReactions  every change to the reactions on the initiative post fails
///   archived  the initiative post is in a thread that archives itself again after each reaction. Reactions fail until it is opened
///   finishCutOff  the post's last edit fails the first time, as if the bot restarted right after the exp log post
///   postGone      the DMs' post is deleted once its file has been read, so it can't be edited or found any more
///   status    the records of approvals in progress, kept in memory. A new empty one if not given
///   noteAs    what a DM sends in Note's pop-up, or null to close it
///   as        who makes the clicks that come at once: Alder's player if not given
///   editAs    what is picked in Edit's two private menus: 'outcome-0' makes Alder the winner and 'outcome-1' Corin Vale, 'xp-0' and
///             'xp-1' set their exp, 'outcome-draw' makes it a draw, 'outcome-recalculate' or 'xp-recalculate' starts it over, 'level-0' and
///             'level-1' correct their level, and
///             'change' makes whoever lost the winner. 'reverse' takes back the latest change, and 'clear' all of them, without a
///             second menu or a reason. 'cancel' or null (no answer) for the first menu, 'xp-cancel' for the second. "HP was late" is typed as the reason. A list answers one Edit after another
///   amountAs  the exp or the level typed in Edit's pop-up, or a list, as editAs
///   role      the role of everyone who clicks. Staff if not given
///   meanwhile  changes the file while a pop-up is open, as another DM saving theirs would
///   whileOpen  a button that another DM clicks while the first of Reject's pop-ups is open
/// → { log, replies, asked, file, debug, edits, store, status, deleted, reactions, embed, logEdits, popups }: the exp log posts
///   (and the question for a reason: here every channel is the same one), what each clicking DM was told, the private menus they
///   were shown, the award file afterwards, the debug channel's posts, the edits to the DMs' post, the cap record, the approvals
///   in progress, the ids of deleted posts, the bot's reactions on the initiative post, the DMs' post's text afterwards, the
///   edits to the exp log post, and the text each pop-up, Note's, Explain's or Edit's, started with (null for an empty box)
///
async function approve(t, { setting = 'on', button = 'duel.approve', change = null, clicks = 1, then = null, fails = null,
	rejectAs = 'explain', logCutOff = false, store = memoryStore(), postId = '600000000000000001', first = [],
	dev = LOADED_IN_DEV, undoCutOff = false, noReactions = false, archived = false, finishCutOff = false,
	status = memoryStatus(), noteAs = 'Good fight', as = ALDER,
	editAs = 'change', amountAs = '600', role = config.role.Staff, meanwhile = null, whileOpen = null, postGone = false } = {})
{
	t.mock.method(ExpUtils, 'updateDailyExp', async (side) => side);
	t.mock.method(LedgerStore, 'mongoStore', () => store);
	t.mock.method(StatusStore, 'mongoStatus', () => status);
	// The answer to the question for a reason in the channel, which only posts without a file still ask
	t.mock.method(Prompt, 'promptUserInput', async () => 'Too little RP');
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	if (fails)
		t.mock.method(DuelUtils, 'approveDuel', async () => { throw fails; });
	const { dm: [approval], debug } = await closeDuel(t, { dev: LOADED_IN_DEV, setting });

	// The DMs' post. Its file is kept as text, the way Discord keeps it, and each edit can replace it
	let file = approval.files?.[0].attachment.toString() ?? null;
	if (file && change)
	{
		const award = JSON.parse(file);
		change(award);
		file = JSON.stringify(award);
	}
	const unknownMessage = () => Object.assign(new Error('Unknown Message'), { code: RESTJSONErrorCodes.UnknownMessage });
	const log = [], edits = [], deleted = [], reactions = new Set(), logEdits = [], popups = [];
	// Every exp log post gets the same id, and every question for a reason another. Once deleted, Discord no longer finds them.
	// The exp log post shows what it was sent with, and keeps its edits apart
	// With undoCutOff, deleting the exp log post fails once, as if the bot restarted
	let cutOffUndo = undoCutOff;
	const logPost = {
		id: LOG_ID, channelId: '7', url: `https://discord.com/channels/1/7/${LOG_ID}`,
		get embeds() { return log.findLast(post => post.embeds).embeds; },
		edit: async (change) => { logEdits.push(change); },
		delete: async () =>
		{
			if (cutOffUndo)
			{
				cutOffUndo = false;
				throw new Error('Restarted');
			}
			deleted.push(LOG_ID);
		},
	};
	const promptPost = { id: PROMPT_ID, channelId: '7', delete: async () => { deleted.push(PROMPT_ID); } };
	// The initiative post, which the bot reacts to, and the thread it is in
	const thread = { archived, isThread: () => true, setArchived: async (value) => { thread.archived = value; } };
	const changeReactions = (change) =>
	{
		if (noReactions || thread.archived)
			throw new Error('No reactions here');
		change();
		thread.archived = archived;
	};
	const initiative = {
		channel: thread,
		react: async (emoji) => changeReactions(() => reactions.add(emoji)),
		reactions: { resolve: (emoji) => (reactions.has(emoji)
			? { users: { remove: async () => changeReactions(() => reactions.delete(emoji)) } } : null) },
	};
	// With logCutOff, the first exp log post fails to send
	let cutOffLog = logCutOff;
	const channel = {
		// The question for a reason is plain text; the exp log post has an embed
		send: async (post) =>
		{
			if (cutOffLog && typeof post !== 'string')
			{
				cutOffLog = false;
				throw new Error('Restarted');
			}
			log.push(post);
			return typeof post === 'string' ? promptPost : logPost;
		},
		messages: { fetch: async (id) =>
		{
			if (deleted.includes(id) || (postGone && id === postId))
				throw unknownMessage();
			return { [LOG_ID]: logPost, [PROMPT_ID]: promptPost, [postId]: message }[id] ?? initiative;
		} },
	};
	// The DMs' post shows the text of its latest edit. With finishCutOff, the first edit with a file fails
	let embed = approval.embeds[0].data;
	let cutOffFinish = finishCutOff;
	const message = {
		id: postId, channelId: DM_PING, url: 'https://example.com/approval', channel,
		guild: { channels: { resolve: () => channel } }, client: { channels: { fetch: async () => channel } },
		get embeds() { return [{ fields: embed.fields, toJSON: () => embed }]; },
		get attachments() { return file ? [{ name: 'award.json', url: 'file' }] : []; },
		fetch: async () => message,
		edit: async (change) =>
		{
			if (postGone)
				throw unknownMessage();
			if (cutOffFinish && change.files)
			{
				cutOffFinish = false;
				throw new Error('Restarted');
			}
			edits.push(change);
			if (change.embeds)
				embed = JSON.parse(JSON.stringify(change.embeds[0]));
			if (change.files)
				file = change.files[0].attachment.toString();
		},
	};
	t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => JSON.parse(file) }));

	// Another DM saves theirs while this one is typing
	const changeFile = (changing) =>
	{
		const award = JSON.parse(file);
		changing(award);
		file = JSON.stringify(award);
	};

	// The click that is still to come while Reject's pop-up is open
	let openClick = whileOpen;
	// The answers still to give to Edit, in order. The last one is used again if there are more questions
	const picks = [].concat(editAs), amounts = [].concat(amountAs);
	const next = (list) => (list.length > 1 ? list.shift() : list[0]);
	// What was picked for the Edit that is being answered: the first menu's option, and the second's
	let edit = [];

	// Reject's private menu, answered as rejectAs says, or Edit's, answered as editAs says. Explain's pop-up is sent with "Too
	// little RP", the same reason as the question in the channel, and Edit's with "HP was late"
	const menu = {
		awaitMessageComponent: async () =>
		{
			const { custom_id } = asked.at(-1).components[0].toJSON().components[0];
			const editing = custom_id.startsWith('edit');
			if (custom_id.startsWith('editWhat'))
			{
				const pick = next(picks);
				edit = pick === 'change' ? ['outcome', String(JSON.parse(file).participants.findIndex(p => !p.win))] : (pick ?? '').split('-');
			}
			const pick = editing ? edit.shift() : rejectAs;
			if (!pick)
				throw new Error('time');
			const choice = { id: '801', customId: custom_id, user: { id: ALDER }, values: [pick], deferUpdate: async () => {},
				showModal: async (modal) =>
				{
					const json = modal.toJSON();
					choice.modalId = json.custom_id;
					popups.push(json.components[0].components[0].value ?? null);
				},
				awaitModalSubmit: async () =>
				{
					if (meanwhile)
						changeFile(meanwhile);
					if (!editing && openClick)
					{
						const other = openClick;
						openClick = null;
						await click(other, { by: CORIN });
					}
					return { customId: choice.modalId, deferUpdate: async () => {},
							 fields: { getTextInputValue: (id) => (id === 'amount' ? next(amounts) : editing ? 'HP was late' : 'Too little RP') } };
				} };
			return choice;
		},
	};
	// Each DM's click, answered privately. A reply with a menu is kept in `asked`; of the others, only the words are kept,
	// without the spacer that ends every duel embed. Taking the menu off afterwards changes no words, so it isn't kept
	const replies = [], asked = [];
	const editReply = async (reply) =>
	{
		if (reply.components?.length)
		{
			asked.push(reply);
			return menu;
		}
		if (reply.embeds)
			replies.push(reply.embeds[0].description.replace(`\n${LAYOUT.SPACER}`, ''));
	};
	///
	/// One DM's click on a button. Note's pop-up opens on the click itself: what it started with is kept in `popups`, and it is
	/// sent with `text`, or closed if that is null. Its answer is what replies privately then. A reply straight to the click
	/// (when the note can't be read) is kept in `replies` too.
	///   by     who clicks
	///   text   what they send in Note's pop-up
	///   change changes the file while the pop-up is open (meanwhile, above)
	///
	const click = (customId = button, { by = ALDER, text = noteAs, change: changing = null } = {}) =>
	{
		const user = { id: by };
		const interaction = {
			message, customId, id: '800', user, member: { roles: { cache: new Set([role]) } }, client: { user: { id: BOT }, channels: { fetch: async (id) => channels(id) } },
			deferReply: async () => {}, deleteReply: async () => {}, editReply, reply: editReply,
			showModal: async (modal) =>
			{
				const json = modal.toJSON();
				interaction.modalId = json.custom_id;
				popups.push(json.components[0].components[0].value ?? null);
			},
			awaitModalSubmit: async () =>
			{
				if (text === null)
					throw new Error('time');
				if (changing)
					changeFile(changing);
				return { customId: interaction.modalId, user, fields: { getTextInputValue: () => text },
						 deferReply: async () => {}, deleteReply: async () => {}, editReply };
			},
		};
		return command.button(interaction);
	};
	// The debug channel, for faults. Every other channel is the same one
	const channels = (id) => id === config.debug.duel ? { send: async (post) => { debug.push(post); } } : channel;
	// closeDuel puts config.DEV back after the test
	config.DEV = dev;
	// A first click is a button's id, or { button, by, text } for one by someone else or with other text
	for (const one of first)
		await (typeof one === 'string' ? click(one) : click(one.button, one));
	await Promise.all(Array.from({ length: clicks }, () => click(button, { by: as, change: meanwhile })));
	if (then)
		await click(then);
	return { log, replies, asked, file: file && JSON.parse(file), debug, edits, store, status, deleted, reactions, embed, logEdits,
			 popups };
}

/// The id every exp log post gets in approve(), the id of every question for a reason, and the bot's own user id
const LOG_ID = '700000000000000001';
const PROMPT_ID = '700000000000000002';
const BOT = '900000000000000001';

/// The exp log posts as plain data, without what they say about the daily cap. The old and the new cap word that part
/// differently: only the new one knows the day's total and when it resets, which it shows in a field of its own.
/// `without` names more fields to leave out
const withoutCap = (log, without = []) => JSON.parse(JSON.stringify(log, (key, value) =>
{
	if (key === 'fields')
		return value.filter(field => !['Daily Cap', ...without].includes(field.name));
	return key === 'value' && typeof value === 'string' ? value.replace('Gain: ', '').replace(/xp \[[^\n]*/, 'xp') : value;
}));

/// A field of the exp log post, by its name
const logField = (log, name) => log.find(post => post.embeds).embeds[0].data.fields.find(field => field.name === name);

/// The exp line of each character in the exp log post: winner first
const expLines = (log) => log.find(post => post.embeds).embeds[0].data.fields.slice(0, 2).map(field => field.value);

/// Approving and rejecting from the file must give the same exp log post as from the Data link, apart from the cap part. Rejecting
/// from the file asks in a private menu instead of the channel, and shows the reason as the note instead of a DM comment
test('Approve and Reject give the same exp log post from the file as from the link', async (t) => {
	const logPosts = (log) => log.filter(post => post.embeds);
	const questions = (log) => log.filter(post => typeof post === 'string');
	for (const button of ['duel.approve', 'duel.decline'])
	{
		const fromLink = await approve(t, { setting: 'off', button });
		const fromFile = await approve(t, { button });
		assert.equal(fromLink.file, null);
		const rejecting = button === 'duel.decline';
		const without = rejecting ? ['DM Comment', '📝 Note'] : [];
		assert.deepEqual(withoutCap(logPosts(fromFile.log), without), withoutCap(logPosts(fromLink.log), without), button);
		assert.equal(logPosts(fromFile.log).length, 1);
		// From the link, Reject asks for a reason in the channel. From the file nothing does: Reject asks privately
		assert.deepEqual([questions(fromLink.log).length, questions(fromFile.log).length], [rejecting ? 1 : 0, 0], button);
		assert.equal(fromFile.asked.length, rejecting ? 1 : 0, button);
	}
});

/// The four old buttons, which only posts without a file still have: [button, who is first on the exp log post with their exp, and who
/// is second]
const OLD_BUTTONS = [
	['duel.winOnly',  [ALDER, 450], [CORIN, 0]],
	['duel.lossOnly', [ALDER, 0],   [CORIN, 150]],
	['duel.draw',     [ALDER, 300], [CORIN, 300]],
	['duel.reverse',  [CORIN, 450], [ALDER, 150]],
];

/// On a post without a file, the old buttons still work: their amounts, and a reason asked in the channel, shown as the DM comment.
/// Approve asks for none, so it has no comment
test('a post without a file still has the old buttons\' results', async (t) => {
	for (const [button, ...sides] of OLD_BUTTONS)
	{
		const { log } = await approve(t, { setting: 'off', button });
		for (const [i, [user, xp]] of sides.entries())
			assert.ok(expLines(log)[i].includes(`<@${user}>`) && expLines(log)[i].includes(`\`${xp}\`xp`), `${button}: ${expLines(log)[i]}`);
		// Unlike a rejection, these say how far they reduced the exp
		assert.equal(expLines(log).some(line => line.includes('Exp reduced to')), button !== 'duel.reverse', button);
		assert.equal(logField(log, 'DM Comment').value, 'Too little RP', button);
	}
	assert.equal(logField((await approve(t, { setting: 'off' })).log, 'DM Comment'), undefined);
});

/// Posts with a file made before Edit replaced the old buttons still show them. A click on one decides nothing: it gives the post
/// the buttons and footer of today, and points to Edit. The award stays as it is, so it can be approved as usual afterwards
test('an old button on a post with a file only brings its buttons up to date', async (t) => {
	for (const [button] of OLD_BUTTONS)
	{
		const { log, replies, file, edits, embed, status, store } = await approve(t, { button });
		assert.ok(replies[0].startsWith('Nothing was decided. ✏️ Edit has replaced that button'), replies[0]);
		assert.deepEqual([file.status, log.length, status.records.size, store.records.size], ['pending', 0, 0, 0], button);
		assert.equal(edits.length, 1);
		assert.equal(edits[0].files, undefined);
		assert.deepEqual(buttonIds(edits[0]), buttonIds({ components: DuelUtils.getApprovalButtons(true) }));
		assert.ok(embed.footer.text.endsWith('✅ Approve | ❌ Reject (no exp)'), embed.footer.text);
		assert.equal(embed.fields.length, 5);
	}
	assert.equal((await approve(t, { first: ['duel.winOnly'] })).file.status, 'approved');
});

// ── The daily cap ───────────────────────────────────────────────────────

/// Alder earns 450 of their 500 cap in the first duel, so a second one that day gives only 50. Corin Vale's 150 of 600 fits
/// both times. The exp log says how much of the day's cap is used, and once when it resets.
test('a second duel on one day gets only what is left of the cap', async (t) => {
	const store = memoryStore();
	await approve(t, { store, postId: '600000000000000001' });
	const second = await approve(t, { store, postId: '600000000000000002' });
	assert.deepEqual(second.file.participants.map(p => p.reward.xp.applied), [50, 150]);

	const [alder, corin] = expLines(second.log);
	const reset = Math.floor(time.nextReset(second.file.loggedAt) / 1000);
	assert.ok(alder.includes('Gain: `50`xp [Cap: ||`500` / `500`||]'), alder);
	assert.equal(logField(second.log, 'Daily Cap').value, `Resets <t:${reset}:f> (<t:${reset}:R>)`);
	assert.ok(corin.includes('Gain: `150`xp [Cap: ||`300` / `600`||]'), corin);
});

/// A duel closed yesterday counts on yesterday's cap, however late it is approved. Today's duel still gets its full cap.
/// Yesterday's cap has already reset, so its exp log shows that reset with a line under it saying why
test('a duel approved a day late counts on the day it was closed', async (t) => {
	const store = memoryStore();
	const yesterday = (award) => { award.loggedAt -= 24 * 3600 * 1000; };
	const late = await approve(t, { store, change: yesterday, postId: '600000000000000001' });
	const today = await approve(t, { store, postId: '600000000000000002' });
	assert.deepEqual(today.file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.deepEqual(Object.keys(store.records.get(`${ALDER}:Alder`).days).sort(),
		[time.dayKey(late.file.loggedAt), time.dayKey(today.file.loggedAt)]);

	assert.equal(logField(late.log, 'Daily Cap').value, lateCapField(late.file.loggedAt));
});

/// The Daily Cap field of a duel approved after its day ended: that day's reset, and why it is in the past
function lateCapField(loggedAt)
{
	const reset = Math.floor(time.nextReset(loggedAt) / 1000);
	return `Reset <t:${reset}:f> (<t:${reset}:R>)\n`
		+ `*Approved after reset. Counted against the closing day's cap.*`;
}

/// DEV's Day Back button moves a waiting duel back a day in its file, so approving it works as a late approval
test('Day Back moves a waiting duel back a day in DEV', async (t) => {
	const { file, log, replies } = await approve(t, { first: ['duel.backdate'], dev: true });
	assert.equal(time.age(time.dayKey(file.loggedAt)), 1);
	assert.match(replies[0], /^Moved back a day: this duel now counts on /);
	assert.equal(logField(log, 'Daily Cap').value, lateCapField(file.loggedAt));
});

/// The live bot ignores the button, and has no such button on its posts
test('Day Back does nothing on the live bot', async (t) => {
	const { file, replies } = await approve(t, { first: ['duel.backdate'], dev: false });
	assert.equal(time.age(time.dayKey(file.loggedAt)), 0);
	assert.equal(replies.length, 0);
});

/// A duel a DM has already clicked may be in the cap record on its day, so it can't be moved
test('Day Back refuses a decided duel', async (t) => {
	const { file, replies } = await approve(t, { then: 'duel.backdate', dev: true });
	assert.equal(time.age(time.dayKey(file.loggedAt)), 0);
	assert.equal(replies.at(-1), 'This duel has already been decided.');
});

/// DEV's Break button breaks on purpose: the debug channel gets a report with the award, and the duel is still waiting, unchanged
test('Break reports a fault in DEV and changes nothing', async (t) => {
	const { file, debug, edits, replies, status } = await approve(t, { button: 'duel.break', dev: true });
	const { embeds: [embed], files } = debug.at(-1);
	assert.ok(embed.description.includes('Broken on purpose'));
	assert.deepEqual(embed.fields.map(field => field.value), [`<#${DM_PING}>`, 'https://example.com/approval', 'break']);
	assert.deepEqual(JSON.parse(files[0].attachment.toString()), file);
	assert.ok(replies[0].includes('debug channel'));
	assert.deepEqual([file.status, edits.length, status.records.size], ['pending', 0, 0]);
});

/// The live bot ignores Break, even if a click for it arrives
test('Break does nothing on the live bot', async (t) => {
	const { debug, replies } = await approve(t, { button: 'duel.break', dev: false });
	assert.deepEqual([debug.length, replies.length], [0, 0]);
});

/// A post with a file has one row of buttons, and in DEV a second one for testing, which live doesn't have. A post without a file has
/// the four old buttons instead of Edit and Note, and never DEV's row, which needs the file
test('a post\'s buttons depend on its file, and DEV has a row of its own', () => {
	assert.deepEqual(buttonIds({ components: DuelUtils.getApprovalButtons(true) }),
		[['duel.approve', 'duel.decline', 'duel.edit', 'duel.note'], ...(LOADED_IN_DEV ? [['duel.backdate', 'duel.break']] : [])]);
	assert.deepEqual(buttonIds({ components: DuelUtils.getApprovalButtons() }),
		[['duel.approve', 'duel.decline'], ['duel.winOnly', 'duel.draw', 'duel.lossOnly', 'duel.reverse']]);
});

/// A rejected duel uses none of the cap
test('a rejected duel uses none of the cap', async (t) => {
	const { store } = await approve(t, { button: 'duel.decline' });
	assert.equal(store.records.size, 0);
});

/// A restart after the cap was counted, before the exp log post, leaves the approval's record. Any later click finishes it with the
/// button clicked first, here Approve although Reject is clicked, counts the cap only once, and tells the DM what it did. The record
/// is gone afterwards
test('an approval cut off by a restart is finished by the next click', async (t) => {
	const { log, replies, asked, file, store, status } = await approve(t, { logCutOff: true, then: 'duel.decline' });
	assert.ok(replies[0].includes('Click any button again'), replies[0]);
	assert.ok(replies[1].includes('`duel.approve`'), replies[1]);
	assert.deepEqual([log.length, asked.length], [1, 0]);
	assert.equal(file.status, 'approved');
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.equal(store.records.get(`${ALDER}:Alder`).days[time.dayKey(file.loggedAt)].awards.length, 1);
	assert.equal(status.records.size, 0);
});

/// If another DM's click finishes a decision, it is still the first DM's. The file and both places on the post name them
test('a decision finished by another DM names the first one', async (t) => {
	for (const button of ['duel.approve', 'duel.decline'])
	{
		const { file, embed } = await approve(t, { logCutOff: true, first: [{ button, by: CORIN }], button: 'duel.approve', as: ALDER });
		assert.equal(file.decision.by, CORIN, button);
		assert.ok(embed.fields.at(-1).value.startsWith(`<@${CORIN}>`), embed.fields.at(-1).value);
		assert.ok(embed.footer.text.endsWith(`by ${CORIN}`), embed.footer.text);
	}
});

/// One of the old buttons can have been cut off just before the bot was updated. The cap may have counted its amounts already, so it is
/// still finished with them: here 👑, which gives only the winner exp. Nothing is asked. The reason is kept if the exp log post that
/// shows it was already sent, and there is none otherwise
test('an old button cut off before the update is still finished', async (t) => {
	const sent = { log: { channel: '7', id: PROMPT_ID }, reason: 'Too little RP' };
	for (const [done, posts, reason] of [[null, 1, null], [sent, 0, 'Too little RP']])
	{
		const status = memoryStatus(), awardId = '600000000000000001';
		await status.start({ awardId, action: 'winOnly', by: ALDER, at: 1 });
		if (done)
			await status.note(awardId, done);
		const { log, replies, file } = await approve(t, { status });
		assert.ok(replies[0].includes('`duel.winOnly`'), replies[0]);
		assert.equal(log.length, posts);
		assert.deepEqual([file.status, file.decision.button, file.decision.reason], ['approved', 'duel.winOnly', reason]);
		assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [450, 0]);
		assert.equal(status.records.size, 0);
	}
});

/// A restart after the exp log post went out, before the post's last edit: the next click uses that exp log post instead of
/// sending another, so the players aren't pinged twice
test('a restart after the exp log post doesn\'t post it twice', async (t) => {
	const { log, replies, file, status, edits } = await approve(t, { finishCutOff: true, then: 'duel.approve' });
	assert.ok(replies[0].includes('Click any button again'), replies[0]);
	assert.equal(log.length, 1);
	assert.equal(file.status, 'approved');
	assert.deepEqual(file.decision.log, { channel: '7', id: LOG_ID });
	// The file was edited once: the edit cut off never happened
	assert.equal(edits.length, 1);
	assert.equal(status.records.size, 0);
});

/// A record that can't be deleted is left on a decided duel. The DM isn't told that anything failed, but the debug channel is. An
/// approve click that still arrives deletes the record, then says the duel is decided
test('a record left on a decided duel is cleared by the next click', async (t) => {
	const { log, replies, file, status, reactions, debug } = await approve(t,
		{ status: memoryStatus({ removeFails: 1 }), first: ['duel.approve'] });
	assert.deepEqual(replies, ['This duel has already been decided.']);
	assert.equal(debug.length, 1);
	assert.equal(log.filter(post => post.embeds).length, 1);
	assert.equal(file.status, 'approved');
	assert.deepEqual([...reactions], ['✅']);
	assert.equal(status.records.size, 0);
});

/// Such a record doesn't stop Note, because the duel is decided and its exp log post sent
test('a note can be added to a decided duel with a record left', async (t) => {
	const { file, replies } = await approve(t, { status: memoryStatus({ removeFails: 1 }), first: ['duel.approve'], button: 'duel.note' });
	assert.deepEqual(replies, []);
	assert.deepEqual(file.comments.map(c => c.text), ['Good fight']);
});

/// The reaction comes after the decision is saved. If it fails, the DM isn't told to click again: the post has Undo by then
test('a decision goes through when the reaction fails', async (t) => {
	for (const [button, decided] of [['duel.approve', 'approved'], ['duel.decline', 'rejected']])
	{
		const { replies, file, status, debug } = await approve(t, { button, noReactions: true });
		assert.deepEqual([replies, debug, file.status, status.records.size], [[], [], decided, 0]);
	}
});

/// Reopen deletes a record left over from rejecting, as Undo does with one from approving, so deciding again starts afresh: with its own
/// button, and not as another rejection
test('reopen clears a leftover record, so approving afterwards starts afresh', async (t) => {
	const { file, status } = await approve(t, { status: memoryStatus({ removeFails: 1 }), first: ['duel.decline', 'duel.reopen'] });
	assert.equal(file.status, 'approved');
	assert.equal(file.decision.button, 'duel.approve');
	assert.equal(file.decision.reason, null);
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.equal(status.records.size, 0);
});

/// A duel being approved still has a waiting file, but its day may already be in the cap record, so Day Back refuses it
test('Day Back refuses a duel being approved', async (t) => {
	const { file, replies } = await approve(t, { logCutOff: true, first: ['duel.approve', 'duel.backdate'], dev: true });
	assert.equal(replies[1], 'This duel has already been decided.');
	assert.equal(time.age(time.dayKey(file.loggedAt)), 0);
});

/// The file then says what was decided: who, which button, the reason, the exp given, and where the exp log post is. A
/// rejection's reason is the note instead
test('the decision is saved in the file', async (t) => {
	const approved = await approve(t);
	assert.equal(approved.file.status, 'approved');
	assert.deepEqual(approved.file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.deepEqual({ ...approved.file.decision, at: 0 },
		{ button: 'duel.approve', by: ALDER, at: 0, reason: null, log: { channel: '7', id: '700000000000000001' } });
	assert.equal(approved.file.comments, undefined);

	const rejected = await approve(t, { button: 'duel.decline' });
	assert.equal(rejected.file.status, 'rejected');
	const { at } = rejected.file.decision;
	assert.deepEqual(rejected.file.decision, { button: 'duel.decline', by: ALDER, at, log: { channel: '7', id: LOG_ID } });
	assert.deepEqual(rejected.file.comments, [{ user: ALDER, text: 'Too little RP', at }]);
	assert.deepEqual(rejected.file.participants.map(p => p.reward.xp.applied), [0, 0]);
});

/// The decision is saved in the same edit that changes the post's text, so the two can't disagree. An approved duel's post then
/// has the Undo button and Note, and a rejected one Reopen and Note. A post without a file has no button, as before
test('an approved duel gets the Undo button, in the same edit as its file', async (t) => {
	const approved = await approve(t);
	// One edit: decided. What happened in between is in the approval's record, not the file
	assert.equal(approved.edits.length, 1);
	const last = approved.edits.at(-1);
	assert.ok(last.embeds && last.files, 'the text and the file in one edit');
	assert.equal(JSON.parse(last.files[0].attachment.toString()).status, 'approved');
	assert.deepEqual(last.components.map(row => row.components.map(button => button.custom_id)), [['duel.undo', 'duel.note']]);

	const rejected = await approve(t, { button: 'duel.decline' });
	assert.deepEqual(rejected.edits.at(-1).components.map(row => row.components.map(button => button.custom_id)), [['duel.reopen', 'duel.note']]);
	const fromLink = await approve(t, { setting: 'off' });
	assert.deepEqual(fromLink.edits.map(edit => edit.components), [[]]);
});

/// A duel can only be decided once: a click on a decided one, or two clicks at once, give one exp log post.
test('a duel is decided only once', async (t) => {
	for (const status of ['approved', 'rejected'])
	{
		const { log, replies } = await approve(t, { change: (award) => { award.status = status; } });
		assert.deepEqual([log.length, replies], [0, ['This duel has already been decided.']]);
	}
	const { log, replies } = await approve(t, { clicks: 2 });
	assert.equal(log.length, 1);
	assert.ok(replies[0].startsWith('Another click'));
});

/// When something breaks after the approval's record was started, the debug channel gets the details and a link to the post, the
/// record stays, the file is still waiting, and the DM is told that another click finishes it.
test('a fault keeps the approval\'s record, and says so', async (t) => {
	const { log, replies, file, debug, status } = await approve(t, { fails: new Error('Missing Access') });
	assert.equal(log.length, 0);
	assert.equal(file.status, 'pending');
	assert.equal(status.records.get('600000000000000001').action, 'approve');
	assert.ok(replies[0].includes('debug channel') && replies[0].includes('Click any button again'));
	assert.ok(JSON.stringify(debug.at(-1).embeds).includes('Missing Access'));
	// The report links to the post whose button broke
	assert.equal(debug.at(-1).embeds[0].fields.find(field => field.name === 'Post').value, 'https://example.com/approval');
});

/// The reward post pings both players on live. DEV breaks the pings on purpose, as on the DMs' post.
test('the reward post only pings players on live', async (t) => {
	const { log: [post] } = await approve(t, { setting: 'off' });
	const ping = LOADED_IN_DEV ? '~' : '@';
	assert.ok(post.content.startsWith(`<${ping}${ALDER}> <${ping}${CORIN}>`), post.content);
});

/// Only players who got exp are pinged: not one whose exp was set to 0, nor anyone on a rejection
test('the reward post doesn\'t ping a player who got nothing', async (t) => {
	const ping = LOADED_IN_DEV ? '~' : '@';
	const zero = await approve(t, { first: ['duel.edit'], editAs: 'xp-0', amountAs: '0' });
	assert.equal(zero.log[0].content, `<${ping}${CORIN}>`);
	for (const setting of ['on', 'off'])
	{
		const rejected = await approve(t, { setting, button: 'duel.decline', rejectAs: 'none' });
		assert.equal(rejected.log.find(post => post.embeds).content, '', setting);
	}
});

// ── Rejecting ───────────────────────────────────────────────────────────

/// Reject asks the DM who clicked, in their private reply, and nothing in the channel. Explain's reason becomes the note, shown in
/// the exp log post and on the DMs' post, and nowhere else. The decision's field stays last on the DMs' post
test('Reject asks privately, and the reason becomes the note', async (t) => {
	const { log, asked, file, embed } = await approve(t, { button: 'duel.decline' });
	assert.equal(asked.length, 1);
	assert.match(asked[0].embeds[0].description, /this duel's rejection/);
	assert.equal(log.filter(post => typeof post === 'string').length, 0);
	assert.ok(logField(log, '📝 Note').value.endsWith('Too little RP'));
	assert.equal(logField(log, 'DM Comment'), undefined);
	assert.equal(noteText(embed).length, 1);
	assert.ok(noteText(embed)[0].endsWith('Too little RP'));
	assert.equal(embed.fields.at(-1).name, '❌ Duel Rejected');
	assert.equal(file.status, 'rejected');
});

/// Explain's pop-up starts with the note as it is, and what is sent replaces it, also on the DMs' post
test('Explain edits the note that is there', async (t) => {
	const { log, file, embed, popups } = await approve(t, { first: ['duel.note'], button: 'duel.decline' });
	assert.deepEqual(popups, [null, 'Good fight']);
	assert.deepEqual(file.comments.map(c => c.text), ['Too little RP']);
	assert.equal(noteText(embed).length, 1);
	assert.ok(noteText(embed)[0].endsWith('Too little RP'));
	assert.ok(logField(log, '📝 Note').value.endsWith('Too little RP'));
});

/// None and Silent add no reason, so a note written before stays. None's exp log post shows it
test('None and Silent leave the note as it is', async (t) => {
	for (const rejectAs of ['none', 'silent'])
	{
		const { log, file, embed } = await approve(t, { first: ['duel.note'], button: 'duel.decline', rejectAs });
		assert.equal(file.status, 'rejected');
		assert.deepEqual(file.comments.map(c => c.text), ['Good fight'], rejectAs);
		assert.ok(noteText(embed)[0].endsWith('Good fight'), rejectAs);
		if (rejectAs === 'none')
			assert.ok(logField(log, '📝 Note').value.endsWith('Good fight'));
	}
});

/// None tells the players the duel was rejected, without a reason, and the file gets no note. There are no rewards to log either, and
/// nothing says that the exp was reduced
test('None rejects without a reason', async (t) => {
	const { log, file } = await approve(t, { button: 'duel.decline', rejectAs: 'none' });
	assert.equal(log.filter(post => post.embeds).length, 1);
	assert.equal(logField(log, 'DM Comment'), undefined);
	assert.equal(logField(log, '📝 Note'), undefined);
	assert.equal(logField(log, 'Log Your Rewards'), undefined);
	assert.ok(!expLines(log).some(line => line.includes('reduced')), expLines(log).join());
	assert.equal(file.status, 'rejected');
	assert.equal(file.comments, undefined);
});

/// Silent sends nothing to the exp log. The DMs' post still says who rejected it, without a link, and the record is gone
test('Silent rejects without an exp log post', async (t) => {
	const { log, file, embed, reactions, status } = await approve(t, { button: 'duel.decline', rejectAs: 'silent' });
	assert.equal(log.length, 0);
	assert.equal(file.status, 'rejected');
	assert.equal(file.decision.log, null);
	assert.deepEqual(embed.fields.at(-1), { name: '❌ Duel Rejected', value: `<@${ALDER}>` });
	assert.deepEqual([...reactions], ['❌']);
	assert.equal(status.records.size, 0);
});

/// Cancel, or no answer, changes nothing: the duel waits as before, with no record left that a later click would carry on
test('cancelling a rejection leaves the duel waiting', async (t) => {
	for (const rejectAs of ['cancel', null])
	{
		const { log, replies, file, edits, status } = await approve(t, { button: 'duel.decline', rejectAs });
		assert.deepEqual(replies, ['Nothing was rejected.'], String(rejectAs));
		assert.deepEqual([file.status, edits.length, log.length, status.records.size], ['pending', 0, 0, 0]);
	}
});

/// The reason a rejection wasn't given for, as the DM gets it back to copy
const REASON_BACK = /Your reason wasn't saved[^]*Too little RP/;

/// Reject's pop-up holds up nobody: another DM can approve the duel meanwhile. The rejection is then refused, and its reason given back
test('a duel can be approved while Reject\'s pop-up is open', async (t) => {
	const { log, replies, file } = await approve(t, { button: 'duel.decline', whileOpen: 'duel.approve' });
	assert.equal(replies.length, 1);
	assert.ok(replies[0].startsWith('This duel has already been decided.'), replies[0]);
	assert.match(replies[0], REASON_BACK);
	assert.deepEqual([file.status, file.comments, log.length], ['approved', undefined, 1]);
});

/// The reason replaces the note, so a note that changed while it was typed isn't overwritten unseen. Nothing is
/// rejected then, and the reason is given back
test('a rejection\'s reason doesn\'t overwrite a note changed meanwhile', async (t) => {
	const meanwhile = (award) => { award.comments = [{ user: CORIN, text: 'Theirs', at: 1 }]; };
	const { replies, file, status, log } = await approve(t, { button: 'duel.decline', meanwhile });
	assert.ok(replies[0].startsWith('Someone else changed the note'), replies[0]);
	assert.match(replies[0], REASON_BACK);
	assert.deepEqual([file.status, file.comments.map(c => c.text), status.records.size, log.length], ['pending', ['Theirs'], 0, 0]);
});

/// If another DM's decision is cut off while the pop-up is open, sending it finishes that one, and gives the reason back. Also when the
/// other was a rejection too: its reason is the one used
test('a decision cut off while Reject\'s pop-up is open is finished instead', async (t) => {
	for (const [whileOpen, decided] of [['duel.approve', 'approved'], ['duel.decline', 'rejected']])
	{
		const { log, replies, file, status } = await approve(t, { button: 'duel.decline', whileOpen, logCutOff: true });
		assert.ok(replies[0].includes('Click any button again'), replies[0]);
		assert.ok(replies[1].includes(`\`${whileOpen}\``), replies[1]);
		assert.match(replies[1], REASON_BACK);
		assert.deepEqual([file.status, log.length, status.records.size], [decided, 1, 0]);
		assert.equal(file.decision.by, CORIN);
	}
});

/// If the post is deleted while a decision on it is running, such as while Reject's menu is open, the record started after that goes
/// too. The DM isn't told to click again, as there is nothing left to click
test('a decision on a deleted post leaves no record', async (t) => {
	for (const button of ['duel.approve', 'duel.decline'])
	{
		const { replies, status } = await approve(t, { button, postGone: true });
		assert.equal(status.records.size, 0, button);
		assert.ok(replies.at(-1).includes('The approval post was deleted'), replies.at(-1));
		assert.ok(!replies.at(-1).includes('Click any button again'));
	}
});

/// The record keeps the DM's answer, so a rejection cut off before its exp log post is finished by the next click, whichever
/// button it is, without asking again
test('a rejection cut off by a restart isn\'t asked again', async (t) => {
	const { log, replies, asked, file, status } = await approve(t, { button: 'duel.decline', logCutOff: true, then: 'duel.approve' });
	assert.ok(replies[0].includes('Click any button again'), replies[0]);
	assert.ok(replies[1].includes('`duel.decline`'), replies[1]);
	assert.equal(asked.length, 1);
	assert.ok(logField(log, '📝 Note').value.endsWith('Too little RP'));
	assert.equal(file.status, 'rejected');
	assert.equal(file.comments.length, 1);
	assert.equal(status.records.size, 0);
});

/// Cut off after its exp log post instead, the record still has the reason, so the file gets the note that post shows
test('a rejection cut off after its exp log post keeps its reason', async (t) => {
	const { log, asked, file, embed } = await approve(t, { button: 'duel.decline', finishCutOff: true, then: 'duel.decline' });
	assert.equal(log.filter(post => post.embeds).length, 1);
	assert.equal(asked.length, 1);
	assert.equal(file.status, 'rejected');
	assert.deepEqual(file.comments.map(c => c.text), ['Too little RP']);
	assert.ok(noteText(embed)[0].endsWith('Too little RP'));
});

// ── Undo ────────────────────────────────────────────────────────────────

/// The buttons on the DMs' post, by id, row by row. Builders turn into plain data as JSON
const buttonIds = (edit) => JSON.parse(JSON.stringify(edit.components)).map(row => row.components.map(button => button.custom_id));

/// Undo takes back everything the approval did: the cap, the exp log post and the ✅ on the initiative post. The DMs' post is
/// as it was before approval, with its buttons, and its file is waiting again
test('undo takes back an approval and puts the post back', async (t) => {
	const approved = await approve(t);
	const undone = await approve(t, { first: ['duel.approve'], button: 'duel.undo' });
	assert.deepEqual(undone.replies, []);
	assert.equal(undone.file.status, 'pending');
	assert.equal(undone.file.decision, undefined);
	assert.deepEqual(undone.file.participants.map(p => p.reward.xp.applied), [undefined, undefined]);
	assert.deepEqual(undone.store.records.get(`${ALDER}:Alder`).days, {});
	assert.deepEqual(undone.deleted, [LOG_ID]);
	assert.equal(undone.reactions.size, 0);

	// The approved post had one field more, the decision's, which links to the exp log post. Undo takes only that one off
	const names = (embed) => embed.fields.map(field => field.name);
	assert.deepEqual(names(undone.embed), names(approved.embed).slice(0, -1));
	assert.ok(approved.embed.fields.at(-1).value.includes(LOG_ID));
	// The footer and buttons of a waiting post
	assert.ok(undone.embed.footer.text.includes('✅ Approve | ❌ Reject'), undone.embed.footer.text);
	assert.deepEqual(buttonIds(undone.edits.at(-1)), buttonIds({ components: DuelUtils.getApprovalButtons(true) }));
});

/// Approving again after Undo gives the same amounts, the same cap and the same exp log post as the first time
test('approve, undo, approve gives the same result', async (t) => {
	const once = await approve(t);
	const again = await approve(t, { first: ['duel.approve', 'duel.undo'] });
	assert.equal(again.file.status, 'approved');
	assert.deepEqual(again.file.participants.map(p => p.reward.xp.applied), once.file.participants.map(p => p.reward.xp.applied));
	const [first, second] = again.log.filter(post => post.embeds);
	assert.deepEqual(JSON.parse(JSON.stringify(second)), JSON.parse(JSON.stringify(first)));
	// The same in the cap record, apart from when it was counted
	const counted = ({ store, file }) => store.records.get(`${ALDER}:Alder`).days[time.dayKey(file.loggedAt)].awards
		.map(({ at, ...contribution }) => contribution);
	assert.deepEqual(counted(again), counted(once));
	assert.deepEqual([...again.reactions], ['✅']);
});

/// Two clicks on Undo at once undo it once. A later click finds nothing to undo
test('a duel is undone only once', async (t) => {
	const { deleted, replies, file } = await approve(t, { first: ['duel.approve'], button: 'duel.undo', clicks: 2, then: 'duel.undo' });
	assert.deepEqual(deleted, [LOG_ID]);
	assert.ok(replies[0].startsWith('Another click'), replies[0]);
	assert.equal(replies[1], 'This duel isn\'t approved, so there is nothing to undo.');
	assert.equal(file.status, 'pending');
});

/// A restart in the middle of Undo leaves the post as it was, still approved with its Undo button, though the cap and the exp
/// log post are already taken back. The next click starts again from the top, skips what is done, and finishes it
test('an undo cut off by a restart is finished by the next click', async (t) => {
	const { replies, file, deleted, reactions, store, debug, edits } = await approve(t,
		{ first: ['duel.approve'], button: 'duel.undo', undoCutOff: true, then: 'duel.undo' });
	// One edit to approve, none by the Undo that was cut off, and one by the Undo that finished
	assert.equal(edits.length, 2);
	assert.ok(replies[0].includes('Click Undo again'), replies[0]);
	assert.ok(JSON.stringify(debug.at(-1).embeds).includes('Restarted'));
	assert.equal(file.status, 'pending');
	assert.deepEqual([deleted, reactions.size], [[LOG_ID], 0]);
	assert.deepEqual(store.records.get(`${ALDER}:Alder`).days, {});
});

/// Nor can a reaction that can't be taken off keep a duel from being undone or reopened
test('undo and Reopen go through when the reaction can\'t be taken off', async (t) => {
	for (const [decide, takeBack] of [['duel.approve', 'duel.undo'], ['duel.decline', 'duel.reopen']])
	{
		const { replies, file, deleted } = await approve(t, { first: [decide], button: takeBack, noReactions: true });
		assert.deepEqual([replies, file.status, deleted], [[], 'pending', [LOG_ID]]);
	}
});

/// Discord allows no reactions in an archived thread, so the bot opens it first, both to add the reaction and to take it off
test('an archived thread is opened for the reaction', async (t) => {
	assert.deepEqual([...(await approve(t, { archived: true })).reactions], ['✅']);
	const { reactions, file } = await approve(t, { archived: true, first: ['duel.approve'], button: 'duel.undo' });
	assert.deepEqual([reactions.size, file.status], [0, 'pending']);
});

/// Undoing one duel gives back only its own share of the cap: the day's other duel keeps what it got
test('undoing one duel leaves the day\'s other duels alone', async (t) => {
	const store = memoryStore();
	await approve(t, { store, postId: '600000000000000001' });
	await approve(t, { store, postId: '600000000000000002', first: ['duel.approve'], button: 'duel.undo' });
	const day = Object.values(store.records.get(`${ALDER}:Alder`).days)[0];
	assert.deepEqual(day.awards.map(c => c.awardId), ['600000000000000001']);
});

/// Only an approved duel can be undone: not one still waiting, and not a rejected one, which Reopen covers
test('undo refuses a duel that isn\'t approved', async (t) => {
	for (const first of [[], ['duel.decline']])
	{
		const { replies, edits, file } = await approve(t, { first, button: 'duel.undo' });
		assert.deepEqual(replies, ['This duel isn\'t approved, so there is nothing to undo.'], first.join());
		assert.equal(file.status, first.length ? 'rejected' : 'pending');
		// Nothing more was edited than the decision itself
		assert.equal(edits.length, first.length ? 1 : 0);
	}
});

// ── Reopen ──────────────────────────────────────────────────────────────

/// Reopen takes back what the rejection did: the exp log post and the ❌ on the initiative post. The reason stays, as the note. The
/// DMs' post is otherwise as it was before, with its buttons, and its file is waiting again
test('Reopen puts a rejected duel back up for approval', async (t) => {
	const { replies, file, deleted, reactions, embed, edits } = await approve(t, { first: ['duel.decline'], button: 'duel.reopen' });
	assert.deepEqual(replies, []);
	assert.equal(file.status, 'pending');
	assert.equal(file.decision, undefined);
	assert.deepEqual(file.comments.map(c => c.text), ['Too little RP']);
	assert.ok(noteText(embed)[0].endsWith('Too little RP'));
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [undefined, undefined]);
	assert.deepEqual([deleted, reactions.size], [[LOG_ID], 0]);
	// The rejection's field is gone, and the footer and buttons are a waiting post's
	assert.ok(!embed.fields.some(field => field.name === '❌ Duel Rejected'));
	assert.ok(embed.footer.text.includes('✅ Approve | ❌ Reject'), embed.footer.text);
	assert.deepEqual(buttonIds(edits.at(-1)), buttonIds({ components: DuelUtils.getApprovalButtons(true) }));
});

/// A reopened duel is approved with the full amounts and its own button. The rejection's reason is still the note
test('reject, reopen, approve gives the full amounts', async (t) => {
	const { file, reactions, store } = await approve(t, { first: ['duel.decline', 'duel.reopen'] });
	assert.equal(file.status, 'approved');
	assert.equal(file.decision.button, 'duel.approve');
	assert.equal(file.decision.reason, null);
	assert.deepEqual(file.comments.map(c => c.text), ['Too little RP']);
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.deepEqual([...reactions], ['✅']);
	assert.equal(store.records.get(`${ALDER}:Alder`).days[time.dayKey(file.loggedAt)].awards.length, 1);
});

/// A silent rejection has no exp log post to delete. Its field, which has no link, is found by its name and taken off
test('a silent rejection can be reopened', async (t) => {
	const { file, deleted, embed } = await approve(t, { rejectAs: 'silent', first: ['duel.decline'], button: 'duel.reopen' });
	assert.equal(file.status, 'pending');
	assert.deepEqual(deleted, []);
	assert.ok(!embed.fields.some(field => field.name === '❌ Duel Rejected'));
});

/// Only a rejected duel can be reopened: not one still waiting, and not an approved one, which Undo covers
test('Reopen refuses a duel that isn\'t rejected', async (t) => {
	for (const first of [[], ['duel.approve']])
	{
		const { replies, file } = await approve(t, { first, button: 'duel.reopen' });
		assert.deepEqual(replies, ['This duel isn\'t rejected, so there is nothing to reopen.'], first.join());
		assert.equal(file.status, first.length ? 'approved' : 'pending');
	}
});

/// Like Undo, a Reopen cut off by a restart leaves the post rejected, and the next click finishes it
test('a Reopen cut off by a restart is finished by the next click', async (t) => {
	const { replies, file, deleted, reactions } = await approve(t,
		{ first: ['duel.decline'], button: 'duel.reopen', undoCutOff: true, then: 'duel.reopen' });
	assert.ok(replies[0].includes('Click Reopen again'), replies[0]);
	assert.equal(file.status, 'pending');
	assert.deepEqual([deleted, reactions.size], [[LOG_ID], 0]);
});

// ── Notes ───────────────────────────────────────────────────────────────

/// The note in an embed, as its field's text: [] without one
const noteText = (embed) => (embed.fields ?? embed.data?.fields ?? []).filter(field => field.name === '📝 Note').map(field => field.value);

/// A waiting post gets the Note button only if it has an award file: the old code can't save a note
test('a waiting post with a file has the Note button', async (t) => {
	const ids = async (setting) => buttonIds((await closeDuel(t, { dev: false, setting })).dm[0]).flat();
	assert.ok((await ids('on')).includes('duel.note'));
	assert.ok(!(await ids('off')).includes('duel.note'));
});

/// The note is saved in the file with who wrote it and when, and shown on the DMs' post right after the Data link, in the same
/// edit. The pop-up starts empty, and its answer is all the DM sees
test('the note is saved and shown on the DMs\' post', async (t) => {
	const { file, embed, replies, edits, popups } = await approve(t, { button: 'duel.note' });
	assert.deepEqual(file.comments.map(c => [c.user, c.text, Number.isFinite(c.at)]), [[ALDER, 'Good fight', true]]);
	assert.equal(file.status, 'pending');
	assert.deepEqual(popups, [null]);
	const names = embed.fields.map(field => field.name);
	assert.equal(names.indexOf('📝 Note'), names.indexOf('Data') + 1);
	assert.match(noteText(embed)[0], new RegExp(`^<@${ALDER}> <t:\\d+:d>\nGood fight$`));
	// One edit, with the file, and the buttons stay as they were
	assert.equal(edits.length, 1);
	assert.ok(edits[0].files);
	assert.equal(edits[0].components, undefined);
	assert.deepEqual(replies, []);
});

/// Any DM can edit the note, whoever wrote it. The pop-up starts with it as it is, and what is sent replaces it
test('any DM can edit the note', async (t) => {
	const { file, embed, popups } = await approve(t, { first: [{ button: 'duel.note', text: 'Good fight' }], button: 'duel.note', as: CORIN,
		noteAs: 'Better fight' });
	assert.deepEqual(popups, [null, 'Good fight']);
	assert.deepEqual(file.comments.map(c => [c.user, c.text]), [[CORIN, 'Better fight']]);
	assert.equal(noteText(embed).length, 1);
	assert.ok(noteText(embed)[0].endsWith('Better fight'));
});

/// Sending the pop-up empty, or with only spaces, removes the note from the file, the DMs' post and the exp log post
test('an empty note removes it', async (t) => {
	const waiting = await approve(t, { first: [{ button: 'duel.note', text: 'Good fight' }], button: 'duel.note', noteAs: '' });
	assert.equal(waiting.file.comments, undefined);
	assert.deepEqual(noteText(waiting.embed), []);

	const approved = await approve(t, { first: [{ button: 'duel.note', text: 'Good fight' }, 'duel.approve'], button: 'duel.note',
		noteAs: '   ' });
	assert.equal(approved.file.comments, undefined);
	assert.deepEqual(noteText(approved.logEdits.at(-1).embeds[0]), []);
});

/// A note written before approval is in the exp log post, above the field that says how to log the rewards
test('a note written before approval is shown in the exp log post', async (t) => {
	const { log, file } = await approve(t, { first: ['duel.note'] });
	const names = log.find(post => post.embeds).embeds[0].data.fields.map(field => field.name);
	assert.deepEqual(names.slice(-3), ['📝 Note', 'Log Your Rewards', 'Daily Cap']);
	assert.ok(logField(log, '📝 Note').value.endsWith('Good fight'));
	assert.equal(file.status, 'approved');
});

/// A note written after a decision edits the exp log post, which keeps everything else it said. After a rejection it replaces the
/// reason there
test('a note written after a decision is added to the exp log post', async (t) => {
	for (const first of [['duel.approve'], ['duel.decline']])
	{
		const { log, logEdits, file } = await approve(t, { first, button: 'duel.note' });
		assert.equal(logEdits.length, 1, first[0]);
		const fields = logEdits[0].embeds[0].data.fields;
		assert.ok(fields.find(field => field.name === '📝 Note').value.endsWith('Good fight'));
		// One field more, or the same number when the rejection's reason was the note already
		const before = log.find(post => post.embeds).embeds[0].data.fields;
		assert.equal(fields.length, before.filter(field => field.name !== '📝 Note').length + 1);
		assert.equal(file.status, first[0] === 'duel.approve' ? 'approved' : 'rejected');
	}
});

/// A rejection's reason can be changed with the Note button, whose pop-up starts with it. Reopen then keeps the new text
test('Note edits a rejection\'s reason, and Reopen keeps it', async (t) => {
	const rejected = await approve(t, { first: ['duel.decline'], button: 'duel.note' });
	assert.deepEqual(rejected.popups, [null, 'Too little RP']);
	assert.equal(noteText(rejected.embed).length, 1);
	assert.ok(noteText(rejected.embed)[0].endsWith('Good fight'));
	assert.ok(noteText(rejected.logEdits[0].embeds[0])[0].endsWith('Good fight'));

	const reopened = await approve(t, { first: ['duel.decline', 'duel.note'], button: 'duel.reopen' });
	assert.deepEqual(reopened.file.comments.map(c => c.text), ['Good fight']);
	assert.ok(noteText(reopened.embed)[0].endsWith('Good fight'));
	assert.equal(reopened.file.status, 'pending');
});

/// If someone else saved the note while the pop-up was open, this one isn't saved over it unseen. The DM gets their text back
test('a note changed by someone else meanwhile isn\'t overwritten', async (t) => {
	const meanwhile = (award) => { award.comments = [{ user: CORIN, text: 'Theirs', at: award.comments[0].at + 1 }]; };
	const { file, replies } = await approve(t, { first: [{ button: 'duel.note', text: 'Good fight' }], button: 'duel.note',
		noteAs: 'Mine', meanwhile });
	assert.ok(replies[0].startsWith('Someone else changed the note'), replies[0]);
	assert.ok(replies[0].includes('Mine'));
	assert.deepEqual(file.comments.map(c => c.text), ['Theirs']);
});

/// While a decision is cut off part way, the note is refused: finishing the decision wouldn't show it in the exp log post
test('a note waits for a decision cut off by a restart', async (t) => {
	const { file, replies } = await approve(t, { logCutOff: true, first: ['duel.approve'], button: 'duel.note' });
	assert.ok(replies[1].startsWith('This duel was cut off while being decided'), replies[1]);
	assert.ok(replies[1].includes('Good fight'));
	assert.equal(file.comments, undefined);
});

/// If the note can't be read when Note is clicked, the DM is told privately and gets no pop-up: an empty box would look like a
/// removal. Here the file has a status no award can have, so reading it fails
test('a note that can\'t be read opens no pop-up', async (t) => {
	const { replies, popups, edits } = await approve(t, { button: 'duel.note', change: award => { award.status = 'lost'; } });
	assert.deepEqual(popups, []);
	assert.ok(replies[0].startsWith('The note couldn\'t be read'), replies[0]);
	assert.equal(edits.length, 0);
});

/// Closing the pop-up, or not sending it in time, changes nothing
test('closing the note\'s pop-up changes nothing', async (t) => {
	const { file, edits, replies } = await approve(t, { noteAs: null, button: 'duel.note' });
	assert.deepEqual([file.comments, edits.length, replies.length], [undefined, 0, 0]);
});

// ── Edit: changing the winner, and setting exp by hand ──────────────────

/// Each character's result and exp in the file, in the file's order: Alder, then Corin Vale
const results = (file) => file.participants.map(p => [p.char, p.win, p.reward.xp.calc]);

/// Alder beat Corin Vale for 450 and 150. With Corin Vale (level 6) as the winner, the loser is level 5, so it is 375 and 125
const AS_CLOSED = [['Alder', true, 450], ['Corin Vale', false, 150]];
const CHANGED = [['Alder', false, 125], ['Corin Vale', true, 375]];

/// Changing the winner works both sides out again and shows them on the DMs' post, in the same edit as the file. The post says
/// that it was changed, but the reason is only in the file. The rest of the post and the buttons stay
test('Edit changes the winner and both sides\' exp', async (t) => {
	const { file, embed, edits, replies } = await approve(t, { button: 'duel.edit' });
	assert.deepEqual(results(file), CHANGED);
	assert.equal(file.status, 'pending');
	assert.deepEqual(file.corrections.map(c => [c.user, c.field, c.from, c.to, c.reason, Number.isFinite(c.at)]),
		[[ALDER, 'winner', 'Alder', 'Corin Vale', 'HP was late', true]]);

	const [win, loss, ...rest] = embed.fields;
	assert.equal(win.name, '👑 Win: Corin Vale (Level 6)');
	assert.equal(win.value, `<@${CORIN}>- \`375\`xp [of \`600\` cap]\nRP: \`10\` Posts, \`5000\` Chars\nHP: <\`0\`/\`47\`>`);
	assert.equal(loss.name, '💀 Loss: Alder (Level 5)');
	assert.equal(loss.value, `<@${ALDER}>- \`125\`xp [of \`500\` cap]\nRP: \`10\` Posts, \`5000\` Chars\nHP: <\`47\`/\`55\`>`);
	assert.deepEqual(rest.map(field => field.name), ['Start Links', 'Transcript', 'Data']);
	assert.equal(embed.description, `${EDIT.MARK}\n${LAYOUT.SPACER}`);
	assert.ok(!JSON.stringify(embed).includes('HP was late'));

	assert.equal(edits.length, 1);
	assert.equal(edits[0].components, undefined);
	assert.deepEqual(replies, []);
});

/// Approving pays the changed amounts. The exp log post says the duel was changed, without the reason. One that wasn't changed
/// doesn't say so
test('a changed duel is approved with the new amounts', async (t) => {
	const { file, log } = await approve(t, { first: ['duel.edit'] });
	assert.equal(file.status, 'approved');
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [125, 375]);
	const post = log.find(one => one.embeds).embeds[0].data;
	assert.equal(post.fields[0].name, '👑 Win: Corin Vale (Level 6)');
	assert.ok(post.fields[0].value.includes('`375`xp'));
	assert.equal(post.description, `✅ Duel Approved\n${EDIT.MARK}\n${LAYOUT.SPACER}`);
	assert.ok(!JSON.stringify(log).includes('HP was late'));

	const unchanged = await approve(t);
	assert.equal(unchanged.log[0].embeds[0].data.description, `✅ Duel Approved\n${LAYOUT.SPACER}`);
});

/// Changing it back gives the first amounts again. The file keeps both changes, and the post still has only one line about them
test('changing the winner twice gives the first amounts back', async (t) => {
	const { file, embed } = await approve(t, { first: ['duel.edit'], button: 'duel.edit' });
	assert.deepEqual(results(file), AS_CLOSED);
	assert.deepEqual(file.corrections.map(c => c.to), ['Corin Vale', 'Alder']);
	assert.equal(embed.description.split(EDIT.MARK).length - 1, 1);
	assert.equal(embed.fields.length, 5);
});

/// Undo and Reopen put the post back as it was before the decision, so with the change
test('undo and Reopen keep the changed winner', async (t) => {
	for (const [decide, back] of [['duel.approve', 'duel.undo'], ['duel.decline', 'duel.reopen']])
	{
		const { file, embed } = await approve(t, { first: ['duel.edit', decide], button: back });
		assert.equal(file.status, 'pending', back);
		assert.deepEqual(results(file), CHANGED, back);
		assert.ok(embed.description.includes(EDIT.MARK), back);
	}
});

/// Cancel and no answer leave the duel as it was
test('cancelling Edit changes nothing', async (t) => {
	for (const editAs of ['cancel', null, 'xp-cancel'])
	{
		const { file, edits, replies } = await approve(t, { button: 'duel.edit', editAs });
		assert.deepEqual(results(file), AS_CLOSED);
		assert.deepEqual([file.corrections, edits.length, replies], [undefined, 0, ['Nothing was changed.']]);
	}
});

/// A decided duel can't be changed: its exp is already given. Neither can one whose decision was cut off part way. The DM is told
/// before the menu is shown
test('Edit refuses a decided duel, and one cut off while being decided', async (t) => {
	const decided = await approve(t, { button: 'duel.edit', change: award => { award.status = 'approved'; } });
	assert.ok(decided.replies[0].startsWith('This duel has already been decided'), decided.replies[0]);
	assert.deepEqual([decided.asked.length, decided.edits.length], [0, 0]);

	const cutOff = await approve(t, { logCutOff: true, first: ['duel.approve'], button: 'duel.edit' });
	assert.ok(cutOff.replies[1].startsWith('This duel was cut off while being decided'), cutOff.replies[1]);
	assert.deepEqual([cutOff.asked.length, cutOff.edits.length], [0, 0]);
});

/// While a DM types the reason, another can approve the duel, or make the same change. It is checked again before saving
test('Edit checks the duel again after the reason is typed', async (t) => {
	const approved = await approve(t, { button: 'duel.edit', meanwhile: award => { award.status = 'approved'; } });
	assert.ok(approved.replies[0].startsWith('This duel has already been decided'), approved.replies[0]);
	assert.deepEqual([approved.asked.length, approved.edits.length], [2, 0]);

	const change = (award) => { award.corrections = [{ user: CORIN, at: 1, field: 'winner', from: 'A', to: 'B', reason: 'Theirs' }]; };
	const changed = await approve(t, { button: 'duel.edit', meanwhile: change });
	assert.ok(changed.replies[0].startsWith('Someone else changed this duel'), changed.replies[0]);
	assert.equal(changed.edits.length, 0);
});

/// Only Staff, Moderators and Builders may edit. A Helper, who may approve, is told so and isn't shown the menu
test('only Staff, Moderators and Builders can edit', async (t) => {
	const { Staff, Moderator, Builder, Helper } = config.role;
	for (const role of [Staff, Moderator, Builder])
		assert.deepEqual(results((await approve(t, { button: 'duel.edit', role })).file), CHANGED);
	const helper = await approve(t, { button: 'duel.edit', role: Helper });
	assert.deepEqual(helper.replies, ['Only Staff, Moderators and Builders can edit a duel.']);
	assert.deepEqual([helper.asked.length, helper.edits.length], [0, 0]);
	assert.equal((await approve(t, { role: Helper })).file.status, 'approved');
});

/// Each character's calculated exp, and the one set by hand, if any
const exp = (file) => file.participants.map(p => [p.reward.xp.calc, p.reward.xp.override ?? null]);

/// Exp set by hand is shown on the DMs' post and saved next to the calculated exp, for that character only. The log in the file
/// says whose it was, and what it was before: null is the calculated exp
test('Edit sets one character\'s exp', async (t) => {
	const { file, embed, popups } = await approve(t, { button: 'duel.edit', editAs: 'xp-0' });
	assert.deepEqual(exp(file), [[450, 600], [150, null]]);
	const [{ user, field, char, calc, from, to, reason }] = file.corrections;
	assert.deepEqual([user, field, char, calc, from, to, reason], [ALDER, 'xp', 'Alder', 450, null, 600, 'HP was late']);
	assert.ok(embed.fields[0].value.includes('`600`xp'));
	assert.ok(embed.fields[1].value.includes('`150`xp'));
	assert.equal(embed.description, `${EDIT.MARK}\n${LAYOUT.SPACER}`);
	assert.deepEqual(popups, [null]);
});

/// Emptying the box goes back to the calculated exp. It starts with the amount set by hand
test('an empty amount goes back to the calculated exp', async (t) => {
	const { file, embed, popups } = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: 'xp-0', amountAs: ['600', ''] });
	assert.deepEqual(popups, [null, '600']);
	assert.deepEqual(exp(file), [[450, null], [150, null]]);
	assert.deepEqual(file.corrections.map(c => [c.from, c.to]), [[null, 600], [600, null]]);
	assert.ok(embed.fields[0].value.includes('`450`xp'));
});

/// Levels 0-2 can't earn exp from duels, so approving would cut any amount to 0. Set Exp says so in its menu and asks for nothing. The
/// other character's exp can still be set
test('Set Exp is refused for a level that can\'t earn exp', async (t) => {
	const low = await approve(t, { ...editTimes(2), editAs: ['level-0', 'xp-0'], amountAs: ['2', '600'] });
	assert.ok(low.replies[0].includes('can\'t earn exp from duels'), low.replies[0]);
	// Only Level Correction opened a pop-up and changed the post
	assert.deepEqual([low.popups.length, low.edits.length, low.file.corrections.length], [1, 1, 1]);
	const [option] = low.asked.at(-1).components[0].toJSON().components[0].options;
	assert.equal(option.description, 'Not possible: level 2 can\'t earn exp from duels');

	const other = await approve(t, { ...editTimes(2), editAs: ['level-0', 'xp-1'], amountAs: ['2', '300'] });
	assert.equal(exp(other.file)[1][1], 300);
});

/// A comma between thousands is fine. Anything that isn't a whole number, or could mean two things, changes nothing, and neither
/// does the amount that is there already
test('only a whole number is taken as exp', async (t) => {
	assert.deepEqual(exp((await approve(t, { button: 'duel.edit', editAs: 'xp-0', amountAs: ' 1,200 ' })).file)[0], [450, 1200]);
	for (const amountAs of ['-5', '1.5', '1,5', 'half', '100000'])
	{
		const { file, replies, edits } = await approve(t, { button: 'duel.edit', editAs: 'xp-0', amountAs });
		assert.ok(replies[0].startsWith('That isn\'t an amount of exp'), amountAs);
		assert.deepEqual([exp(file)[0], edits.length], [[450, null], 0], amountAs);
	}
	const empty = await approve(t, { button: 'duel.edit', editAs: 'xp-0', amountAs: '' });
	assert.deepEqual([empty.replies, empty.edits.length], [['That is what it was already, so nothing was changed.'], 0]);
});

/// Changing the winner starts over from the calculated exp, whoever had exp set by hand: here the loser's 0, or the winner's 600.
/// The log keeps what was cleared. Without any, it says nothing about it
test('changing the winner clears exp set by hand', async (t) => {
	for (const [editAs, amountAs, cleared] of [['xp-1', '0', { char: 'Corin Vale', xp: 0 }], ['xp-0', '600', { char: 'Alder', xp: 600 }]])
	{
		const { file, embed } = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: [editAs, 'change'], amountAs });
		assert.deepEqual(exp(file), [[125, null], [375, null]]);
		assert.ok(embed.fields[0].value.includes('`375`xp'));
		assert.ok(embed.fields[1].value.includes('`125`xp'));
		assert.deepEqual(file.corrections[1].cleared, [cleared]);
	}
	assert.ok(!('cleared' in (await approve(t, { button: 'duel.edit' })).file.corrections[0]));
});

/// A draw gives both the same exp as the ⏸️ button (OLD_BUTTONS): half of the 600 at stake, as Corin Vale is level 6. Both posts show
/// a draw instead of a winner and a loser, and exp set by hand before it is cleared
test('Edit can make a duel a draw', async (t) => {
	const { file, embed, log } = await approve(t, { first: [{ button: 'duel.edit' }, { button: 'duel.edit' }], editAs: ['xp-0', 'outcome-draw'] });
	assert.deepEqual(exp(file), [[300, null], [300, null]]);
	assert.equal(file.meta.draw, true);
	assert.deepEqual([file.corrections[1].from, file.corrections[1].to], ['Alder', 'Draw']);
	const names = ['⚖️ Draw: Alder (Level 5)', '⚖️ Draw: Corin Vale (Level 6)'];
	assert.deepEqual(embed.fields.slice(0, 2).map(field => field.name), names);
	assert.deepEqual(log[0].embeds[0].data.fields.slice(0, 2).map(field => field.name), names);

	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [300, 300]);
});

/// Picking a winner ends the draw, with the exp of a normal win. Picking Draw again changes nothing
test('a draw can be changed back to a win', async (t) => {
	const won = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: ['outcome-draw', 'outcome-0'] });
	assert.deepEqual(results(won.file), AS_CLOSED);
	assert.equal(won.file.meta.draw, undefined);
	assert.deepEqual([won.file.corrections[1].from, won.file.corrections[1].to], ['Draw', 'Alder']);
	assert.equal(won.embed.fields[0].name, '👑 Win: Alder (Level 5)');

	const again = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: 'outcome-draw' });
	assert.deepEqual([again.replies, again.edits.length], [['That is what it was already, so nothing was changed.'], 1]);
});

/// Recalculate, in both menus, goes back to the duel as it was closed: Alder is the only one standing, so the winner, with the exp for
/// that. Tried after another winner, a draw, and exp set by hand, which it clears even though the winner stays
test('Recalculate starts over with the winner by HP', async (t) => {
	for (const recalculate of ['outcome-recalculate', 'xp-recalculate'])
		for (const before of ['outcome-1', 'outcome-draw', 'xp-1'])
		{
			const { file, embed } = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: [before, recalculate] });
			assert.deepEqual(results(file), AS_CLOSED, `${before}, ${recalculate}`);
			assert.deepEqual(exp(file), [[450, null], [150, null]]);
			assert.equal(file.meta.draw, undefined);
			const [, { field, to, cleared, recalculated, reason }] = file.corrections;
			assert.deepEqual([field, to, recalculated, reason], ['winner', 'Alder', true, 'HP was late']);
			assert.deepEqual(cleared, before === 'xp-1' ? [{ char: 'Corin Vale', xp: 600 }] : undefined);
			assert.equal(embed.fields[0].name, '👑 Win: Alder (Level 5)');
		}
	const same = await approve(t, { button: 'duel.edit', editAs: 'outcome-recalculate' });
	assert.deepEqual([same.replies, same.edits.length], [['That is what it was already, so nothing was changed.'], 0]);
});

/// If both or neither are standing, the HP doesn't show who won. Recalculate then changes nothing, and says so without asking why
test('Recalculate needs the HP to show who won', async (t) => {
	for (const hp of [[47, 10], [0, 0]])
	{
		const change = (award) => { award.participants.forEach((p, i) => { p.hp = hp[i]; }); };
		const { file, replies, edits, popups } = await approve(t, { change, button: 'duel.edit', editAs: 'xp-recalculate' });
		assert.ok(replies[0].startsWith('The HP doesn\'t show who won'), replies[0]);
		assert.deepEqual([file.corrections, edits.length, popups.length], [undefined, 0, 0]);
	}
});

/// The menu shows everyone, so the winner can be picked again. That changes nothing, and clears nothing
test('picking the same winner changes nothing', async (t) => {
	const { file, replies, edits } = await approve(t, { first: ['duel.edit'], button: 'duel.edit', editAs: ['xp-0', 'outcome-0'] });
	assert.deepEqual(exp(file), [[450, 600], [150, null]]);
	assert.deepEqual([replies, edits.length], [['That is what it was already, so nothing was changed.'], 1]);
});

/// The daily cap counts the exp set by hand, not the calculated 450. Of Alder's cap of 500, 0 uses nothing, 200 uses 200, and 600 is
/// cut to 500 and uses it all. A second duel that day, worth 450, gets as much of that as still fits
test('exp set by hand is what counts against the cap', async (t) => {
	for (const [amountAs, given, left] of [['0', 0, 450], ['200', 200, 300], ['600', 500, 0]])
	{
		const store = memoryStore();
		const { file, log } = await approve(t, { store, first: ['duel.edit'], editAs: 'xp-0', amountAs });
		assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [given, 150], amountAs);
		assert.ok(expLines(log)[0].includes(`\`${given}\`xp`), expLines(log)[0]);
		const second = await approve(t, { store, postId: '600000000000000002' });
		assert.deepEqual(second.file.participants.map(p => p.reward.xp.applied), [left, 150], amountAs);
	}
});

/// When the cap is nearly used up, exp set by hand only gets what is left, however high it is: here 50 of Alder's 500
test('exp set by hand can\'t go past what is left of the cap', async (t) => {
	const store = memoryStore();
	await approve(t, { store });
	const { file } = await approve(t, { store, postId: '600000000000000002', first: ['duel.edit'], editAs: 'xp-0', amountAs: '900' });
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [50, 150]);
});

/// Undo takes the approval back, but not the exp set by hand, so approving again gives the same
test('undo keeps exp set by hand', async (t) => {
	const { file } = await approve(t, { first: ['duel.edit', 'duel.approve', 'duel.undo'], editAs: 'xp-0', amountAs: '200' });
	assert.equal(file.status, 'approved');
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [200, 150]);
});

// ── Edit: correcting a level ─────────────────────────────────────────────

/// Alder (5) beat Corin Vale (6). The loser's level decides both sides' exp, and each side's own level limits theirs: a level 3 can't
/// get more than 150, and a level 5 not more than 500. The box starts with the level as it is. The winner stays, and the file says
/// what the level was
test('Edit corrects a level, and both sides\' exp with it', async (t) => {
	for (const [editAs, amountAs, amounts, before] of [['level-1', '5', [375, 125], 6], ['level-1', ' 7 ', [500, 187], 6],
		['level-0', '3', [150, 150], 5]])
	{
		const { file, embed, popups } = await approve(t, { button: 'duel.edit', editAs, amountAs });
		const place = Number(editAs.at(-1)), level = Number(amountAs);
		assert.equal(file.participants[place].level, level);
		assert.deepEqual(results(file), [['Alder', true, amounts[0]], ['Corin Vale', false, amounts[1]]]);
		assert.deepEqual(popups, [String(before)]);
		const [{ user, field, char, from, to, reason }] = file.corrections;
		assert.deepEqual([user, field, char, from, to, reason],
			[ALDER, 'level', ['Alder', 'Corin Vale'][place], before, level, 'HP was late']);
		assert.ok(embed.fields[place].name.endsWith(`(Level ${level})`), embed.fields[place].name);
		amounts.forEach((amount, i) => assert.ok(embed.fields[i].value.includes(`\`${amount}\`xp`), embed.fields[i].value));
		assert.equal(embed.description, `${EDIT.MARK}\n${LAYOUT.SPACER}`);
	}
});

/// Only 1 to 20 is a level. Anything else changes nothing, and neither does the level that is there already
test('only a level from 1 to 20 is taken', async (t) => {
	for (const amountAs of ['0', '21', '-5', '5.5', 'six', ''])
	{
		const { file, replies, edits } = await approve(t, { button: 'duel.edit', editAs: 'level-1', amountAs });
		assert.ok(replies[0].startsWith('That isn\'t a level'), amountAs);
		assert.deepEqual([file.participants[1].level, file.corrections, edits.length], [6, undefined, 0], amountAs);
	}
	const same = await approve(t, { button: 'duel.edit', editAs: 'level-1', amountAs: '6' });
	assert.deepEqual([same.replies, same.edits.length], [['That is what it was already, so nothing was changed.'], 0]);
});

/// A level corrected after the duel was approved, which has to be undone first. The new approval gives and logs the corrected amounts,
/// and the cap counts only those: 375 of Alder's 500, so a second duel that day has 125 left
test('an undone duel is approved with the corrected level', async (t) => {
	const store = memoryStore();
	const { file, log } = await approve(t, { store, first: ['duel.approve', 'duel.undo', 'duel.edit'], editAs: 'level-1', amountAs: '5' });
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [375, 125]);
	assert.ok(log.at(-1).embeds[0].data.fields[1].name.endsWith('(Level 5)'), log.at(-1).embeds[0].data.fields[1].name);
	const second = await approve(t, { store, postId: '600000000000000002' });
	assert.equal(second.file.participants[0].reward.xp.applied, 125);
});

/// The exp log post reminds a player whose level was corrected to run !xp, because the bot's own record still has the old one. The line
/// is the last one under that character, whoever won. There is none if no level was corrected, if it ended up as it was, or if the duel
/// is rejected
test('a corrected level reminds the player to run !xp', async (t) => {
	const line = `\n- Level overridden. Run \`!xp\` in <#${config.chan.xpSpam}>`;
	// Whether the winner's and the loser's fields end with the line
	const reminded = async (options) => {
		const fields = (await approve(t, options)).log.at(-1).embeds[0].data.fields;
		assert.ok(!fields.slice(2).some(field => field.value.includes('Level overridden')));
		return fields.slice(0, 2).map(field => field.value.endsWith(line));
	};
	const twice = ['duel.edit', 'duel.edit'];
	assert.deepEqual(await reminded({ first: ['duel.edit'], editAs: 'level-0', amountAs: '4' }), [true, false]);
	assert.deepEqual(await reminded({ first: ['duel.edit'], editAs: 'level-1', amountAs: '5' }), [false, true]);
	assert.deepEqual(await reminded({ first: twice, editAs: ['level-0', 'level-1'], amountAs: ['4', '5'] }), [true, true]);
	// Corin Vale's level, and then Corin Vale as the winner
	assert.deepEqual(await reminded({ first: twice, editAs: ['level-1', 'outcome-1'], amountAs: '5' }), [true, false]);

	for (const options of [{}, { first: ['duel.edit'], editAs: 'xp-0' }, { first: twice, editAs: ['level-1', 'reverse'], amountAs: '5' },
		{ first: twice, editAs: 'level-1', amountAs: ['5', '6'] },
		{ first: ['duel.edit'], editAs: 'level-1', amountAs: '5', button: 'duel.decline' }])
		assert.deepEqual(await reminded(options), [false, false], JSON.stringify(options));
});

/// Exp set by hand was meant for the old level, so a correction clears it for both, whoever's level it is: here Alder's 600 and Corin
/// Vale's 200. The log keeps it, and reversing brings it back with the old level. Without any, the log says nothing about it. It can
/// be set again afterwards
test('a corrected level clears exp set by hand, and reversing brings it back', async (t) => {
	const byHand = { editAs: ['xp-0', 'xp-1', 'level-1', 'reverse'], amountAs: ['600', '200', '5'] };
	const { file, embed } = await approve(t, { ...editTimes(3), ...byHand });
	assert.deepEqual(exp(file), [[375, null], [125, null]]);
	assert.deepEqual(file.corrections[2].cleared, [{ char: 'Alder', xp: 600 }, { char: 'Corin Vale', xp: 200 }]);
	assert.ok(embed.fields[0].value.includes('`375`xp') && embed.fields[1].value.includes('`125`xp'));

	const reversed = await approve(t, { ...editTimes(4), ...byHand });
	assert.deepEqual(exp(reversed.file), [[450, 600], [150, 200]]);
	assert.deepEqual([reversed.file.participants[1].level, reversed.file.corrections.length], [6, 2]);
	assert.equal(reversed.embed.fields[1].name, '💀 Loss: Corin Vale (Level 6)');

	const again = await approve(t, { ...editTimes(2), editAs: ['level-1', 'xp-0'], amountAs: ['5', '300'] });
	assert.deepEqual(exp(again.file), [[375, 300], [125, null]]);
	assert.ok(!('cleared' in again.file.corrections[0]));
});

/// A draw stays a draw. Its exp goes by the loser's level, so both amounts change, and reversing gives the ones from before
test('a corrected level keeps a draw', async (t) => {
	const draw = { editAs: ['outcome-draw', 'level-1', 'reverse'], amountAs: '5' };
	assert.deepEqual(exp((await approve(t, { ...editTimes(2), ...draw })).file), [[250, null], [250, null]]);
	assert.deepEqual(exp((await approve(t, { ...editTimes(3), ...draw })).file), [[300, null], [300, null]]);
});

// ── Edit: taking changes back ───────────────────────────────────────────

/// Several edits one after another, with the answers to each in editAs. The last one is the click that counts in the results
const editTimes = (count) => ({ first: Array(count - 1).fill('duel.edit'), button: 'duel.edit' });

/// Reverse puts back the amount from before the latest change, one change at a time, without asking for a reason. A reversed change
/// is gone from the file, and the post stops saying "Manually updated" once none is left
test('Reverse takes back one change at a time', async (t) => {
	const once = await approve(t, { ...editTimes(3), editAs: ['xp-0', 'xp-0', 'reverse'], amountAs: ['600', '700'] });
	assert.deepEqual(exp(once.file), [[450, 600], [150, null]]);
	assert.deepEqual(once.file.corrections.map(c => c.to), [600]);
	assert.ok(once.embed.fields[0].value.includes('`600`xp'));
	assert.equal(once.embed.description, `${EDIT.MARK}\n${LAYOUT.SPACER}`);
	assert.equal(once.popups.length, 2);

	const twice = await approve(t, { ...editTimes(4), editAs: ['xp-0', 'xp-0', 'reverse'], amountAs: ['600', '700'] });
	assert.deepEqual(exp(twice.file), [[450, null], [150, null]]);
	assert.equal(twice.file.corrections, undefined);
	assert.ok(twice.embed.fields[0].value.includes('`450`xp'));
	assert.equal(twice.embed.description, LAYOUT.SPACER);
	assert.equal(twice.embed.fields.length, 5);
	assert.deepEqual(twice.replies, []);
});

/// A new winner clears exp set by hand, and so does Recalculate. Reversing either brings that exp back, with the winner from before
test('reversing an outcome brings back the exp it cleared', async (t) => {
	for (const outcome of ['outcome-1', 'outcome-draw', 'outcome-recalculate'])
	{
		const { file, embed } = await approve(t, { ...editTimes(3), editAs: ['xp-1', outcome, 'reverse'], amountAs: '0' });
		assert.deepEqual(results(file), AS_CLOSED, outcome);
		assert.deepEqual(exp(file), [[450, null], [150, 0]], outcome);
		assert.equal(file.meta.draw, undefined);
		assert.equal(file.corrections.length, 1);
		assert.equal(embed.fields[0].name, '👑 Win: Alder (Level 5)');
	}
});

/// A draw's exp goes by the loser's level, so going back to one needs to know who was winning when it was made: Alder, so 300 each.
/// With Corin Vale, who won afterwards, it would be 250
test('reversing back to a draw gives the draw\'s exp', async (t) => {
	const editAs = ['outcome-draw', 'outcome-1', 'reverse'];
	const draw = await approve(t, { ...editTimes(3), editAs });
	assert.deepEqual(results(draw.file), [['Alder', true, 300], ['Corin Vale', false, 300]]);
	assert.equal(draw.file.meta.draw, true);
	assert.equal(draw.embed.fields[0].name, '⚖️ Draw: Alder (Level 5)');

	const won = await approve(t, { ...editTimes(4), editAs });
	assert.deepEqual(results(won.file), AS_CLOSED);
	assert.deepEqual([won.file.meta.draw, won.file.corrections], [undefined, undefined]);
});

/// Clear All puts the duel back as it was closed, also when the HP doesn't show who won. The note isn't a change, so it stays
test('Clear All puts the duel back as it was closed', async (t) => {
	for (const hp of [[47, 0], [47, 10], [0, 0]])
	{
		const change = (award) => { award.participants.forEach((p, i) => { p.hp = hp[i]; }); };
		const closed = await approve(t, { change, button: 'duel.edit', editAs: 'cancel' });
		const editAs = ['xp-0', 'level-1', 'outcome-draw', 'outcome-1', 'level-0', 'xp-1', 'clear'];
		const { first, button } = editTimes(7);
		const { file, embed } = await approve(t, { change, first: ['duel.note', ...first], button, editAs, amountAs: ['600', '5', '4', '600'] });
		assert.deepEqual(file.participants, closed.file.participants);
		assert.deepEqual([file.meta, file.corrections], [closed.file.meta, undefined]);
		assert.equal(file.comments.length, 1);
		assert.deepEqual(embed.fields.slice(0, 2).map(field => field.name), ['👑 Win: Alder (Level 5)', '💀 Loss: Corin Vale (Level 6)']);
		assert.ok(embed.fields[0].value.includes('`450`xp') && embed.fields[1].value.includes('`150`xp'));
		assert.equal(embed.description, LAYOUT.SPACER);
	}
});

/// Approving afterwards gives the first amounts, and the exp log post doesn't say the duel was changed
test('a duel with every change taken back is approved as if it never was changed', async (t) => {
	const { file, log } = await approve(t, { first: ['duel.edit', 'duel.edit'], editAs: ['outcome-1', 'clear'] });
	assert.deepEqual(file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.equal(log[0].embeds[0].data.description, `✅ Duel Approved\n${LAYOUT.SPACER}`);
});

/// Someone with only the Staff role can take back their own changes. Clear All needs every change to be theirs, and Reverse the
/// latest. Moderators and Builders can take back anyone's
test('Staff can only take back their own changes', async (t) => {
	const { Staff, Moderator, Builder } = config.role;
	// Corin Vale's player makes the first change and Alder's the second. Alder's then clicks
	const first = [{ button: 'duel.edit', by: CORIN }, 'duel.edit'];
	const take = async (how, role, changes = first) =>
		await approve(t, { first: changes, button: 'duel.edit', editAs: [...changes.map(() => 'change'), how], role });

	assert.equal((await take('reverse', Staff)).file.corrections.length, 1);
	for (const [how, changes] of [['clear', first], ['reverse', first.slice(0, 1)]])
	{
		const refused = await take(how, Staff, changes);
		assert.ok(refused.replies[0].startsWith('Cannot reverse someone else\'s change'), refused.replies[0]);
		assert.equal(refused.file.corrections.length, changes.length);
		for (const role of [Moderator, Builder])
			assert.equal((await take(how, role, changes)).file.corrections, undefined);
	}
});

/// The first menu offers both only once there is something to take back. Reverse gives the exp or the level it goes back to, and
/// for every change of winner, a draw and Recalculate included, only that it is taken back
test('the menu says what taking back would do', async (t) => {
	const offered = async (editAs, amountAs = '600') => {
		const { asked } = await approve(t, { ...editTimes(editAs.length), editAs, amountAs });
		return asked.at(-1).components[0].toJSON().components[0].options.slice(3, -1).map(o => [o.value, o.description]);
	};
	assert.deepEqual(await offered(['cancel']), []);
	assert.deepEqual(await offered(['xp-0', 'cancel']), [['reverse', 'Alder\'s exp back to 450 (calculated), not 600.'],
		['clear', 'Back to how the duel was closed. Reverses 1 change']]);
	assert.equal((await offered(['level-1', 'cancel'], '5'))[0][1], 'Corin Vale\'s level back to 6, not 5.');
	for (const editAs of [['outcome-1'], ['outcome-draw'], ['outcome-draw', 'outcome-1'], ['xp-1', 'outcome-recalculate']])
		assert.equal((await offered([...editAs, 'cancel']))[0][1], 'Undo winner override', editAs.join(', '));
	assert.equal((await offered(['outcome-1', 'xp-0', 'cancel']))[1][1], 'Back to how the duel was closed. Reverses 2 changes');
});

/// While a DM answers, another can take back a change and make a new one. There are then as many as before, but it is still noticed
test('Edit notices another change even if there are as many as before', async (t) => {
	const meanwhile = (award) => {
		if (award.corrections)
			award.corrections = [{ user: CORIN, at: 1, field: 'winner', from: 'Alder', to: 'Draw', reason: 'Theirs' }];
	};
	const { replies, edits } = await approve(t, { ...editTimes(2), editAs: 'xp-0', amountAs: ['600', '700'], meanwhile });
	assert.ok(replies[0].startsWith('Someone else changed this duel'), replies[0]);
	assert.equal(edits.length, 1);
});

// ── Which action a click runs ───────────────────────────────────────────

///
/// Click a button on a stand-in post, and say how the click was answered first and what ran. The post's own actions are
/// swapped for stand-ins that only note their name, and put back afterwards, so nothing is read or posted.
///   customId   the button
///   withFile   whether the post has an award file
///   extra      actions to add for this click
///
async function route(t, customId, { withFile = true, extra = {} } = {})
{
	const ran = [], deferred = [];
	const saved = { ...command.fileActions };
	for (const name of Object.keys(saved))
		command.fileActions[name] = { ...saved[name], run: () => () => { ran.push(name); } };
	Object.assign(command.fileActions, extra);
	t.mock.method(DuelUtils, 'approveDuel', async () => { ran.push('approveDuel'); });
	t.mock.method(DuelUtils, 'undoApproval', async () => { ran.push('undoApproval'); });
	try
	{
		await command.button({
			customId, message: { attachments: withFile ? [{ name: 'award.json' }] : [] },
			deferReply: async (options) => { deferred.push(options ?? {}); }, deleteReply: async () => {},
		});
	}
	finally
	{
		for (const name of Object.keys(command.fileActions))
			delete command.fileActions[name];
		Object.assign(command.fileActions, saved);
	}
	return { ran, deferred };
}

/// On a post with a file, each button runs its own action, and any other button decides. Each is answered privately first
test('each button on a post with a file runs its own action, answered privately', async (t) => {
	const cases = { 'duel.undo': 'duel.undo', 'duel.reopen': 'duel.reopen', 'duel.edit': 'duel.edit', 'duel.approve': 'decide', 'duel.decline': 'decide' };
	for (const [customId, action] of Object.entries(cases))
	{
		const { ran, deferred } = await route(t, customId);
		assert.deepEqual(ran, [action], customId);
		assert.deepEqual(deferred, [{ flags: MessageFlags.Ephemeral }], customId);
	}
});

/// An action that opens with a pop-up gets the click unanswered, so it can show the pop-up first
test('an action that opens with a pop-up isn\'t answered first', async (t) => {
	let given = null;
	const extra = { 'duel.popup': { popup: true, run: () => (interaction) => { given = interaction; } } };
	const { deferred } = await route(t, 'duel.popup', { extra });
	assert.equal(given?.customId, 'duel.popup');
	assert.equal(deferred.length, 0);
});

/// Note is one: its pop-up is the click's first answer
test('Note opens with its pop-up', async (t) => {
	assert.deepEqual(await route(t, 'duel.note'), { ran: ['duel.note'], deferred: [] });
});

/// Posts without a file keep the old code for Undo and the decision buttons. The buttons that need the file do nothing there
test('a post without a file uses the old code, and ignores the buttons that need a file', async (t) => {
	assert.deepEqual((await route(t, 'duel.undo', { withFile: false })).ran, ['undoApproval']);
	assert.deepEqual((await route(t, 'duel.approve', { withFile: false })).ran, ['approveDuel']);
	for (const customId of ['duel.reopen', 'duel.backdate', 'duel.break', 'duel.note', 'duel.edit'])
		assert.deepEqual(await route(t, customId, { withFile: false }), { ran: [], deferred: [] }, customId);
});

// ── Canceling ───────────────────────────────────────────────────────────

/// 👎 answers with an embed and posts nothing. The duel can then be closed after all, so it isn't left locked.
test('👎 answers with an embed and posts nothing', async (t) => {
	const { reply, rp, mech, dm, isClosed } = await closeDuel(t, { dev: false, answer: '👎' });
	assert.equal(reply.embeds.length, 1);
	assert.equal(reply.embeds[0].data.title, 'Duel Canceled');
	assert.ok(reply.embeds[0].data.description.includes('tell a DM'));
	assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [0, 0, 0, false]);
	assert.equal((await closeDuel(t, { dev: false })).isClosed, true);
});

// ── What the players are told ───────────────────────────────────────────

/// The 👍 / 👎 question shows each character's player and HP, and that the wolf was left out. The HP must not end up in
/// the duel's data, because that is sent along with the approval post.
test('the confirmation shows the HP and who was left out', async (t) => {
	const { followUps: [question], closed } = await closeDuel(t, { dev: false });
	const [win, loss, leftOut] = question.embeds[0].data.fields;
	assert.ok(win.name.includes('Alder') && win.value.includes('HP: <`47`/`55`>'));
	assert.ok(loss.name.includes('Corin Vale') && loss.value.includes('HP: <`0`/`47`>'));
	assert.ok(leftOut.value.includes('`Wolf`') && leftOut.value.includes('!setup'));
	assert.ok(!('hp' in closed.winner));
	// A wrong winner or HP is for a DM to sort out
	assert.ok(question.embeds[0].data.description.includes('tell a DM'));
});

/// The summary has the HP too, both in the RP channel and in the command's reply. So do the DMs' post and a test's result.
test('the summary, the DMs\' post and a test show the HP', async (t) => {
	const { reply, rp: [summary], dm: [approval] } = await closeDuel(t, { dev: false });
	const { reply: tested } = await closeDuel(t, { dev: true, isPrivate: true });
	for (const { embeds: [embed] } of [reply, summary, approval, tested])
	{
		const [win, loss] = embed.data.fields;
		assert.ok(win.value.includes('HP: <`47`/`55`>') && loss.value.includes('HP: <`0`/`47`>'));
	}
});

/// While players wait, the command's reply says what the bot is doing.
test('the reply shows progress', async (t) => {
	const { progress } = await closeDuel(t, { dev: false });
	assert.deepEqual(progress, [STAGE.GATHER, STAGE.ANSWER, STAGE.CLOSE]);
});

/// A character who was never set up is refused by name, next to the one that was found.
test('a refusal says who was found and who wasn\'t', async (t) => {
	await assert.rejects(closeDuel(t, { dev: false, unknown: 'Corin Vale' }), ({ message }) =>
	{
		const [found, missing] = message.split('No level on record');
		assert.ok(found.includes('`Alder` (5)') && !found.includes('Corin Vale'));
		assert.ok(missing.includes('`Corin Vale`') && missing.includes('!setup'));
		return true;
	});
});

/// Too little roleplay says how much is missing. DEV has no minimum, so there it can't be refused.
test('too little roleplay says how much is missing', { skip: LOADED_IN_DEV }, async (t) => {
	await assert.rejects(closeDuel(t, { dev: false, rp: { posts: 2, length: 500 } }),
						 { message: /needs 250 more characters and 1 more post\./ });
});

// ── Both still standing ─────────────────────────────────────────────────

/// Whoever is picked from the menu becomes the winner, and the other one the loser.
test('the picked character wins', async (t) => {
	const first = await closeDuel(t, { dev: false, corinHp: 30, pick: '0' });
	assert.deepEqual([first.closed.winner.char, first.closed.loser.char], ['Alder', 'Corin Vale']);
	const second = await closeDuel(t, { dev: false, corinHp: 30, pick: '1' });
	assert.deepEqual([second.closed.winner.char, second.closed.loser.char], ['Corin Vale', 'Alder']);
});

/// Cancel answers with the same embed as 👎 and posts nothing.
test('canceling the winner question closes nothing', async (t) => {
	const { reply, rp, mech, dm, isClosed } = await closeDuel(t, { dev: false, corinHp: 30, pick: 'cancel' });
	assert.equal(reply.embeds[0].data.title, 'Duel Canceled');
	assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [0, 0, 0, false]);
});

/// Abort ends the duel: a scene break in both channels, so it isn't found again, and nothing else. No transcript, no summary,
/// no post for the DMs, and nothing for shadow mode to compare.
test('aborting only posts the scene breaks', async (t) => {
	const { reply, rp, mech, dm, isClosed } = await closeDuel(t, { dev: false, corinHp: 30, pick: 'abort' });
	assert.equal(reply.embeds[0].data.title, 'Duel Aborted');
	assert.deepEqual([rp.length, mech.length, dm.length, isClosed], [1, 1, 0, false]);
	assert.ok(hasBreak(rp) && hasBreak(mech));
});

/// A private /duel in DEV posts nothing in the channels, also when it is aborted, so the same duel can be tried again.
test('aborting a test run leaves the channels alone', async (t) => {
	const { rp, mech, dm } = await closeDuel(t, { dev: true, isPrivate: true, corinHp: 30, pick: 'abort' });
	assert.deepEqual([rp.length, mech.length, dm.length], [0, 0, 0]);
});

// ── Looks ───────────────────────────────────────────────────────────────

/// Every embed a duel posts has the duel picture: both questions, the transcript, the summary, the DMs' post and the replies
/// after a 👎, an abort or a refusal.
test('every duel embed has the duel picture', async (t) => {
	const closed = await closeDuel(t, { dev: false, corinHp: 30 });
	const declined = await closeDuel(t, { dev: false, answer: '👎' });
	const aborted = await closeDuel(t, { dev: false, corinHp: 30, pick: 'abort' });
	const refused = await closeDuel(t, { dev: false, setting: 'on', newLevel: 0 });
	const posts = [closed, declined, aborted, refused].flatMap(({ reply, rp, mech, dm, followUps }) => [reply, ...rp, ...mech, ...dm, ...followUps]);
	// Some are plain data and some are builders, which turn into plain data as JSON
	const embeds = JSON.parse(JSON.stringify(posts.flatMap(post => post.embeds ?? [])));
	assert.ok(embeds.length >= 10);
	for (const embed of embeds)
		assert.equal(embed.thumbnail?.url, THUMB.DUEL, embed.title);
});
