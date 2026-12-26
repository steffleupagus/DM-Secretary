/// Tests for Approve, Reject, Undo, Edit and Note on a scene's approval post, and Assign NPC XP on its exp log post. The approval post is
/// made by closing a scene, with an award file, or with Data links as before. So the same scene can be decided from either, and the
/// results compared.
/// Discord, the databases, the roleplay, the DM's answers and the payments are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002', DM = '100000000000000009';
const CHANNEL = '200000000000000001', GUILD = '400000000000000001', POST = '300000000000000001';
const TRAVEL = 'travel.dmtoggle:1';
const NPC = 0, SKIP = -1;
/// The characters that Edit and Assign NPC XP can give an entry to, by player
const CHARACTERS = { [CORIN]: [{ name: 'Corin Vale', level: 6 }, { name: 'Brann', level: 3 }], [ALDER]: [{ name: 'Alder', level: 5 }] };

/// Everyone in the scene, and who they are found to be: a character with a level under two names, an NPC waiting for the player's choice,
/// an NPC that gets RPP because its player has no characters, and someone who is skipped
const SCENE = {
	'Corin': { user: CORIN, match: { name: 'Corin Vale', level: 6, rating: 1 } },
	'Corin Vale': { user: CORIN, date: '02.01.2026', match: { name: 'Corin Vale', level: 6, rating: 1 } },
	'Guard': { user: ALDER, match: { name: 'Guard', level: NPC, rating: 1 } },
	'Innkeeper': { user: ALDER, match: null },
	'Zyx': { user: ALDER, match: { name: 'Zyx', level: SKIP, rating: 1 } },
};

// The scene code sets up the RPP service and reads every character when it loads, so both are replaced first. No test can reach
// anyone's real balance: the key is made up, and payments are only collected here
process.env.UBTOKEN = 'test';
const paid = [];
/// How many payments fail first, as if the RPP service was down
let failedPayments = 0;
require('unb-api').Client.prototype.editUserBalance = async (server, user, { cash }) =>
{
	if (failedPayments-- > 0)
		throw new Error('Service down');
	paid.push([user, cash]);
};
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => [];

