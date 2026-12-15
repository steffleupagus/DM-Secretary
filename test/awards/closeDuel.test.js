/// Tests for closing a whole duel with the live code: what is posted where, for a normal run, a test run and a cancel. Then
/// approving it, from the Data link or from the award file.
/// The sample duel is level 5 Alder beating level 6 Corin Vale. Discord, the level database and the answers are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChanUtils = require('../../utilities/channelUtils.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const ExpUtils = require('../../utilities/expUtils.js');
const command = require('../../handlers/commands/cmd_EndDuel.js');
const LevelUtils = require('../../utilities/levelUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const { STAGE, THUMB } = require('../../utilities/awards/constants.js');
const { checkAward } = require('../../utilities/awards/record.js');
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
///   rp          how much each player wrote
///   unknown     a character that has no level on record
///   setting     config.FEATURES.AWARDS.DUEL: "on" puts an award file on the DMs' post
///   newLevel    the level the new code finds for Alder, if it should differ from the live bot's. 0 means none on record
///   noFiles     whether the DMs' channel refuses posts with a file
///   pins        the pinned messages. Avrae pins the initiative while a duel is going on
/// → { reply, rp, mech, dm, debug, followUps, progress, closed, isClosed }: the command's reply, the posts in each channel,
///   what was sent through the command, what the reply said meanwhile, the finished duel, and whether it went through to the DMs
///
async function closeDuel(t, { dev, isPrivate = false, message = null, answer = '👍', corinHp = 0, pick = '0', closeAs = 'official',
	rp = { posts: 10, length: 5000 }, unknown = null, setting = 'off', newLevel = 5, noFiles = false, pins = [] })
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
			posts[id].push(post);
			return { id: `${id}-${posts[id].length}`, url: 'https://example.com/post', edit: async () => {} };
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

	t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP, MECHANICS: MECH }));
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) =>
	{
		// The mechanics channel already has posts by the time the new code looks up the levels
		if (name === 'Alder' && newLevel !== 5 && posts[MECH].length > 0)
			return newLevel ? { user: ALDER, level: newLevel } : null;
		return people[name] ?? null;
	});
	t.mock.method(MsgUtils, 'getRoleplayData', async () => ({ [ALDER]: rp, [CORIN]: rp, start: 'https://example.com/rp', startId: '9' }));
	// From the menu it searches around the message, and otherwise back to the last scene break
	t.mock.method(MsgUtils, 'findLastBreak', async () => ({ messages }));
	t.mock.method(MsgUtils, 'findNextBreak', async () => ({ messages }));
	t.mock.method(MsgUtils, 'findFenceposts', async () => ({ messages }));
	t.mock.method(Prompt, 'promptUserButton', async () => ({ react: answer, user: { id: ALDER } }));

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
				if (!closeAs)
					throw new Error('time');
				return { customId: closeAs, deferUpdate: async () => {} };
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

	assert.deepEqual([award.type, award.status, award.loggedAt], ['duel', 'pending', closed.logDate]);
	assert.deepEqual(award.participants.map(p => [p.char, p.user, p.win, p.reward.xp.calc, p.hp, p.maxHp]),
		[['Alder', ALDER, true, 450, 47, 55], ['Corin Vale', CORIN, false, 150, 0, 47]]);
	assert.deepEqual(award.participants[0].rp, { posts: 10, length: 5000 });
	assert.deepEqual(award.sources, [{ channel: MECH, start: log.messages[0].id,
		roleplay: { channel: RP, start: '9' }, transcript: `${MECH}-1` }]);

	assert.ok(post.embeds[0].data.fields.some(field => field.name === 'Data'));
	assert.deepEqual([debug.length, isClosed], [0, true]);
});

/// "off" and "shadow" leave the post as it was.
test('without the setting, the DMs\' post has no file', async (t) => {
	for (const setting of ['off', 'shadow'])
		assert.ok(!('files' in (await closeDuel(t, { dev: false, setting })).dm[0]));
});