const { Embed } = require('discord.js');
// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChannelMeta = require('../../database/chanMetaSchema.js');
const CharUtils = require('../../utilities/charUtils.js');
const ExpUtils = require('../../utilities/expUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const Ask = require('../../utilities/awards/approvalPrompts.js');
/// The DM's answer to Reject's menu. Replaced before the scene code takes the function
let rejection = null;
/// What the DM sends in Note's pop-up, and what it started with. Replaced for the same reason
let note = null;
Ask.askText = async (interaction, { value }) =>
{
	note.shown.push(value);
	await note.meanwhile?.();
	return { text: note.text, interaction: { deferReply: async () => {}, deleteReply: async () => {},
		editReply: async (view) => { note.told = view.embeds[0].description; } } };
};
Ask.askRejectionReason = async (_, type, note) => { rejection.shown.push([type, note]); await rejection.meanwhile?.(); return rejection.answer; };
const { createLedger } = require('../../utilities/awards/capTracker.js');
const { LEDGER } = require('../../utilities/awards/constants.js');
const CapRecordDB = require('../../utilities/awards/capRecordDB.js');
const StatusRecordDB = require('../../utilities/awards/statusRecordDB.js');
const SceneUtils = require('../../utilities/funcsScene.js');
const time = require('../../utilities/awards/time.js');
const command = require('../../handlers/commands/cmd_EndScene.js');
const { memoryStatus, memoryStore } = require('./memoryStore.js');

const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;
const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// The roleplay of SCENE, in the shape that getRoleplayData gives it
/// @apart: Whether the Innkeeper wrote on another day than the others. Then two NPCs together earn more than one does
function makeRoleplay(apart)
{
	const roleplay = { 0: { char: {} }, tupperMap: {}, start: 'https://example.com/start' };
	for (const [name, { user, date = '01.01.2026' }] of Object.entries(SCENE))
	{
		roleplay[0].char[name] = { uId: user, t: true };
		roleplay[user] ??= { char: {} };
		const day = apart && name === 'Innkeeper' ? '03.01.2026' : date;
		roleplay[user].char[name] = { length: 10000, posts: 10, t: true, chan: [CHANNEL], dates: { [day]: {} } };
	}
	return roleplay;
}

///
/// Close SCENE, and set up its approval post for clicking.
///   withFile   whether the post has an award file. Without one, it has Data links, and the buttons use those
///   paysRpp    whether the scene pays RPP: the Innkeeper's player has no characters. Otherwise the Innkeeper waits for a choice, as Guard does
///   apart      whether the Innkeeper wrote on another day, as for makeRoleplay
///   store      the cap record, if something is to be in it already
///   breaks     what fails, and how often: { log: 1 } makes sending the exp log post fail once, { edit: 1 } the approval post's edit, and
///              { logEdit: 1 } the exp log post's
///   answers    the answers to the menus of Edit and Assign NPC XP, in order: a list with the menu's choice, or a button's name. A function is
///              run first, and gives the answer
/// → { post, award, logs, debug, capped, store, status, click }: the approval post as it is now, a function that reads its file, the exp log
///   posts that are there, the debug channel's posts, the exp counted against the old daily cap, the cap record, the rewardStatus records, and a function
///   that clicks a button and gives back what the DM was told, or null if the reply was deleted. It takes another player or post too
///
async function makeScene(t, { withFile = true, paysRpp = true, apart = false, store = memoryStore(), breaks = {}, answers = [] } = {})
{
	const logs = new Map(), debug = [], capped = [], status = memoryStatus();
	const fail = (what) => { if (breaks[what]-- > 0) throw new Error(`Broken: ${what}`); };
	let sent = null, file = null, logId = 600;

	const logChannel = { send: async (view) =>
	{
		fail('log');
		const id = String(++logId);
		const log = { ...view, id, channelId: XP_LOG, url: `https://example.com/log/${id}`, author: { id: 'bot' }, delete: async () => { logs.delete(id); },
					  edit: async ({ embeds }) => { log.embeds = embeds; } };
		logs.set(id, log);
		return log;
	},
	messages: { fetch: async (id) => { if (!logs.has(id)) throw Object.assign(new Error('Gone'), { code: 10008 }); return logs.get(id); } } };
	const dmChannel = { send: async (view) => { sent = view; return { edit: async () => {} }; }, messages: { fetch: async () => post } };
	const known = { [DM_PING]: dmChannel, [XP_LOG]: logChannel };
	const guild = { id: GUILD, channels: { resolve: (id) => known[id] ?? null } };
	const channel = { id: CHANNEL, name: 'A quiet inn', guild, parent: { id: '1' }, isThread: () => true, send: async () => {}, toString: () => `<#${CHANNEL}>` };
	// The Travel button comes from another command
	const travel = { attach: { dmPing: async () => Prompt.createButtonRow([{ style: 2, label: 'Travel', custom_id: TRAVEL }]) } };
	const client = { user: { id: 'bot' }, commands: new Map([[`travel${config.DEV ? 'dev' : ''}`, travel]]),
					 channels: { fetch: async (id) => known[id] ?? { send: async (view) => { debug.push(view); } } } };

	paid.length = 0;
	failedPayments = 0;
	config.FEATURES.AWARDS.SCENE = withFile ? 'on' : 'off';
	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	t.mock.method(ChannelMeta, 'findOne', async () => null);
	t.mock.method(MsgUtils, 'getRoleplayData', async () => makeRoleplay(apart));
	t.mock.method(CharUtils, 'findClosestMatch', async (name, user, forced) =>
		// The choice of characters is only needed by the buttons, which always ask. Closing the scene must have nothing to ask about
		({ match: SCENE[name]?.match ?? (paysRpp ? null : { name, level: NPC, rating: 1 }), matches: forced ? structuredClone(CHARACTERS[user]) : [] }));
	t.mock.method(Prompt, 'collectAllInteractions', async () =>
	{
		const answer = answers.shift();
		return typeof answer === 'function' ? await answer() : answer;
	});
	t.mock.method(ExpUtils, 'updateDailyExp', async (data) => { capped.push([data.char, data.xp.xp]); return { ...data, xp: { ...data.xp, total: data.xp.xp } }; });
	t.mock.method(StatusRecordDB, 'awardStatusDB', () => status);
	t.mock.method(CapRecordDB, 'awardCapDB', () => store);
	t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => JSON.parse(file) }));
	await command.autoClose({ channel, guild, client, url: 'https://example.com/last' });
	assert.deepEqual(debug, [], 'The scene should close with a file');

	// The approval post, as Discord would keep it
	const post = { id: POST, channelId: DM_PING, url: 'https://example.com/dm', createdTimestamp: Date.UTC(2026, 0, 3), attachments: [], fetch: async () => post };
	const show = ({ embeds, components, content, files }) =>
	{
		if (embeds)
			post.embeds = embeds.map(embed => new Embed(embed.toJSON?.() ?? embed));
		if (components)
			post.components = components.map(row => row.toJSON ? row : Prompt.createButtonRow(row.components));
		post.content = content ?? post.content;
		if (files)
		{
			file = files[0].attachment.toString();
			post.attachments = [{ name: files[0].name, url: 'https://example.com/file' }];
		}
	};
	show(sent);
	assert.equal(post.embeds[0].fields.some(field => field.value.includes('[Data]')), !withFile);
	post.edit = async (view) => { fail('edit'); show(view); };

	const click = async (customId, { user = DM, message = post } = {}) =>
	{
		let reply = null;
		const wasLocked = Mutex.test(message.id);
		await command.button({
			id: '500', customId, message, client, guild, channel: dmChannel, user: { id: user, toString: () => `<@${user}>` },
			member: { displayName: 'Tester', roles: { cache: new Map() } },
			isContextMenuCommand: () => false, deferReply: async () => {}, deferUpdate: async () => {}, followUp: async () => {}, update: async (view) => show(view),
			// The old code changes the post with this. The new code only tells the DM something
			editReply: async (view) =>
			{
				if (!withFile)
					show(view);
				else if (view.embeds?.length)
					reply = (view.embeds[0].data ?? view.embeds[0]).description;
				return { edit: async () => {} };
			},
			deleteReply: async () => { reply = null; },
		});
		assert.equal(Mutex.test(message.id), wasLocked, 'A click should leave the lock as it found it');
		return reply;
	};
	/// A player clicks Assign NPC XP on the exp log post. → what they were told
	const assign = async (user = ALDER) =>
	{
		const [log] = logs.values();
		const message = { ...log, createdTimestamp: Date.UTC(2026, 0, 3), attachments: [], embeds: log.embeds.map(embed => new Embed(embed.toJSON())),
						  edit: async ({ embeds }) => { fail('logEdit'); log.embeds = embeds; } };
		return await click('scene.npc', { user, message });
	};
	return { post, award: () => JSON.parse(file), logs, debug, capped, store, status, click, assign };
}

/// An exp log post without what is different each time
const readLog = ({ content, embeds, components }) => ({ content, embed: embeds[0].toJSON(), buttons: components.flatMap(row => row.toJSON().components) });

/// The buttons on a post: [customId, whether it is greyed out]
const buttonsOf = (post) => post.components.flatMap(row => row.toJSON().components).map(button => [button.custom_id, button.disabled === true]);

/// The name and text of the post's last field
const lastField = (post) => { const { name, value } = post.embeds[0].fields.at(-1); return { name, value }; };

/// Everything that uses some of a cap in the cap record: [character, day, how much of the limit it used]. RPP uses none, so it is left out
const usage = (store) => [...store.records.values()].flatMap(({ char, days }) =>
	Object.entries(days).flatMap(([day, { awards }]) => awards.filter(c => c.rppPaid === undefined).map(({ appliedMult }) => [char, day, appliedMult])));

/// The payments that the cap record has a note of: [character, RPP]
const notedRpp = (store) => [...store.records.values()].flatMap(({ char, days }) =>
	Object.values(days).flatMap(({ awards }) => awards.filter(c => c.rppPaid !== undefined).map(({ rppPaid }) => [char, rppPaid])));

/// What the payments should be on this bot: DEV only notes them, and pays nobody
const onLive = (payments) => (config.DEV ? [] : payments);

/// What the Innkeeper's player gets for them in SCENE, when it pays RPP: 1000 for a full multiplier
const INNKEEPER_RPP = 1000;

/// The exp each character got, from the file: [character, exp]
const given = (award) => award.participants.map(({ char, reward }) => [char, reward.xp.applied]);

/// A cap record in which something else used `mult` of a character's limit today: Corin Vale's, unless another is given
async function usedToday(mult, type = 'scene', { user, char } = { user: CORIN, char: 'Corin Vale' })
{
	const store = memoryStore();
	await createLedger({ store }).countAwardAgainstCap({ awardId: 'other', type, closedAt: Date.now(), entries: [{ user, char, earned: mult }] });
	return store;
}

/// The buttons of a waiting post. DEV has two more
const WAITING = [['scene.approve', false], ['scene.decline', false], ['scene.edit', false], ['scene.note', false], [TRAVEL, false], ...(config.DEV ? [['scene.backdate', false], ['scene.break', false]] : [])];
/// And of a decided one: only Travel, Note and Undo can be clicked
const DECIDED = [['scene.approve', true], ['scene.decline', true], ['scene.edit', true], ['scene.note', false], [TRAVEL, false], ['scene.undo', false]];

/// Set what the DM answers to Reject's menu. `meanwhile` runs while they are answering
const answerWith = (answer, meanwhile = null) => { rejection = { answer, meanwhile, shown: [] }; };

/// Set what the DM sends in Note's pop-up. `meanwhile` runs while they are writing
const writeNote = (text, meanwhile = null) => { note = { text, meanwhile, shown: [], told: null }; };

/// The names of a post's fields, and the text of its note without the writer and the date, or null without one
const namesOf = (view) => view.embeds[0].toJSON().fields.map(field => field.name);
const noteIn = (view) => view.embeds[0].toJSON().fields.find(field => field.name === '📝 Note')?.value.split('\n')[1] ?? null;

// ── Approve ─────────────────────────────────────────────────────────────

// The measure is the old way: the same exp log post, exp and payments. Only the cap is counted in another place, and the post says when it resets
test('approving gives the same from the file as from the Data links', async (t) =>
{
	const results = [];
	for (const withFile of [false, true])
	{
		const scene = await makeScene(t, { withFile });
		await scene.click('scene.approve');
		assert.equal(scene.logs.size, 1);
		const log = readLog([...scene.logs.values()][0]);
		// With a file, nothing goes to the old cap, and without one, nothing to the record
		assert.deepEqual([scene.capped.length, usage(scene.store).length], withFile ? [0, 1] : [1, 0]);
		if (withFile)
			assert.equal(log.embed.fields.pop().name, 'Daily Cap');
		const exp = withFile ? given(scene.award()).filter(([, xp]) => xp > 0) : scene.capped;
		results.push({ log, exp, paid: [...paid], field: lastField(scene.post) });
		t.mock.restoreAll();
	}
	assert.deepEqual(results[1], results[0]);
	// So that two empty results can't pass: Corin Vale's exp, and everyone but the skipped one on the post
	assert.equal(results[1].exp.length, 1);
	assert.deepEqual(results[1].log.embed.fields.map(field => field.name), ['Corin Vale (6)', 'Guard (NPC)', 'Innkeeper (NPC)', 'Scene']);
	assert.deepEqual(results[1].log.buttons.map(button => button.custom_id), ['scene.npc']);
	// Only the live bot pays
	assert.deepEqual(results[1].paid.length, config.DEV ? 0 : 1);
});

test('an approved scene is saved in the file, and Travel stays clickable', async (t) =>
{
	const { post, award, status, click } = await makeScene(t);
	assert.deepEqual(buttonsOf(post), WAITING);
	assert.equal(await click('scene.approve'), null);
	assert.equal(award().status, 'approved');
	const { button, by, log } = award().decision;
	assert.deepEqual([button, by, log], ['scene.approve', DM, { channel: XP_LOG, id: '601' }]);
	assert.deepEqual(lastField(post), { name: '✅ Scene Approved', value: `<@${DM}> [Link](https://example.com/log/601)` });
	assert.deepEqual(buttonsOf(post), DECIDED);
	assert.equal(post.content, '');
	assert.equal(status.records.size, 0);
});

test('a scene that is decided can\'t be decided again', async (t) =>
{
	const { logs, store, click } = await makeScene(t);
	answerWith({ reason: null, silent: false });
	await click('scene.approve');
	assert.match(await click('scene.approve'), /already been decided/);
	assert.match(await click('scene.decline'), /already been decided/);
	// The DM wasn't asked for a reason
	assert.deepEqual([logs.size, usage(store).length, rejection.shown], [1, 1, []]);
});

// Everything was given by then, so the next click only finishes the approval post
test('an approval cut off after the exp log post is finished without paying again', async (t) =>
{
	const { post, award, logs, debug, store, status, click } = await makeScene(t, { breaks: { edit: 1 } });
	assert.match(await click('scene.approve'), /Something went wrong/);
	assert.deepEqual([award().status, debug.length], ['pending', 1]);
	const before = paid.length;

	assert.match(await click('scene.approve'), /finished now/);
	assert.deepEqual([award().status, logs.size, usage(store).length, paid.length, status.records.size], ['approved', 1, 1, before, 0]);
	assert.deepEqual(buttonsOf(post), DECIDED);
	// The file still gets the exp that was given
	assert.ok(given(award())[0][1] > 0);
});

// Every step can be done again, so any DM's click finishes it. It stays the first DM's decision
test('an approval carries on after a cut-off, and counts the cap and pays the RPP once', async (t) =>
{
	const { award, logs, store, status, click } = await makeScene(t, { breaks: { log: 1 } });
	assert.match(await click('scene.approve'), /Click Approve again/);
	assert.deepEqual([logs.size, notedRpp(store)], [0, [['Innkeeper', INNKEEPER_RPP]]]);
	assert.equal(await click('scene.approve', { user: ALDER }), null);
	assert.deepEqual([award().status, award().decision.by], ['approved', DM]);
	assert.deepEqual([logs.size, usage(store).length, status.records.size], [1, 1, 0]);
	assert.deepEqual([paid, notedRpp(store)], [onLive([[ALDER, INNKEEPER_RPP]]), [['Innkeeper', INNKEEPER_RPP]]]);
});

// ── RPP ─────────────────────────────────────────────────────────────────

test('rejecting a scene whose approval was cut off takes back what it gave', async (t) =>
{
	const { award, store, status, click } = await makeScene(t, { breaks: { log: 1 } });
	await click('scene.approve');
	answerWith({ reason: null, silent: true });
	assert.equal(await click('scene.decline'), null);
	assert.deepEqual([award().status, status.records.size, usage(store), notedRpp(store)], ['rejected', 0, [], []]);
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]));
});