/// The duel must reach the DMs whatever goes wrong with the file. Tries a different result, a refusal, and a channel that
/// takes no files: each time there is one post without a file, and one in the debug channel that says why.
test('if the file can\'t be made or sent, the DMs get the post without it', async (t) => {
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	const problems = [
		[{ newLevel: 4 }, /Level: `5` live, `4` new/],
		[{ newLevel: 0 }, /DUEL_PARTICIPANTS/],
		[{ noFiles: true }, /Missing Permissions/],
	];
	for (const [problem, reason] of problems)
	{
		const { dm, debug, isClosed } = await closeDuel(t, { dev: false, setting: 'on', ...problem });
		assert.deepEqual([dm.length, 'files' in dm[0], debug.length, isClosed], [1, false, 1, true]);
		assert.ok(reason.test(JSON.stringify(debug[0].embeds)), JSON.stringify(debug[0].embeds));
	}
});

// ── Approving ───────────────────────────────────────────────────────────

///
/// Close the sample duel, then click a button on the DMs' post, the way Discord would send it to /duel.
/// The daily cap is in the database, which is left out: each character gets everything they earned.
///   setting   "on" gives the post an award file, so the click goes to the new code
///   button    the button's id
///   status    if given, the award file says this instead of pending
///   clicks    how many clicks arrive at once
///   fails     an error that the old approval code throws
/// → { log, replies, file, debug, edits }: the exp log posts (and the question for a reason: here every channel is the same one), what each clicking DM was told, the award file afterwards,
///   the debug channel's posts, and the edits to the DMs' post
///
async function approve(t, { setting = 'on', button = 'duel.approve', status = null, clicks = 1, fails = null } = {})
{
	t.mock.method(ExpUtils, 'updateDailyExp', async (side) => side);
	t.mock.method(Prompt, 'promptUserInput', async () => 'Too little RP');
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	if (fails)
		t.mock.method(DuelUtils, 'approveDuel', async () => { throw fails; });
	const { dm: [approval], debug } = await closeDuel(t, { dev: LOADED_IN_DEV, setting });

	// The DMs' post. Its file is kept as text, the way Discord keeps it, and each edit can replace it
	let file = approval.files?.[0].attachment.toString() ?? null;
	if (file && status)
		file = JSON.stringify({ ...JSON.parse(file), status });
	const log = [], edits = [];
	const channel = {
		send: async (post) => { log.push(post); return { id: '700000000000000001', channelId: '7', url: 'https://example.com/log', delete: async () => {} }; },
		messages: { fetch: async () => ({ react: async () => {} }) },
	};
	const message = {
		id: '600000000000000001', channelId: DM_PING, url: 'https://example.com/approval', channel,
		guild: { channels: { resolve: () => channel } },
		embeds: [{ fields: approval.embeds[0].data.fields, toJSON: () => approval.embeds[0].data }],
		get attachments() { return file ? [{ name: 'award.json', url: 'file' }] : []; },
		fetch: async () => message,
		edit: async (change) => { edits.push(change); if (change.files) file = change.files[0].attachment.toString(); },
	};
	t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => JSON.parse(file) }));

	// Each DM's click, answered privately
	const replies = [];
	const click = () => command.button({
		message, customId: button, user: { id: ALDER }, client: { channels: { fetch: async (id) => channels(id) } },
		deferReply: async () => {}, deleteReply: async () => {},
		editReply: async (reply) => { replies.push(reply.embeds[0].description); },
	});
	// The debug channel, for faults
	const channels = (id) => id === config.debug.duel ? { send: async (post) => { debug.push(post); } } : null;
	await Promise.all(Array.from({ length: clicks }, click));
	return { log, replies, file: file && JSON.parse(file), debug, edits };
}

/// Approving from the file must give the same exp log post as approving from the Data link. Tries every button.
test('every button gives the same exp log post from the file as from the link', async (t) => {
	for (const button of ['duel.approve', 'duel.decline', 'duel.winOnly', 'duel.lossOnly', 'duel.draw', 'duel.reverse'])
	{
		const fromLink = await approve(t, { setting: 'off', button });
		const fromFile = await approve(t, { button });
		assert.equal(fromLink.file, null);
		assert.deepEqual(JSON.parse(JSON.stringify(fromFile.log)), JSON.parse(JSON.stringify(fromLink.log)), button);
		// One exp log post, after the question for a reason if the button asks for one
		assert.equal(fromFile.log.filter(post => post.embeds).length, 1);
	}
});