// The file says what was paid, only for the one who got RPP, and Undo removes it
test('Undo takes the RPP back, and approving again pays it again', async (t) =>
{
	const { award, store, click } = await makeScene(t);
	const paidInFile = () => award().participants.map(({ char, reward }) => [char, reward.rpp.paid]).filter(([, amount]) => amount !== undefined);
	await click('scene.approve');
	assert.deepEqual([paidInFile(), notedRpp(store)], [[['Innkeeper', INNKEEPER_RPP]], [['Innkeeper', INNKEEPER_RPP]]]);
	await click('scene.undo');
	assert.deepEqual([paidInFile(), notedRpp(store)], [[], []]);
	await click('scene.approve');
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP], [ALDER, INNKEEPER_RPP]]));
});

test('an Undo that is clicked again after a fault takes the RPP back once', async (t) =>
{
	const breaks = {};
	const { award, click } = await makeScene(t, { breaks });
	await click('scene.approve');
	breaks.edit = 1;
	assert.match(await click('scene.undo'), /Click Undo again/);
	await click('scene.undo');
	assert.equal(award().status, 'pending');
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]));
});

// The file says what was paid, so it doesn't matter that the notes in the cap record are cleared by then
test('any DM can undo a scene after the cap record is cleared, and the RPP is taken back once', async (t) =>
{
	const breaks = {};
	const { award, logs, store, status, click } = await makeScene(t, { breaks });
	await click('scene.approve');
	const later = Date.now() + LEDGER.DAYS_KEPT * time.DAY_MS;
	t.mock.method(Date, 'now', () => later);
	store.records.clear();
	// Cut off just before the file is saved
	breaks.edit = 1;
	assert.match(await click('scene.undo'), /Click Undo again/);
	assert.equal(award().status, 'approved');
	assert.equal(await click('scene.undo'), null);
	assert.deepEqual([award().status, logs.size, status.records.size], ['pending', 0, 0]);
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]));
});

// Two players got RPP, and only the first payment back goes through. The second click must not charge the first player again
test('an Undo that stops between two players carries on with the second', { skip: config.DEV }, async (t) =>
{
	const { post, award, status, click } = await makeScene(t);
	await click('scene.approve');
	// Someone else in the file who was paid too
	const file = award();
	const innkeeper = file.participants.find(p => p.char === 'Innkeeper');
	file.participants.find(p => p.char === 'Corin Vale').reward.rpp = { ...innkeeper.reward.rpp, paid: 500 };
	await post.edit({ files: [{ name: post.attachments[0].name, attachment: Buffer.from(JSON.stringify(file)) }] });

	paid.length = 0;
	const { Client } = require('unb-api');
	const pay = Client.prototype.editUserBalance;
	const mocked = t.mock.method(Client.prototype, 'editUserBalance', async (...args) => { if (paid.length === 1) throw new Error('Service down'); return await pay(...args); });
	assert.match(await click('scene.undo'), /Click Undo again/);
	assert.deepEqual([award().status, paid.length, status.records.size], ['approved', 1, 1]);
	mocked.mock.restore();
	await click('scene.undo');
	assert.deepEqual([award().status, status.records.size], ['pending', 0]);
	assert.deepEqual(paid.toSorted(), [[ALDER, -INNKEEPER_RPP], [CORIN, -500]]);
});

// The list says which approval it is for. Otherwise, the second Undo would think the RPP was taken back already
test('a list left over from an earlier Undo doesn\'t stop the next one from taking the RPP back', async (t) =>
{
	const { award, status, click } = await makeScene(t);
	let now = Date.now();
	t.mock.method(Date, 'now', () => ++now);
	await click('scene.approve');
	const remove = status.deleteStatus;
	status.deleteStatus = async (id) => { if (id.startsWith('undo-')) throw new Error('Restarted'); await remove(id); };
	await click('scene.undo');
	assert.deepEqual([award().status, status.records.size], ['pending', 1]);
	status.deleteStatus = remove;
	await click('scene.approve');
	await click('scene.undo');
	assert.deepEqual([award().status, status.records.size], ['pending', 0]);
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP], [ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]));
});

// DEV makes no payments, so none can fail there
test('a payment that fails stops the approval, and the next click pays it', { skip: config.DEV }, async (t) =>
{
	const { award, logs, debug, store, click } = await makeScene(t);
	failedPayments = 1;
	assert.match(await click('scene.approve'), /Something went wrong/);
	// Nobody is told that they got RPP, and the DMs can see why
	assert.deepEqual([award().status, logs.size, debug.length, notedRpp(store), paid], ['pending', 0, 1, [], []]);
	assert.equal(await click('scene.approve'), null);
	assert.deepEqual([award().status, logs.size, usage(store).length, paid], ['approved', 1, 1, [[ALDER, INNKEEPER_RPP]]]);
});

// The scene stays approved, with its exp log post, until the RPP is back
test('an Undo that can\'t take the RPP back changes nothing, and can be clicked again', { skip: config.DEV }, async (t) =>
{
	const { award, logs, store, click } = await makeScene(t);
	await click('scene.approve');
	failedPayments = 1;
	assert.match(await click('scene.undo'), /Click Undo again/);
	assert.deepEqual([award().status, logs.size, usage(store).length], ['approved', 1, 1]);
	await click('scene.undo');
	assert.deepEqual([award().status, paid], ['pending', [[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]]);
});

// ── One click at a time ─────────────────────────────────────────────────

// The lock stands for another click that is still being handled
test('a second click at the same time is refused', async (t) =>
{
	const { logs, click } = await makeScene(t);
	Mutex.lock(POST);
	t.after(() => Mutex.unlock(POST));
	assert.match(await click('scene.approve'), /Another click/);
	assert.match(await click('scene.undo'), /Another click/);
	assert.equal(logs.size, 0);
});

// ── The daily cap ───────────────────────────────────────────────────────

/// Corin Vale's part of the exp log post
const corinsLine = (logs) => [...logs.values()][0].embeds[0].toJSON().fields[0].value;

// Level 6 can earn 600 three times a day. Half of what this scene earned still fits
test('a scene that goes over the cap gives only what is left', async (t) =>
{
	const { mult } = (await makeScene(t)).award().participants[0];
	t.mock.restoreAll();
	const { award, logs, click } = await makeScene(t, { store: await usedToday(3 - mult / 2) });
	await click('scene.approve');
	const { calc, applied } = award().participants[0].reward.xp;
	// Rounded to 10, as all scene exp. The file keeps what was earned as well
	assert.equal(applied, 10 * Math.round(calc / 20));
	assert.ok(applied > 0 && applied < calc);
	assert.match(corinsLine(logs), new RegExp(`Gain: \`${applied}\`xp \\[Cap: \\|\\|\`1800\` / \`1800\``));
	// The others earned no exp
	assert.deepEqual(given(award()).slice(1).map(([, xp]) => xp), [0, 0, 0]);
});

test('a scene gives no exp once the cap is reached', async (t) =>
{
	const { award, logs, click } = await makeScene(t, { store: await usedToday(3) });
	await click('scene.approve');
	assert.equal(given(award())[0][1], 0);
	assert.match(corinsLine(logs), /Gain: `0`xp/);
});

test('duels use none of the cap for scenes', async (t) =>
{
	const { award, click } = await makeScene(t, { store: await usedToday(1, 'duel') });
	await click('scene.approve');
	const { calc, applied } = award().participants[0].reward.xp;
	assert.equal(applied, calc);
});

// DEV's Day Back closes the scene a day earlier, as if it was approved late
test('Day Back makes a scene count on the day before in DEV, and does nothing on the live bot', async (t) =>
{
	const { post, award, logs, store, click } = await makeScene(t);
	const day = time.getDayKey(award().loggedAt), reply = await click('scene.backdate');
	assert.deepEqual(buttonsOf(post), WAITING);
	if (!config.DEV)
		return assert.deepEqual([reply, time.getDayKey(award().loggedAt)], [null, day]);

	assert.match(reply, /^Moved back a day: this scene now counts on /);
	assert.equal(time.getCapDayAge(time.getDayKey(award().loggedAt), award().loggedAt + time.DAY_MS), 1);
	await click('scene.approve');
	assert.equal(usage(store)[0][1], time.getDayKey(award().loggedAt));
	const { name, value } = [...logs.values()][0].embeds[0].toJSON().fields.at(-1);
	assert.equal(name, 'Daily Cap');
	assert.match(value, /^Reset .*\n\*Approved after reset/);
	// It is counted now, so it can't be moved any more
	assert.match(await click('scene.backdate'), /already been decided/);
});

// ── Reject ──────────────────────────────────────────────────────────────

test('a rejection with a reason pays nothing, and saves the reason as the note', async (t) =>
{
	const { post, award, logs, capped, store, click } = await makeScene(t);
	answerWith({ reason: 'Not a scene', silent: false });
	assert.equal(await click('scene.decline'), null);
	assert.deepEqual(rejection.shown, [['scene', null]]);
	const [log] = logs.values();
	// On both posts, below the characters
	assert.deepEqual([noteIn(log), noteIn(post)], ['Not a scene', 'Not a scene']);
	assert.deepEqual(namesOf(log).slice(-2), ['📝 Note', 'Scene']);
	assert.deepEqual(namesOf(post).slice(-3), ['📝 Note', 'Scene', '❌ Scene Rejected']);
	assert.equal(log.content, '');		// Nobody is pinged
	assert.deepEqual([capped, usage(store), paid, award().status], [[], [], [], 'rejected']);
	assert.deepEqual(award().comments.map(note => [note.user, note.text]), [[DM, 'Not a scene']]);
	assert.equal(lastField(post).name, '❌ Scene Rejected');
	assert.deepEqual(buttonsOf(post), DECIDED);
});

test('a silent rejection posts nothing in the exp log', async (t) =>
{
	const { post, award, logs, click } = await makeScene(t);
	answerWith({ reason: null, silent: true });
	await click('scene.decline');
	assert.deepEqual([logs.size, award().status, award().decision.log], [0, 'rejected', null]);
	assert.equal(lastField(post).value, `<@${DM}>`);
});

test('canceling the rejection changes nothing', async (t) =>
{
	const { post, award, click } = await makeScene(t);
	answerWith(null);
	assert.match(await click('scene.decline'), /Nothing was rejected/);
	assert.equal(award().status, 'pending');
	assert.deepEqual(buttonsOf(post), WAITING);
});

// The post isn't locked while a DM is typing. Whoever is first decides, and the other gets their text back
test('a reason that comes too late is given back', async (t) =>
{
	const { award, logs, click } = await makeScene(t);
	answerWith({ reason: 'Too slow', silent: false }, () => click('scene.approve'));
	const reply = await click('scene.decline');
	assert.match(reply, /already been decided/);
	assert.match(reply, /Too slow/);
	assert.deepEqual([award().status, logs.size], ['approved', 1]);
});

// ── Undo ────────────────────────────────────────────────────────────────

test('undoing puts the post back, and it can be decided again', async (t) =>
{
	const { post, award, logs, store, click } = await makeScene(t);
	const before = { fields: post.embeds[0].fields, buttons: buttonsOf(post), award: award() };
	await click('scene.approve');
	assert.equal(usage(store).length, 1);
	assert.equal(await click('scene.undo'), null);
	// The cap is free again, and the exp that was given is out of the file
	assert.deepEqual(usage(store), []);
	assert.deepEqual({ fields: post.embeds[0].fields, buttons: buttonsOf(post), award: award() }, before);
	assert.equal(logs.size, 0);

	// The reason of a rejection stays as the note, so the next pop-up starts with it
	answerWith({ reason: 'Not a scene', silent: false });
	await click('scene.decline');
	await click('scene.undo');
	answerWith(null);
	await click('scene.decline');
	assert.deepEqual(rejection.shown, [['scene', 'Not a scene']]);
});

test('approving again after Undo gives the same', async (t) =>
{
	const { award, logs, store, click } = await makeScene(t, { store: await usedToday(2.5) });
	const results = [];
	for (let i = 0; i < 2; i++)
	{
		await click('scene.approve');
		results.push([given(award()), corinsLine(logs), usage(store)]);
		await click('scene.undo');
	}
	assert.deepEqual(results[1], results[0]);
});

test('an undo that fails can be clicked again', async (t) =>
{
	const breaks = {};
	const { award, logs, click } = await makeScene(t, { breaks });
	await click('scene.approve');
	breaks.edit = 1;
	assert.match(await click('scene.undo'), /Click Undo again/);
	assert.equal(await click('scene.undo'), null);
	assert.deepEqual([award().status, logs.size], ['pending', 0]);
});

// ── Note ────────────────────────────────────────────────────────────────

// Waiting, approved and undone: the note stays, and both posts show it as it is now
test('a note can be added, changed and removed, before and after approval', async (t) =>
{
	const { post, award, logs, click } = await makeScene(t);
	writeNote('First');
	await click('scene.note');
	assert.deepEqual(note.shown, [null]);
	assert.deepEqual(award().comments.map(({ user, text }) => [user, text]), [[DM, 'First']]);
	assert.deepEqual(namesOf(post).slice(-3), ['📝 Note', 'Scene', 'Approval']);

	await click('scene.approve');
	const [log] = logs.values();
	assert.deepEqual([noteIn(post), noteIn(log)], ['First', 'First']);
	// Assign NPC XP finds the approval post by this
	assert.equal(log.embeds[0].toJSON().footer.text, POST);

	writeNote('Second');
	await click('scene.note');
	assert.deepEqual(note.shown, ['First']);
	assert.deepEqual([noteIn(post), noteIn(log)], ['Second', 'Second']);
	assert.deepEqual([lastField(post).name, buttonsOf(post)], ['✅ Scene Approved', DECIDED]);

	await click('scene.undo');
	assert.deepEqual([noteIn(post), award().status], ['Second', 'pending']);
	writeNote('');
	await click('scene.note');
	assert.deepEqual([noteIn(post), award().comments], [null, undefined]);
});

// None keeps the note, so the rejection shows it
test('a rejection without a reason keeps the note', async (t) =>
{
	const { post, logs, click } = await makeScene(t);
	writeNote('Kept');
	await click('scene.note');
	answerWith({ reason: null, silent: false });
	await click('scene.decline');
	assert.deepEqual([noteIn(post), noteIn([...logs.values()][0])], ['Kept', 'Kept']);
});

test('a reason doesn\'t overwrite a note that was changed meanwhile', async (t) =>
{
	const { post, award, logs, click } = await makeScene(t);
	writeNote('From someone else');
	answerWith({ reason: 'My reason', silent: false }, () => click('scene.note'));
	const reply = await click('scene.decline');
	assert.match(reply, /changed the note/);
	assert.match(reply, /My reason/);
	assert.deepEqual([award().status, noteIn(post), logs.size], ['pending', 'From someone else', 0]);
});

// The note would be missing from the exp log post that may be out already
test('no note can be added while an approval is cut off', async (t) =>
{
	const { award, click } = await makeScene(t, { breaks: { edit: 1 } });
	await click('scene.approve');
	writeNote('Too late');
	await click('scene.note');
	assert.match(note.told, /This scene was cut off/);
	assert.match(note.told, /Too late/);
	assert.equal(award().comments, undefined);
});

// ── Edit ────────────────────────────────────────────────────────────────

/// Everyone in the file: [character, level, exp, RPP]
const everyone = (award) => award.participants.map(({ char, level, reward }) => [char, level, reward.xp.calc, reward.rpp.calc]);

// Level 3 instead of 6: the exp is worked out again, in the file and in what approving gives
test('Edit gives an entry to another character, in the file and on the post', async (t) =>
{
	const { post, award, logs, debug, click } = await makeScene(t, { answers: [['Corin Vale'], ['Brann']] });
	const before = everyone(award());
	writeNote('Kept');
	await click('scene.note');
	assert.match(await click('scene.edit'), /Corin Vale → Brann/);

	const [first, ...others] = everyone(award());
	assert.deepEqual(first.slice(0, 2), ['Brann', 3]);
	assert.ok(first[2] > 0 && first[2] < before[0][2]);
	assert.deepEqual(others, before.slice(1));
	// Still waiting, with the same buttons, link and note
	assert.deepEqual([award().status, buttonsOf(post), debug], ['pending', WAITING, []]);
	assert.ok(!post.embeds[0].fields.some(field => field.value.includes('[Data]')));
	assert.deepEqual(namesOf(post), ['Brann (3)', 'Guard (NPC)', 'Innkeeper (NPC)', 'Zyx (Skip)', '📝 Note', 'Scene', 'Approval']);

	await click('scene.approve');
	const [log] = logs.values();
	assert.deepEqual([namesOf(log)[0], noteIn(log)], ['Brann (3)', 'Kept']);
});

test('Edit can skip an entry', async (t) =>
{
	const { award, click } = await makeScene(t, { answers: [['Corin Vale'], 'skip'] });
	await click('scene.edit');
	// Corin Vale was the only one with exp, and Zyx was skipped already
	assert.deepEqual(everyone(award()).map(([, level, xp]) => [level, xp]), [[NPC, 0], [NPC, 0], [SKIP, 0], [SKIP, 0]]);
});

// Guard and Innkeeper have the same player. Their roleplay is added up
test('Edit merges two entries that become the same character', async (t) =>
{
	const { award, click } = await makeScene(t, { answers: [['Guard'], ['Innkeeper']] });
	await click('scene.edit');
	const merged = award().participants.filter(({ char }) => ['Guard', 'Innkeeper'].includes(char));
	assert.deepEqual(merged.map(({ char, names, rp }) => [char, [...names].sort(), rp.posts]), [['Innkeeper', ['Guard', 'Innkeeper'], 20]]);
});

/// The options of each Edit menu that was made: [name, the text under it]
function spyOnEditMenus(t)
{
	const menus = [];
	const create = Prompt.createSelectRow;
	t.mock.method(Prompt, 'createSelectRow', (id, options, ...rest) =>
	{
		if (rest.at(-1) === 'Select Record to Edit...')
			menus.push(options.map(({ label, description }) => [label, description]));
		return create(id, options, ...rest);
	});
	return menus;
}

// Corin Vale was played as Corin. The others have the same name in both places, so they get no text. A merged entry lists every name
for (const withFile of [true, false])
{
	test(`Edit's menu shows who a character was played as (${withFile ? 'with' : 'without'} a file)`, async (t) =>
	{
		const menus = spyOnEditMenus(t);
		const { click } = await makeScene(t, { withFile, answers: [['Guard'], ['Innkeeper'], ['null']] });
		await click('scene.edit');
		await click('scene.edit');
		const [first, merged] = menus.map(options => Object.fromEntries(options));
		assert.match(first['Corin Vale'], /^RP as .*Corin/);
		assert.deepEqual([first.Guard, first.Innkeeper, first['❌ Cancel']], [undefined, undefined, undefined]);
		if (withFile)
			assert.match(merged.Innkeeper, /^RP as (Guard, Innkeeper|Innkeeper, Guard)$/);
	});
}

// Discord refuses a longer text, and Edit would then fail
test('Edit\'s menu cuts off a long list of names', async (t) =>
{
	const menus = spyOnEditMenus(t);
	const names = Array.from({ length: 10 }, (_, i) => `A rather long name ${i}`).join('\u200B');
	const interaction = { id: '500', customId: 'scene.edit', editReply: async () => ({}) };
	t.mock.method(Prompt, 'collectAllInteractions', async () => ['null']);
	await SceneUtils.askCharacterReassignment(interaction, [{ name: names, char: 'Corin Vale', user: CORIN, level: 6, xp: 1, daily: [], rp: { length: 1, posts: 1, days: 1 } }]);
	const [[, text]] = menus[0];
	assert.ok(text.length === 100 && text.startsWith('RP as A rather long name 0, ') && text.endsWith('…'), text);
});

for (const answers of [[['null']], [undefined], [['Corin Vale'], 'cancel']])
{
	test(`Edit changes nothing when it is cancelled: ${JSON.stringify(answers)}`, async (t) =>
	{
		const { award, debug, click } = await makeScene(t, { answers });
		const before = award();
		assert.match(await click('scene.edit'), /Nothing was changed/);
		assert.deepEqual([award(), debug], [before, []]);
	});
}

// The menus stay open for a while, and another DM can click meanwhile
test('Edit doesn\'t change a scene that was decided or edited meanwhile', async (t) =>
{
	const answers = [];
	const { award, click } = await makeScene(t, { answers });
	// The second Edit runs while the first waits for its first answer, and takes the next two answers
	answers.push(async () => { await click('scene.edit'); return ['Corin Vale']; }, ['Corin Vale'], ['Brann'], ['Corin Vale']);
	assert.match(await click('scene.edit'), /Someone else edited/);
	assert.equal(everyone(award())[0][0], 'Brann');

	answers.push(async () => { await click('scene.approve'); return ['Brann']; }, ['Corin Vale']);
	assert.match(await click('scene.edit'), /already been decided/);
	assert.deepEqual([everyone(award())[0][0], award().status], ['Brann', 'approved']);
	assert.match(await click('scene.edit'), /already been decided/);
});

// It may have paid already, so the changed scene would no longer match what was paid
test('Edit refuses a scene whose approval was cut off', async (t) =>
{
	const { award, click } = await makeScene(t, { breaks: { log: 1 }, answers: [['Corin Vale'], ['Brann']] });
	await click('scene.approve');
	const before = award();
	assert.match(await click('scene.edit'), /cut off while it was being approved/);
	assert.deepEqual(award(), before);
});

test('a failed Edit is reported, and can be tried again', async (t) =>
{
	const { award, debug, click } = await makeScene(t, { breaks: { edit: 1 }, answers: [['Corin Vale'], ['Brann'], ['Corin Vale'], ['Brann']] });
	assert.match(await click('scene.edit'), /Something went wrong/);
	assert.deepEqual([debug.length, everyone(award())[0][0]], [1, 'Corin Vale']);
	await click('scene.edit');
	assert.equal(everyone(award())[0][0], 'Brann');
});

// ── Assign NPC XP ───────────────────────────────────────────────────────

/// Alder, who can get the exp of the Guard and the Innkeeper. Level 5 earns 500 for a full multiplier, and up to 1500 a day
const TO_ALDER = { user: ALDER, char: 'Alder' };

/// What the exp log post says a character gained: [exp, the day's total, the day's cap]. null if it says no exp
const gainOn = ({ logs }, name) =>
{
	const field = [...logs.values()][0].embeds[0].toJSON().fields.find(field => field.name === name);
	return field.value.match(/Gain: `(\d+)`xp \[Cap: \|\|`(\d+)` \/ `(\d+)`/)?.slice(1).map(Number) ?? null;
};

/// What Alder's awards used in the cap record: [day, how much of the limit]
const alderUsed = (store) => usage(store).filter(([char]) => char === 'Alder').map(([, day, mult]) => [day, mult]);

// The exp log post is from January, so this also shows that the exp counts on the day the scene was closed
test('Assign NPC XP reads the file, and counts in the cap record', async (t) =>
{
	const scene = await makeScene(t, { answers: [['Alder']] });
	const { logs, debug, capped, store, status, click, assign } = scene;
	await click('scene.approve');
	assert.match(await assign(), /Guard => Alder/);
	assert.deepEqual(namesOf([...logs.values()][0]), ['Corin Vale (6)', 'Alder (5)', 'Innkeeper (NPC)', 'Scene', 'Daily Cap']);
	assert.deepEqual([gainOn(scene, 'Alder (5)'), alderUsed(store)], [[500, 500, 1500], [[time.getDayKey(), 1]]]);
	// Nothing goes to the old cap
	assert.deepEqual([capped, debug, status.records.size], [[], [], 0]);
	// Someone without a waiting NPC
	assert.match(await assign(CORIN), /do not have any pending NPCs/);
});

test('an NPC\'s exp only gets what is left of the cap', async (t) =>
{
	const scene = await makeScene(t, { store: await usedToday(2.5, 'scene', TO_ALDER), answers: [['Alder']] });
	await scene.click('scene.approve');
	await scene.assign();
	assert.deepEqual(gainOn(scene, 'Alder (5)'), [250, 1500, 1500]);
});

// Together they earn 2 times the limit, and the first already got 1, so the second adds 1. The post shows both together
test('a second NPC given to the same character only adds its own exp', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, apart: true, answers: [['Guard'], ['Alder'], ['Alder']] });
	await scene.click('scene.approve');
	await scene.assign();
	await scene.assign();
	assert.deepEqual(gainOn(scene, 'Alder (5)'), [1000, 1000, 1500]);
	assert.deepEqual(alderUsed(scene.store), [[time.getDayKey(), 1], [time.getDayKey(), 1]]);
});