/// The file then says what was decided: who, which button, the reason, the exp given, and where the exp log post is.
test('the decision is saved in the file', async (t) => {
	const approved = await approve(t);
	assert.equal(approved.file.status, 'approved');
	assert.deepEqual(approved.file.participants.map(p => p.reward.xp.applied), [450, 150]);
	assert.deepEqual({ ...approved.file.decision, at: 0 },
		{ button: 'duel.approve', by: ALDER, at: 0, reason: null, log: { channel: '7', id: '700000000000000001' } });

	const rejected = await approve(t, { button: 'duel.decline' });
	assert.equal(rejected.file.status, 'rejected');
	assert.equal(rejected.file.decision.reason, 'Too little RP');
	assert.deepEqual(rejected.file.participants.map(p => p.reward.xp.applied), [0, 0]);

	// 🔀 gives the loser's side to Alder, who is found by name
	const reversed = await approve(t, { button: 'duel.reverse' });
	assert.deepEqual(reversed.file.participants.map(p => p.reward.xp.applied), [150, 450]);
});

/// A duel can only be decided once: a click on a decided one, or two clicks at once, give one exp log post.
test('a duel is decided only once', async (t) => {
	for (const status of ['approved', 'rejected'])
	{
		const { log, replies } = await approve(t, { status });
		assert.deepEqual([log.length, replies], [0, ['This duel has already been decided.']]);
	}
	const { log, replies } = await approve(t, { clicks: 2 });
	assert.equal(log.length, 1);
	assert.ok(replies[0].startsWith('Another click'));
});

/// If approving was cut off, it might have counted the exp already, so it is refused and a Builder has to look.
test('a cut-off approval is refused', async (t) => {
	const { log, replies } = await approve(t, { status: 'approving' });
	assert.equal(log.length, 0);
	assert.ok(replies[0].startsWith('Approving this duel was cut off'));
});

/// When something breaks after the duel was marked, the debug channel gets the details, the DM is told it can't be tried
/// again, and so it is the next time too.
test('a fault leaves the duel marked, and says so', async (t) => {
	const { log, replies, file, debug } = await approve(t, { fails: new Error('Missing Access') });
	assert.equal(log.length, 0);
	assert.equal(file.status, 'approving');
	assert.ok(replies[0].includes('debug channel') && replies[0].includes('cut off'));
	assert.ok(JSON.stringify(debug.at(-1).embeds).includes('Missing Access'));
});

/// The reward post pings both players on live. DEV breaks the pings on purpose, as on the DMs' post.
test('the reward post only pings players on live', async (t) => {
	const { log: [post] } = await approve(t, { setting: 'off' });
	const ping = LOADED_IN_DEV ? '~' : '@';
	assert.ok(post.content.startsWith(`<${ping}${ALDER}> <${ping}${CORIN}>`), post.content);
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
/// after a 👎 or an abort.
test('every duel embed has the duel picture', async (t) => {
	const closed = await closeDuel(t, { dev: false, corinHp: 30 });
	const declined = await closeDuel(t, { dev: false, answer: '👎' });
	const aborted = await closeDuel(t, { dev: false, corinHp: 30, pick: 'abort' });
	const posts = [closed, declined, aborted].flatMap(({ reply, rp, mech, dm, followUps }) => [reply, ...rp, ...mech, ...dm, ...followUps]);
	// Some are plain data and some are builders, which turn into plain data as JSON
	const embeds = JSON.parse(JSON.stringify(posts.flatMap(post => post.embeds ?? [])));
	assert.ok(embeds.length >= 10);
	for (const embed of embeds)
		assert.equal(embed.thumbnail?.url, THUMB.DUEL, embed.title);
});