// Edit makes the Guard Alder first. The cap leaves Alder 250 for the scene, so the NPC adds nothing, and the post still says what they got
test('an NPC can be given to a character who was in the scene', async (t) =>
{
	for (const [used, gain] of [[0, [1000, 1000, 1500]], [2.5, [250, 1500, 1500]]])
	{
		const store = used ? await usedToday(used, 'scene', TO_ALDER) : memoryStore();
		const scene = await makeScene(t, { paysRpp: false, apart: true, store, answers: [['Guard'], ['Alder'], ['Alder']] });
		await scene.click('scene.edit');
		await scene.click('scene.approve');
		assert.match(await scene.assign(), /Innkeeper => Alder/);
		assert.deepEqual([gainOn(scene, 'Alder (5)'), scene.debug], [gain, []]);
		t.mock.restoreAll();
	}
});

// Both wrote on the same day, so together they earn no more than one of them
test('an NPC that adds nothing is still marked as given', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, answers: [['Guard'], ['Alder'], ['Alder']] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	assert.match(await scene.assign(), /Innkeeper => Alder/);
	assert.deepEqual([gainOn(scene, 'Alder (5)'), scene.debug, scene.status.records.size], [[500, 500, 1500], [], 0]);
});

// The day's other scene stays. Approving again then gives the same
test('Undo frees the cap that an NPC\'s exp used', async (t) =>
{
	const { award, store, click, assign } = await makeScene(t, { store: await usedToday(0.5, 'scene', TO_ALDER), answers: [['Alder'], ['Alder']] });
	const before = usage(store);
	await click('scene.approve');
	await assign();
	const after = usage(store);
	assert.equal(after.length, 3);
	await click('scene.undo');
	assert.deepEqual([usage(store), given(award())[0][1]], [before, undefined]);
	await click('scene.approve');
	await assign();
	assert.deepEqual(usage(store), after);
});

/// What the Guard's player gets when they take RPP for them: the same as the Innkeeper's, as both wrote as much
const GUARD_RPP = INNKEEPER_RPP;

/// The payments in the file: [character, RPP]
const paidInFile = (award) => award.participants.filter(p => p.reward.rpp.paid !== undefined).map(({ char, reward }) => [char, reward.rpp.paid]);

// The file and the note say it, so Undo takes it back with the RPP that approving paid. Then the player can choose again
test('RPP that a player takes for an NPC uses none of the cap, and Undo takes it back', async (t) =>
{
	const { post, award, logs, store, status, debug, click, assign } = await makeScene(t, { answers: ['npc', 'npc'] });
	await click('scene.approve');
	const before = usage(store), buttons = buttonsOf(post);
	assert.match(await assign(), /Guard/);
	assert.match([...logs.values()][0].embeds[0].toJSON().fields[1].value, /`1000`/);
	assert.deepEqual([usage(store), debug, status.records.size, buttonsOf(post)], [before, [], 0, buttons]);
	assert.deepEqual(paidInFile(award()).toSorted(), [['Guard', GUARD_RPP], ['Innkeeper', INNKEEPER_RPP]]);
	assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, GUARD_RPP]]));
	// It is given now, so there is nothing left to choose
	assert.match(await assign(), /do not have any pending NPCs/);

	await click('scene.undo');
	assert.deepEqual([paidInFile(award()), notedRpp(store)], [[], []]);
	assert.deepEqual(paid.slice(2), onLive([[ALDER, -GUARD_RPP], [ALDER, -INNKEEPER_RPP]]));
	await click('scene.approve');
	await assign();
	assert.deepEqual(paid.slice(4), onLive([[ALDER, INNKEEPER_RPP], [ALDER, GUARD_RPP]]));
});

// The payment is noted, but the file doesn't say it yet. A second click must not pay again, and Undo must still find it
test('RPP that was paid but not saved in the file is never paid twice, and Undo takes it back', async (t) =>
{
	const breaks = {};
	const { award, status, click, assign } = await makeScene(t, { breaks, paysRpp: false, answers: [['Guard'], 'npc'] });
	await click('scene.approve');
	breaks.edit = 1;
	assert.match(await assign(), /Something went wrong/);
	assert.deepEqual(paidInFile(award()), []);
	assert.match(await assign(), /cut off/);
	await click('scene.undo');
	assert.deepEqual([award().status, status.records.size], ['pending', 0]);
	assert.deepEqual(paid, onLive([[ALDER, GUARD_RPP], [ALDER, -GUARD_RPP]]));
});

// DEV makes no payments, so none can fail there
test('a player can click again when their RPP could not be paid', { skip: config.DEV }, async (t) =>
{
	const { award, debug, status, click, assign } = await makeScene(t, { paysRpp: false, answers: [['Guard'], 'npc', ['Guard'], 'npc'] });
	await click('scene.approve');
	failedPayments = 1;
	assert.match(await assign(), /Something went wrong/);
	assert.deepEqual([paid, paidInFile(award()), debug.length, status.records.size], [[], [], 1, 0]);
	assert.match(await assign(), /Guard/);
	assert.deepEqual([paid, paidInFile(award())], [[[ALDER, GUARD_RPP]], [['Guard', GUARD_RPP]]]);
});

// Otherwise the exp would count for a scene that isn't approved. The lock stands for a DM's click that is still being handled
for (const [what, meanwhile] of [['undone', (click) => click('scene.undo')], ['being changed', () => Mutex.lock(POST)]])
{
	for (const [reward, choice] of [['exp', ['Alder']], ['RPP', 'npc']])
	{
		test(`an NPC's ${reward} isn't given when the scene is ${what} meanwhile`, async (t) =>
		{
			const answers = [];
			const { store, status, debug, click, assign } = await makeScene(t, { answers });
			t.after(() => Mutex.unlock(POST));
			await click('scene.approve');
			answers.push(async () => { await meanwhile(click); return choice; });
			assert.match(await assign(), /nothing was given/);
			assert.deepEqual([alderUsed(store), status.records.size, debug], [[], 0, []]);
			assert.deepEqual(paid.filter(([, amount]) => amount > 0), onLive([[ALDER, INNKEEPER_RPP]]));
		});
	}
}

// The exp was counted, but the post still says the NPC is waiting
test('an NPC\'s exp is never given twice after a cut-off, until the scene is undone', async (t) =>
{
	const { debug, store, status, click, assign } = await makeScene(t, { breaks: { logEdit: 1 }, answers: [['Alder'], ['Alder']] });
	await click('scene.approve');
	assert.match(await assign(), /Something went wrong/);
	assert.match(await assign(), /cut off/);
	assert.deepEqual([alderUsed(store).length, debug.length, status.records.size], [1, 1, 1]);
	await click('scene.undo');
	assert.deepEqual([usage(store), status.records.size], [[], 0]);
});

// ── Break ───────────────────────────────────────────────────────────────

test('Break reports an error in DEV, and does nothing on the live bot', async (t) =>
{
	const { award, debug, click } = await makeScene(t);
	const reply = await click('scene.break');
	assert.equal(debug.length, config.DEV ? 1 : 0);
	assert.equal(reply !== null, config.DEV);
	assert.equal(award().status, 'pending');
});
