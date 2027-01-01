/// Tests for Approve, Reject, Undo, Edit and Note on a scene's approval post, and Assign XP on its exp log post. The approval post is
/// made by closing a scene, with an award file, or with Data links as before. So the same scene can be decided from either, and the
/// results compared.
/// Discord, the databases, the roleplay, the DM's answers and the payments are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

const ALDER = '100000000000000001', CORIN = '100000000000000002', DM = '100000000000000009';
const BOT = '100000000000000005';
const CHANNEL = '200000000000000001', GUILD = '400000000000000001', POST = '300000000000000001';
const TRAVEL = 'travel.dmtoggle:1';
const NPC = 0, SKIP = -1;
/// The characters that Edit and Assign XP can give an entry to, by player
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
const { assignUnknownCharacter } = require('../../utilities/awards/participants/prompts.js');

const { ComponentType, Embed } = require('discord.js');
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
const NameMatch = require('../../utilities/awards/participants/nameMatch.js');
/// The real one, because makeScene replaces it while the scene is closed
const { matchCharacter } = NameMatch;
const command = require('../../handlers/commands/cmd_EndScene.js');
const { convertExpiredScenes } = require('../../utilities/awards/types/scene/deadline.js');
const { buildSceneLogPost } = require('../../utilities/awards/types/scene/logPost.js');
const { memoryStatus, memoryStore } = require('./memoryStore.js');

const DM_PING = config.DEV ? config.debug.dmPing : config.chan.dmPing;
const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// The roleplay of SCENE, in the shape that getRoleplayData gives it
/// @apart: Whether the Innkeeper wrote on another day than the others. Then two NPCs together earn more than one does
function makeRoleplay(apart)
{
	const roleplay = { 0: { char: {} }, tupperMap: {}, start: 'https://example.com/start' };
	for (const [name, { user, date = '01.01.2026', length = 10000 }] of Object.entries(SCENE))
	{
		const day = apart && name === 'Innkeeper' ? '03.01.2026' : date;
		const written = { length, posts: 10, t: true, chan: [CHANNEL], dates: { [day]: {} } };
		// Without a player, the roleplay is under the name itself
		roleplay[0].char[name] = user ? { uId: user, t: true } : written;
		if (user)
			(roleplay[user] ??= { char: {} }).char[name] = written;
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
///              { logEdit: 1 } the exp log post's, { members: 1 } looking up a player on the server
///   answers    the answers to the menus of Edit and Assign XP, in order: a list with the menu's choice, or a button's name. A function is
///              run first, and gives the answer. In Edit on a post with a file, the answer is the start of the label of an option or a button, in any case. For who
///              played someone, it is the player's id, or 'cancel'
///   isUnwarned whether the scene was closed before the file kept how, and the warnings
///   isAsked     whether the file is one of a scene that somebody closed, so without the warning that it closed by itself
///   memberRoles the roles of every player on the server, or null if they can't be looked up
///   isOlder    whether the scene was approved before choices were saved in the file: its NPCs have no mark there, and no waiting note
/// → { post, award, lookedUp, logs, debug, told, menus, capped, store, status, click, assign, runJob, removeDays, removeParts }: the approval post as it is now, a function that reads its file, the ids of the players who were looked up, the exp log
///   posts that are there, the debug channel's posts, what everyone in the DMs' channel was told, the menus of Edit on a post with a file, the exp counted against the old daily cap, the cap record, the rewardStatus records, and a function
///   that clicks a button and gives back what the DM was told, or null if the reply was deleted. It takes another player or post too
///
async function makeScene(t, { withFile = true, paysRpp = true, apart = false, store = memoryStore(), breaks = {}, answers = [], isUnwarned = false, isAsked = false, isOlder = false, memberRoles = null } = {})
{
	const logs = new Map(), debug = [], told = [], menus = [], capped = [], status = memoryStatus();
	const fail = (what) => { if (breaks[what]-- > 0) throw new Error(`Broken: ${what}`); };
	const lookedUp = [];
	let sent = null, file = null, logId = 600;

	const logChannel = { send: async (view) =>
	{
		fail('log');
		const id = String(++logId);
		const log = { ...view, id, channelId: XP_LOG, url: `https://example.com/log/${id}`, author: { id: 'bot' }, delete: async () => { logs.delete(id); },
					  edit: async ({ embeds, components = log.components }) =>
					  {
						  fail('logEdit');
						  log.embeds = embeds;
						  log.components = components.map(row => row.toJSON ? row : Prompt.createButtonRow(row.components));
					  } };
		logs.set(id, log);
		return log;
	},
	messages: { fetch: async (id) => { if (!logs.has(id)) throw Object.assign(new Error('Gone'), { code: 10008 }); return logs.get(id); } } };
	// { deleted: 1 } in breaks: the approval post is gone
	// { offline: 1 }: Discord doesn't answer
	const findPost = async () => { if (breaks.offline) throw new Error('Offline'); if (breaks.deleted) throw Object.assign(new Error('Gone'), { code: 10008 }); return post; };
	const dmChannel = { id: DM_PING, send: async (view) => { sent = view; return { edit: async () => {} }; }, messages: { fetch: findPost } };
	const known = { [DM_PING]: dmChannel, [XP_LOG]: logChannel };
	const findMember = async (id) => { lookedUp.push(id); fail('members'); if (!memberRoles) throw new Error('Offline'); return { roles: { cache: new Set(memberRoles) } }; };
	const guild = { id: GUILD, channels: { resolve: (id) => known[id] ?? null }, members: { fetch: findMember } };
	const channel = { id: CHANNEL, name: 'A quiet inn', guild, parent: { id: '1' }, isThread: () => true, send: async () => {}, toString: () => `<#${CHANNEL}>` };
	// The Travel button comes from another command
	const travel = { attach: { dmPing: async () => Prompt.createButtonRow([{ style: 2, label: 'Travel', custom_id: TRAVEL }]) } };
	const client = { user: { id: 'bot' }, commands: new Map([[`travel${config.DEV ? 'dev' : ''}`, travel]]),
					 // { noLogChannel: 1 } in breaks: Discord doesn't know the exp log channel
					 channels: { fetch: async (id) => (id === XP_LOG && breaks.noLogChannel) ? Promise.reject(Object.assign(new Error('Unknown Channel'), { code: 10003 })) : known[id] ?? { send: async (view) => { debug.push(view); } } } };

	paid.length = 0;
	failedPayments = 0;
	config.FEATURES.AWARDS.SCENE = withFile ? 'on' : 'off';
	t.mock.method(console, 'log', () => {});	// The live code logs every character
	t.mock.method(console, 'error', () => {});	// Faults are logged too
	t.mock.method(ChannelMeta, 'findOne', async () => null);
	t.mock.method(MsgUtils, 'getRoleplayData', async () => makeRoleplay(apart));
	// Closing the scene must have nothing to ask about, so SCENE says who everyone is. Only the buttons need the choice of characters
	let isClosing = true;
	t.mock.method(CharUtils, 'getCharacters', (user) => CHARACTERS[user] ?? []);
	t.mock.method(NameMatch, 'matchCharacter', (name, characters) =>
	{
		if (!isClosing)
			return matchCharacter(name, characters);
		const match = SCENE[name]?.match ?? (paysRpp ? null : { name, level: NPC, rating: 1 });
		// With isUnsure in SCENE, the bot has to choose, and picks the match. With isPartial, nobody is asked, because the name has the same words
		const { isUnsure = false, isPartial = false } = SCENE[name] ?? {};
		return { match, isSure: Boolean(match) && !isUnsure, isPartial, ranked: isUnsure ? [match, { name: 'Brann', level: 3, rating: 0 }] : [] };
	});
	t.mock.method(CharUtils, 'findClosestMatch', async (name, user) => ({ match: SCENE[name]?.match ?? null, matches: structuredClone(CHARACTERS[user]) }));
	const nextAnswer = async () =>
	{
		const answer = answers.shift();
		return typeof answer === 'function' ? await answer() : answer;
	};
	t.mock.method(Prompt, 'collectAllInteractions', nextAnswer);
	/// The DM picks from Edit's menu, or clicks a button below it, in a private reply. No answer ends it, as Discord does when the time is up.
	/// Each menu is kept in `menus`: options are its options and then its buttons, and rows the names of the buttons in each row
	const pickFrom = async (view, user) =>
	{
		const shown = view.components.map(row => row.toJSON().components);
		const [{ type, custom_id: customId }] = shown[0];
		const list = shown[0][0].options, buttonRows = shown.filter(([{ type }]) => type === ComponentType.Button), buttons = buttonRows.flat();
		const options = type === ComponentType.UserSelect ? undefined : [...(list ?? []), ...buttons];
		menus.push({ text: view.embeds[0].description, options, rows: buttonRows.map(row => row.map(({ label }) => label)) });
		// What Discord refuses: an empty or too long menu, too many buttons in a row, too many rows, and an id that is there twice
		assert.ok(!list || (list.length >= 1 && list.length <= 25));
		assert.ok(shown.length <= 5 && buttonRows.every(row => row.length >= 1 && row.length <= 5));
		assert.equal(new Set(shown.flat().map(one => one.custom_id)).size, shown.flat().length);
		const answer = await nextAnswer();
		if (answer === undefined)
			throw new Error('time');
		// Discord's menu of members has no options of its own. Its buttons are in the row below
		if (type === ComponentType.UserSelect)
		{
			const button = buttons.find(({ label }) => label.toLowerCase() === answer);
			return { customId: button?.custom_id ?? customId, user: { id: user }, values: [answer], users: new Map([[answer, { bot: answer === BOT }]]), deferUpdate: async () => {} };
		}
		const picked = options.find(({ label }) => label.toLowerCase().startsWith(String(answer).toLowerCase()));
		assert.ok(picked, `${answer} isn't in the menu: ${options.map(({ label }) => label)}`);
		// A click on a button has no values
		return { customId: picked.custom_id ?? customId, user: { id: user }, values: picked.custom_id ? undefined : [picked.value], deferUpdate: async () => {} };
	};
	t.mock.method(ExpUtils, 'updateDailyExp', async (data) => { capped.push([data.char, data.xp.xp]); return { ...data, xp: { ...data.xp, total: data.xp.xp } }; });
	t.mock.method(StatusRecordDB, 'awardStatusDB', () => status);
	t.mock.method(CapRecordDB, 'awardCapDB', () => store);
	t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => JSON.parse(file) }));
	await command.autoClose({ channel, guild, client, url: 'https://example.com/last' });
	isClosing = false;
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
	if (isUnwarned)
		file = JSON.stringify({ ...JSON.parse(file), closure: undefined, issues: undefined });
	if (isAsked)
		file = JSON.stringify({ ...JSON.parse(file), issues: JSON.parse(file).issues.filter(({ code }) => code !== 'CLOSE.AUTO') });
	assert.equal(post.embeds[0].fields.some(field => field.value.includes('[Data]')), !withFile);
	post.edit = async (view) => { fail('edit'); show(view); };

	const click = async (customId, { user = DM, message = post, roles = [config.role.Staff] } = {}) =>
	{
		// Edit tells everyone what it changed, so that counts as the answer to the click
		let reply = null, isPrivate = false, isPublic = false;
		const wasLocked = Mutex.test(message.id);
		await command.button({
			id: '500', customId, message, client, guild, channel: dmChannel, user: { id: user, toString: () => `<@${user}>` },
			member: { displayName: 'Tester', roles: { cache: new Map(roles.map(id => [id, { id }])) } },
			isContextMenuCommand: () => false, deferUpdate: async () => {}, update: async (view) => show(view),
			deferReply: async (options) => { isPrivate = Boolean(options?.flags); },
			// In DEV, the old code also uses this, to note a payment
			followUp: async (view) =>
			{
				if (!['scene.edit', 'scene.unknown'].includes(customId))
					return;
				fail('followUp');
				told.push(view);
				isPublic = true;
				reply = view.embeds[0].description;
			},
			// The old code changes the post with this. The new code only tells the DM something
			editReply: async (view) =>
			{
				if (!withFile && !['scene.edit', 'scene.npc'].includes(customId))
					show(view);
				else if (view.embeds?.length)
					reply = (view.embeds[0].data ?? view.embeds[0]).description;
				return { edit: async () => {}, awaitMessageComponent: () => pickFrom(view, user) };
			},
			deleteReply: async () => { reply = isPublic ? reply : null; },
		});
		assert.ok(isPrivate || !withFile || customId !== 'scene.edit', 'Edit should ask in private');
		assert.equal(Mutex.test(message.id), wasLocked, 'A click should leave the lock as it found it');
		return reply;
	};
	/// Take away what approving adds for the choices, as in a scene that was approved before that existed
	const makeOlder = () =>
	{
		const award = JSON.parse(file);
		for (const p of award.participants)
		{
			delete p.reassign;
			delete p.cap;
		}
		file = JSON.stringify(award);
		for (const { days } of store.records.values())
			for (const day of Object.values(days))
				day.awards = day.awards.filter(c => !c.waiting);
	};
	/// Take away the number of days everyone wrote on. The dates stay
	const removeDays = () =>
	{
		const award = JSON.parse(file);
		award.participants.forEach(p => delete p.rp.days);
		file = JSON.stringify(award);
	};
	/// Take away what was written under each name, as in a scene that was closed before the file kept that
	const removeParts = () =>
	{
		const award = JSON.parse(file);
		award.participants.forEach(p => delete p.parts);
		file = JSON.stringify(award);
	};
	/// A player clicks Assign XP on the exp log post. → what they were told
	const assign = async (user = ALDER, roles = []) =>
	{
		if (isOlder)
			makeOlder();
		const [log] = logs.values();
		const message = { ...log, createdTimestamp: Date.UTC(2026, 0, 3), attachments: [], embeds: log.embeds.map(embed => new Embed(embed.toJSON())),
						  edit: async ({ embeds }) => { fail('logEdit'); log.embeds = embeds; } };
		// Without the marks around the names, and without the player's name after the NPC's
		return (await click('scene.npc', { user, message, roles }))?.replace(/`| <@\d+>(?= →)/g, '');
	};
	/// The nightly job runs. It must never throw or leave the post locked
	const runJob = async () => { await convertExpiredScenes(client); assert.equal(Mutex.test(POST), false); };
	return { post, award: () => JSON.parse(file), lookedUp, logs, debug, told, menus, capped, store, status, click, assign, runJob, removeDays, removeParts };
}

/// An exp log post without what is different each time
const readLog = ({ content, embeds, components }) => ({ content, embed: embeds[0].toJSON(), buttons: components.flatMap(row => row.toJSON().components) });

/// The buttons on a post: [customId, whether it is greyed out]
const buttonsOf = (post) => post.components.flatMap(row => row.toJSON().components).map(button => [button.custom_id, button.disabled === true]);

/// The line under someone on the exp log post who still waits
const DEADLINE_LINE = /-# - \*Automatically awards RPP on <t:\d+:f>\*\n/;
/// The line about the cap in the Log Your Rewards field
const CAP_RESET_LINE = /\n\*\*Daily Cap Reset\*\* <t:\d+:f> \(<t:\d+:R>\)/;

/// The name and text of the post's last field
const lastField = (post) => { const { name, value } = post.embeds[0].fields.at(-1); return { name, value }; };

/// Everything that uses some of a cap in the cap record: [character, day, how much of the limit it used]. RPP on its own and waiting notes use none, so they
/// are left out
const usage = (store) => [...store.records.values()].flatMap(({ char, days }) =>
	Object.entries(days).flatMap(([day, { awards }]) => awards.filter(c => (c.rppPaid === undefined || c.appliedMult > 0) && !c.waiting).map(({ appliedMult }) => [char, day, appliedMult])));

/// The NPCs with a waiting note in the cap record
const waitingNotes = (store) => [...store.records.values()].flatMap(({ char, days }) =>
	Object.values(days).flatMap(({ awards }) => awards.filter(c => c.waiting).map(() => char)));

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
const WAITING = [['scene.approve', false], ['scene.decline', false], ['scene.edit', false], ['scene.note', false], [TRAVEL, false], ...(config.DEV ? [['scene.backdate', false], ['scene.unknown', false], ['scene.break', false]] : [])];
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
		{
			// Only a scene with a file says when the cap resets, and has a deadline
			const rewards = log.embed.fields.at(-1);
			assert.match(rewards.value, CAP_RESET_LINE);
			rewards.value = rewards.value.replace(CAP_RESET_LINE, '');
			const guard = log.embed.fields.find(field => field.name === 'Guard (NPC)');
			assert.match(guard.value, DEADLINE_LINE);
			guard.value = guard.value.replace(DEADLINE_LINE, '');
		}
		const exp = withFile ? given(scene.award()).filter(([, xp]) => xp > 0) : scene.capped;
		results.push({ log, exp, paid: [...paid], field: lastField(scene.post) });
		t.mock.restoreAll();
	}
	assert.deepEqual(results[1], results[0]);
	// So that two empty results can't pass: Corin Vale's exp, and everyone but the skipped one on the post
	assert.equal(results[1].exp.length, 1);
	assert.deepEqual(results[1].log.embed.fields.map(field => field.name), ['Corin Vale (6)', 'Guard (NPC)', 'Innkeeper (NPC)', 'Scene', 'Log Your Rewards']);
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

// The scene stays approved until the RPP is back. Only its exp log post is gone, so that no player can choose anything there
test('an Undo that can\'t take the RPP back can be clicked again', { skip: config.DEV }, async (t) =>
{
	const { award, logs, store, click } = await makeScene(t);
	await click('scene.approve');
	failedPayments = 1;
	assert.match(await click('scene.undo'), /Click Undo again/);
	assert.deepEqual([award().status, logs.size, usage(store).length], ['approved', 0, 1]);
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

/// What the players were paid while the scene was approved, without the Innkeeper's RPP: [player, amount]
const paidOverCap = () => paid.filter(([user]) => user !== ALDER);

// How much of the day's 3 was used, and the RPP for what doesn't fit. The scene earns Corin Vale `mult`, and 1 is worth 1000 RPP
for (const [what, getUsed] of [['part of it', (mult) => 3 - mult / 2], ['all of it', () => 3]])
{
	test(`exp over the daily cap is paid as RPP, once, and Undo takes it back: ${what}`, async (t) =>
	{
		const { mult } = (await makeScene(t)).award().participants[0], used = getUsed(mult);
		const rpp = 10 * Math.round(100 * (mult - (3 - used)));
		t.mock.restoreAll();
		// The first click breaks after everything was given, so the second carries on
		const { award, logs, store, click } = await makeOverCapScene(t, used, { log: 1 });
		await click('scene.approve');
		assert.equal(award().status, 'pending');
		await click('scene.approve');
		assert.equal(award().status, 'approved');
		assert.equal(award().participants[0].reward.rpp.paid, rpp);
		assert.deepEqual(paidOverCap(), onLive([[CORIN, rpp]]));
		assert.ok(corinsLine(logs).endsWith(`\n${config.emoji.rpp} \`${rpp}\` *for RP over the daily cap*`), corinsLine(logs));
		assert.match(corinsLine(logs), /Gain: `\d+`xp/);

		await click('scene.undo');
		assert.deepEqual(paidOverCap(), onLive([[CORIN, rpp], [CORIN, -rpp]]));
		assert.equal(award().participants[0].reward.rpp.paid, undefined);
		// Only what the other scene used is left
		assert.deepEqual(usage(store).map(([, , used]) => used), [used]);
		await click('scene.approve');
		assert.deepEqual(paidOverCap(), onLive([[CORIN, rpp], [CORIN, -rpp], [CORIN, rpp]]));
	});
}

/// A scene that is closed after Corin Vale used some of the day's cap. @used: How much of the 3
const makeOverCapScene = async (t, used, breaks = {}) => await makeScene(t, { store: await usedToday(used), breaks });

test('a scene that fits under the cap pays no RPP for it', async (t) =>
{
	const { award, logs, click } = await makeScene(t);
	await click('scene.approve');
	assert.deepEqual([award().participants[0].reward.rpp.paid, paidOverCap()], [undefined, []]);
	assert.ok(!corinsLine(logs).includes('over the daily cap'));
});

test('rejecting a scene whose approval was cut off takes back the RPP for exp over the cap', async (t) =>
{
	const { award, click } = await makeOverCapScene(t, 3, { log: 1 });
	await click('scene.approve');
	const [[, amount] = []] = paidOverCap();
	answerWith({ reason: null, silent: true });
	await click('scene.decline');
	assert.equal(award().status, 'rejected');
	assert.deepEqual(paidOverCap(), onLive([[CORIN, amount], [CORIN, -amount]]));
});

// The exp log post is made again after a choice. The capped character still has their own RPP on it, next to the NPC's exp
test('a choice for an NPC leaves the RPP for a character\'s own exp over the cap alone', async (t) =>
{
	const { award, logs, click, assign } = await makeScene(t, { store: await usedToday(3), answers: [['Alder']] });
	await click('scene.approve');
	const before = [corinsLine(logs), award().participants[0]];
	await assign();
	assert.deepEqual([corinsLine(logs), award().participants[0]], before);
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
	assert.equal(name, 'Log Your Rewards');
	assert.match(value, /\n\*\*Daily Cap Reset\*\* .*\n-# \*Approved after reset/);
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
	// Assign XP finds the approval post by this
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

// A name that stays the same is shown once
for (const [picked, answer, told] of [['Guard', ['Alder'], /\nGuard → Alder \(5\)\n/], ['Guard', 'npc', /\nGuard \(NPC\)\n/], ['Guard', 'skip', /\nGuard \(Skip\)\n/]])
{
	test(`Edit tells the DM what ${picked} became after ${answer}`, async (t) =>
	{
		const { click } = await makeScene(t, { answers: [[picked], answer] });
		assert.match(await click('scene.edit'), told);
	});
}

// Corin Vale posted as "Corin" and "Corin Vale". The names are kept together with an invisible character between them, which may never show up as one name.
// As an NPC or skipped, they are still Corin Vale. Someone who didn't post as who they are now, such as Brann, gets their first name
for (const [answer, kind, level] of [['npc', 'NPC', NPC], ['skip', 'Skip', SKIP]])
{
	test(`someone who posted under two names has one name after Edit makes them ${kind}`, async (t) =>
	{
		const find = [];
		const { post, award, click } = await makeScene(t, { answers: [['Corin Vale'], answer, ['Corin Vale'], ['Brann'], ['Brann'], answer] });
		const findMatch = CharUtils.findClosestMatch;
		t.mock.method(CharUtils, 'findClosestMatch', async (name, ...rest) => { find.push(name); return await findMatch(name, ...rest); });
		const entry = () => award().participants.find(p => p.user === CORIN);

		assert.match(await click('scene.edit'), new RegExp(`\nCorin Vale \\(${kind}\\)\n`));
		assert.deepEqual([entry().char, entry().level, entry().names], ['Corin Vale', level, ['Corin', 'Corin Vale']]);
		assert.ok(namesOf(post).includes(`Corin Vale (${kind})`));
		await click('scene.edit');
		assert.match(await click('scene.edit'), new RegExp(`\nBrann → Corin \\(${kind}\\)\n`));
		assert.deepEqual([entry().char, entry().names], ['Corin', ['Corin', 'Corin Vale']]);
		// Their character is looked for by one name too
		assert.deepEqual(find, ['Corin Vale', 'Corin Vale', 'Corin']);
	});
}

// Discord refuses a menu whose id is longer than 100 letters, and the id has the names in it
test('the question about someone with several long names shows each name, and fits in what Discord allows', async (t) =>
{
	const names = ['1', '2', '3', '4'].map(n => `A rather long name for someone ${n}`), asked = [];
	t.mock.method(Prompt, 'collectAllInteractions', async () => 'npc');
	const interaction = { id: '1'.repeat(19), user: { id: CORIN }, isContextMenuCommand: () => false, editReply: async (view) => { asked.push(view); return {}; } };
	await assignUnknownCharacter(interaction, { name: names.join('\u200B'), char: 'Corin Vale', user: CORIN, match: null, matches: CHARACTERS[CORIN] });
	const { embeds: [embed], components: [menu] } = asked[0];
	assert.ok(embed.data.description.includes(`RP as \`${names.join('`, `')}\``));
	assert.ok(menu.toJSON().components[0].custom_id.length <= 100);
});

// Level 3 instead of 6: the exp is worked out again, in the file and in what approving gives
test('Edit gives an entry to another character, in the file and on the post', async (t) =>
{
	const { post, award, logs, debug, click } = await makeScene(t, { answers: [['Corin Vale'], ['Brann']] });
	const before = everyone(award());
	writeNote('Kept');
	await click('scene.note');
	assert.equal(await click('scene.edit'), `**Edit Complete**\nCorin Vale → Brann (3)\n-# - [Updated](${post.url}) by <@${DM}>`);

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
	// The note is above everything that is below the characters, and the last fields are for the players
	assert.deepEqual(namesOf(log).slice(-3), ['📝 Note', 'Scene', 'Log Your Rewards']);
	const reset = Math.floor(time.getNextCapReset(award().loggedAt) / 1000);
	assert.equal(log.embeds[0].toJSON().fields.at(-1).value, `Log it in <#${config.chan.xpSpam}> using \`!xp <amt>\`\n**Daily Cap Reset** <t:${reset}:f> (<t:${reset}:R>)`);
});

// Alder wrote too little to earn anything. Merged into Guard, there is nothing to warn about any more, and the orange goes. Reset brings it back
test('Edit works out again who wrote too little', async (t) =>
{
	changeScene(t, { Alder: { user: ALDER, length: 300, match: { name: 'Alder', level: 5, rating: 1 } } });
	const { post, award, click } = await makeScene(t, { answers: ['Alder', 'Guard', 'Guard', 'Reset'], isAsked: true });
	const view = () => [post.embeds[0].data.color, post.embeds[0].fields.filter(field => field.value.includes('⚠️ Low RP')).map(field => field.name)];
	const low = [0xE67E22, ['Alder (Skip)']];
	assert.deepEqual(view(), low);
	await click('scene.edit');
	assert.deepEqual([view(), award().issues], [[undefined, []], undefined]);
	await click('scene.edit');
	assert.ok(post.embeds[0].fields.some(field => field.value.includes('⚠️ Low RP')), 'The warning should be back');
	assert.equal(post.embeds[0].data.color, 0xE67E22);
});

// Without anyone's roles, each NPC has a warning. It goes with an NPC who becomes a character, and comes with an entry that becomes an NPC
test('Edit works out again whose player has no role for an NPC', async (t) =>
{
	const { post, award, click } = await makeScene(t, { answers: ['Guard', 'Alder', 'Corin Vale', 'NPC'], memberRoles: [] });
	const warned = () => post.embeds[0].fields.filter(field => field.value.includes('⚠️ No NPC role')).map(field => field.name).sort();
	assert.deepEqual(warned(), ['Guard (NPC)', 'Innkeeper (NPC)']);
	await click('scene.edit');
	assert.deepEqual(warned(), ['Innkeeper (NPC)']);
	await click('scene.edit');
	assert.equal(warned().length, 2);
	assert.deepEqual(award().issues.map(({ code }) => code), ['CLOSE.AUTO', 'PART.NO_NPC_ROLE', 'PART.NO_NPC_ROLE']);
});

// Corin's entry changes, and Discord fails from then on. Nobody asks about Alder, so the warnings on Alder's NPCs stay
test('Edit only looks up the players whose entries changed', async (t) =>
{
	const breaks = {};
	const { award, lookedUp, click } = await makeScene(t, { answers: ['Corin Vale', 'Brann', 'Guard', 'Alder'], memberRoles: [], breaks });
	assert.deepEqual([...lookedUp].sort(), [ALDER, CORIN]);
	const warned = () => award().issues.filter(({ data }) => data.char).map(({ data }) => data.char).sort();
	assert.deepEqual(warned(), ['Guard', 'Innkeeper']);
	lookedUp.length = 0;
	breaks.members = 1;
	await click('scene.edit');
	assert.deepEqual([lookedUp, warned()], [[CORIN], ['Guard', 'Innkeeper']]);
	// Now one of Alder's changes, so both are worked out again
	lookedUp.length = 0;
	await click('scene.edit');
	assert.deepEqual([lookedUp, warned()], [[ALDER], ['Innkeeper']]);
});

// The bot chose Corin Vale for "Corin". Once the DM decides who it is, there is nothing left to say about it. Reset gives the bot's choice back
for (const [note, kind] of [['Unsure match', { isUnsure: true }], ['Partial Match', { isPartial: true }]])
{
	test(`the note "${note}" goes with an edit, and comes back with Reset`, async (t) =>
	{
		changeScene(t, { Corin: { user: CORIN, ...kind, match: { name: 'Corin Vale', level: 6, rating: 0.7 } } });
		const { post, award, click } = await makeScene(t, { answers: ['Guard', 'Alder', 'Corin Vale', 'Split Merged', 'Corin', 'Brann', 'Brann', 'Reset'] });
		const noted = () => post.embeds[0].fields.filter(field => field.value.includes(`ℹ️ ${note}: \`Corin\``)).map(field => field.name);
		assert.deepEqual(noted(), ['Corin Vale (6)']);
		// An edit of someone else leaves it
		await click('scene.edit');
		assert.deepEqual(noted(), ['Corin Vale (6)']);
		// Corin Vale is still there, but not as Corin
		await click('scene.edit');
		assert.deepEqual([noted(), award().issues.map(({ code }) => code)], [[], ['CLOSE.AUTO']]);
		await click('scene.edit');
		assert.deepEqual(noted(), ['Corin Vale (6)']);
	});
}

// The warnings are about the closing, so they stay whatever is decided. The players don't see them
test('the warnings stay through Note, Edit, Approve and Undo', async (t) =>
{
	changeScene(t, Object.fromEntries(Object.entries(SCENE).map(([name, one]) => [name, { ...one, user: CORIN }])));
	const { post, award, logs, click } = await makeScene(t, { answers: ['Corin Vale', 'Brann'] });
	const hasWarning = () => post.embeds[0].data.description.split('Only one player').length === 2 && post.embeds[0].data.color === 0xE67E22;
	assert.ok(hasWarning());
	writeNote('Kept');
	for (const button of ['scene.note', 'scene.edit', 'scene.approve'])
	{
		await click(button);
		assert.ok(hasWarning(), button);
	}
	const [log] = logs.values();
	assert.ok(!JSON.stringify(log.embeds).includes('Only one player'));
	await click('scene.undo');
	assert.ok(hasWarning(), 'scene.undo');
	assert.deepEqual([award().status, award().issues.map(({ code }) => code)], ['pending', ['CLOSE.AUTO', 'PART.SOLO']]);
});

// A scene from before the warnings has nothing about its closing in the file. An edit adds nothing to it
test('Edit adds no warnings to a scene that was closed before there were any', async (t) =>
{
	const { post, award, click } = await makeScene(t, { answers: ['Corin Vale', 'Brann'], isUnwarned: true });
	await click('scene.edit');
	assert.deepEqual([post.embeds[0].data.color, award().issues], [undefined, undefined]);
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
test('Edit\'s menus show who a character was played as', async (t) =>
{
	const { menus, click } = await makeScene(t, { answers: ['Guard', 'Innkeeper', 'Innkeeper', 'cancel'] });
	await click('scene.edit');
	await click('scene.edit');
	const [first, , merged, become] = menus.map(({ options }) => Object.fromEntries(options.map(({ label, description }) => [label, description])));
	assert.equal(first['Corin Vale (6)'], 'RP as Corin, Corin Vale');
	assert.deepEqual([first['Guard (NPC)'], first['Innkeeper (NPC)']], [undefined, undefined]);
	assert.match(merged['Innkeeper (NPC)'], /^RP as (Guard, Innkeeper|Innkeeper, Guard)$/);
	// Above the menus are the players, and the names again
	assert.ok(menus[0].text.includes(` • \`Guard (NPC)\` <@${ALDER}>`));
	assert.match(menus[3].text, /`Innkeeper \(NPC\)` be\?\n\*RP as (Guard, Innkeeper|Innkeeper, Guard)\*/);
	assert.ok('Alder (5)' in become);
});

test('Edit\'s menu shows who a character was played as (without a file)', async (t) =>
{
	const menus = spyOnEditMenus(t);
	const { click } = await makeScene(t, { withFile: false, answers: [['null']] });
	await click('scene.edit');
	const first = Object.fromEntries(menus[0]);
	assert.match(first['Corin Vale'], /^RP as .*Corin/);
	assert.deepEqual([first.Guard, first.Innkeeper, first['❌ Cancel']], [undefined, undefined, undefined]);
});

// Discord refuses a longer text, and Edit would then fail. Both kinds of post have their own menu
test('Edit\'s menu cuts off long names (with a file)', async (t) =>
{
	const long = 'A rather long name for a guard '.repeat(5).trim();
	changeScene(t, { [long]: { user: ALDER, match: { name: long, level: NPC, rating: 1 } }, Corin: { ...SCENE.Corin, user: ALDER, match: { name: long, level: NPC, rating: 1 } } });
	const { menus, click } = await makeScene(t, { answers: ['A rather', 'Skip'] });
	assert.match(await click('scene.edit'), /\(Skip\)/);
	const [{ options }] = menus, entry = options.find(({ label }) => label.startsWith('A rather'));
	assert.deepEqual([entry.label.length, entry.description.length, entry.description.at(-1)], [100, 100, '…']);
});

test('Edit\'s menu cuts off a long list of names (without a file)', async (t) =>
{
	const menus = spyOnEditMenus(t);
	const names = Array.from({ length: 10 }, (_, i) => `A rather long name ${i}`).join('\u200B');
	const interaction = { id: '500', customId: 'scene.edit', editReply: async () => ({}) };
	t.mock.method(Prompt, 'collectAllInteractions', async () => ['null']);
	await SceneUtils.askCharacterReassignment(interaction, [{ name: names, char: 'Corin Vale', user: CORIN, level: 6, xp: 1, daily: [], rp: { length: 1, posts: 1, days: 1 } }]);
	const [[, text]] = menus[0];
	assert.ok(text.length === 100 && text.startsWith('RP as A rather long name 0, ') && text.endsWith('…'), text);
});

// No answer to the second menu once gave the Guard to Alder, the player's only character. Nobody else hears about it
for (const answers of [['cancel'], [undefined], ['Corin Vale', 'cancel'], ['Guard', undefined]])
{
	test(`Edit changes nothing when it is cancelled or not answered: ${JSON.stringify(answers)}`, async (t) =>
	{
		const { award, debug, told, click } = await makeScene(t, { answers });
		const before = award();
		assert.match(await click('scene.edit'), /Nothing was changed/);
		assert.deepEqual([award(), debug, told], [before, [], []]);
	});
}

// Helpers can still approve, reject, undo and write the note
test('only Staff, Moderators and Builders can edit a scene', async (t) =>
{
	const { award, menus, click } = await makeScene(t, { answers: ['Guard', 'Skip', 'Innkeeper', 'Skip', 'Corin Vale', 'Skip'] });
	const before = award(), { Helper, Staff, Moderator, Builder } = config.role;
	assert.match(await click('scene.edit', { roles: [Helper] }), /Only Staff, Moderators and Builders/);
	assert.deepEqual([award(), menus], [before, []]);
	for (const role of [Staff, Moderator, Builder])
		assert.match(await click('scene.edit', { roles: [role] }), /Edit Complete/);
});

// If the message to everyone can't be posted, the edit is saved all the same, and the DM still hears of it
test('everyone in the channel is told what was edited, or else the DM', async (t) =>
{
	const { award, debug, told, click } = await makeScene(t, { breaks: { followUp: 1 }, answers: ['Corin Vale', 'Brann', 'Brann', 'Corin Vale'] });
	assert.match(await click('scene.edit'), /Edit Complete.*\nCorin Vale → Brann \(3\)/);
	assert.deepEqual([told.length, everyone(award())[0][0]], [0, 'Brann']);
	await click('scene.edit');
	assert.match(told[0].embeds[0].description, /Brann → Corin Vale \(6\)/);
	assert.deepEqual([told.length, told[0].flags, debug], [1, undefined, []]);
});

// Discord refuses a menu with the same value twice, so an option can't be known by its name
test('two players\' NPCs with the same name can each be edited', async (t) =>
{
	changeScene(t, { Watchman: { user: CORIN, match: { name: 'Guard', level: NPC, rating: 1 } } });
	const { award, menus, click } = await makeScene(t, { answers: ['Guard', 'Skip'] });
	const guards = () => award().participants.filter(p => p.char === 'Guard' || p.char === 'Watchman').map(({ user, level }) => [user, level]);
	const [[firstPlayer]] = guards();
	await click('scene.edit');
	assert.equal(new Set(menus[0].options.map(({ value }) => value)).size, menus[0].options.length);
	// Only the one that was picked, the first, is skipped
	assert.deepEqual(guards().filter(([, level]) => level === SKIP), [[firstPlayer, SKIP]]);
	assert.equal(guards().length, 2);
});

// The menu only has characters. The other choices are buttons, and the text above says what they do
test('the second menu has the characters, and buttons for everything else', async (t) =>
{
	const { award, menus, click } = await makeScene(t, { answers: ['Guard', 'cancel', 'Guard', 'cancel', 'Guard', 'Hero 24'] });
	const many = Array.from({ length: 30 }, (_, i) => ({ name: `Hero ${i}`, level: 5, rating: 0.5 }));
	await click('scene.edit');
	assert.deepEqual(menus[1].options.map(({ label }) => label), ['Alder (5)', 'Innkeeper (NPC)', 'Zyx (Skip)', 'Default', 'NPC', 'Skip', 'Cancel', 'Change Player']);
	assert.deepEqual(menus[1].rows, [['Default', 'NPC', 'Skip', 'Cancel'], ['Change Player']]);
	assert.match(menus[1].options[1].description, /both are merged/);
	assert.match(menus[1].text, / • `NPC` No level\. The player chooses who gets the exp\n • `Skip` Leave them out/);
	assert.doesNotMatch(menus[1].text, /`Change Player`|`Reset`/);
	// The first menu has no buttons
	assert.deepEqual(menus[0].rows, []);
	t.mock.method(CharUtils, 'findClosestMatch', async () => ({ match: null, matches: many }));
	t.mock.method(CharUtils, 'getCharacters', () => many);
	await click('scene.edit');
	// 25 characters, and the four buttons: no name is close enough for a Default
	assert.equal(menus[3].options.length, 25 + 4);
	assert.equal(menus[3].options[0].description, '50% match');
	assert.deepEqual(menus[3].rows, [['NPC', 'Skip', 'Cancel'], ['Change Player']]);
	// The last character that fits can be picked
	await click('scene.edit');
	assert.ok(award().participants.some(({ char }) => char === 'Hero 24'));
});

// The text above the menu says who Default is, because Discord shows no description on a button
test('Default gives an entry to the closest character', async (t) =>
{
	const { award, menus, click } = await makeScene(t, { answers: ['Corin Vale', 'Brann', 'Brann', 'Default', 'Guard', 'Default'] });
	await click('scene.edit');
	assert.ok(!award().participants.some(({ char }) => char === 'Corin Vale'));
	// Someone who posted as Corin is Corin Vale, by the same rules as when a scene is closed
	await click('scene.edit');
	assert.match(menus[3].text, / • `Default` `Corin Vale \(6\)`, the closest match\n/);
	assert.ok(award().participants.some(({ char, level }) => char === 'Corin Vale' && level === 6));
	// Nobody is close to the Guard's name, but that player only has one character
	await click('scene.edit');
	assert.ok(!award().participants.some(({ char }) => char === 'Guard'));
	assert.ok(award().participants.find(({ char }) => char === 'Alder').names.includes('Guard'));
});

// Discord refuses an empty menu. Only the Guard is Alder's here, so nobody else in the scene is offered either
test('a player without characters only gets buttons', async (t) =>
{
	changeScene(t, { Innkeeper: { user: CORIN }, Zyx: { user: CORIN } });
	const { award, menus, click } = await makeScene(t, { answers: ['Guard', 'Skip'] });
	t.mock.method(CharUtils, 'findClosestMatch', async () => null);
	await click('scene.edit');
	assert.deepEqual(menus[1].options.map(({ label }) => label), menus[1].rows.flat());
	assert.equal(award().participants.find(p => p.char === 'Guard').level, SKIP);
});

// As when a scene is closed: with no character to give the exp to, the NPC gets RPP at once
test('an entry of a player without characters gets RPP once it is an NPC', async (t) =>
{
	const { award, menus, click } = await makeScene(t, { answers: ['Guard', 'NPC'] });
	const rppOf = (name) => award().participants.find(p => p.char === name).reward.rpp.calc;
	assert.equal(rppOf('Guard'), 0);
	t.mock.method(CharUtils, 'findClosestMatch', async () => null);
	await click('scene.edit');
	assert.equal(rppOf('Guard'), INNKEEPER_RPP);
	assert.match(menus[1].text, /`NPC` No level\. The player gets RPP/);
});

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

// ── Assign XP on older scenes ───────────────────────────────────────
// They were approved before choices were saved in the file, and work this way until Scene 10

/// A scene as makeScene gives it, but older
const makeOlderScene = (t, options) => makeScene(t, { ...options, isOlder: true });

/// The answer that picks the Guard from the menu with an older scene's NPCs: its place among the scene's characters
const MENU_GUARD = ['1'];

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
test('Assign XP reads the file, and counts in the cap record', async (t) =>
{
	const scene = await makeOlderScene(t, { answers: [['Alder']] });
	const { logs, debug, capped, store, status, click, assign } = scene;
	await click('scene.approve');
	assert.match(await assign(), /Guard => Alder/);
	assert.deepEqual(namesOf([...logs.values()][0]), ['Corin Vale (6)', 'Alder (5)', 'Innkeeper (NPC)', 'Scene', 'Log Your Rewards']);
	assert.deepEqual([gainOn(scene, 'Alder (5)'), alderUsed(store)], [[500, 500, 1500], [[time.getDayKey(), 1]]]);
	// Nothing goes to the old cap
	assert.deepEqual([capped, debug, status.records.size], [[], [], 0]);
	// Someone without a waiting NPC
	assert.match(await assign(CORIN), /do not have any pending NPCs/);
});

test('an NPC\'s exp only gets what is left of the cap', async (t) =>
{
	const scene = await makeOlderScene(t, { store: await usedToday(2.5, 'scene', TO_ALDER), answers: [['Alder']] });
	await scene.click('scene.approve');
	await scene.assign();
	assert.deepEqual(gainOn(scene, 'Alder (5)'), [250, 1500, 1500]);
});

// Together they earn 2 times the limit, and the first already got 1, so the second adds 1. The post shows both together
test('a second NPC given to the same character only adds its own exp', async (t) =>
{
	const scene = await makeOlderScene(t, { paysRpp: false, apart: true, answers: [MENU_GUARD, ['Alder'], ['Alder']] });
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
		const scene = await makeOlderScene(t, { paysRpp: false, apart: true, store, answers: [['Guard'], ['Alder'], ['Alder']] });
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
	const scene = await makeOlderScene(t, { paysRpp: false, answers: [['Guard'], ['Alder'], ['Alder']] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	assert.match(await scene.assign(), /Innkeeper => Alder/);
	assert.deepEqual([gainOn(scene, 'Alder (5)'), scene.debug, scene.status.records.size], [[500, 500, 1500], [], 0]);
});

// The day's other scene stays. Approving again then gives the same
test('Undo frees the cap that an NPC\'s exp used', async (t) =>
{
	const { award, store, click, assign } = await makeOlderScene(t, { store: await usedToday(0.5, 'scene', TO_ALDER), answers: [['Alder'], ['Alder']] });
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
	const { post, award, logs, store, status, debug, click, assign } = await makeOlderScene(t, { answers: ['npc', 'npc'] });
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
	const { award, status, click, assign } = await makeOlderScene(t, { breaks, paysRpp: false, answers: [MENU_GUARD, 'npc'] });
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
	const { award, debug, status, click, assign } = await makeOlderScene(t, { paysRpp: false, answers: [MENU_GUARD, 'npc', MENU_GUARD, 'npc'] });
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
			const { store, status, debug, click, assign } = await makeOlderScene(t, { answers });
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
	const { debug, store, status, click, assign } = await makeOlderScene(t, { breaks: { logEdit: 1 }, answers: [['Alder'], ['Alder']] });
	await click('scene.approve');
	assert.match(await assign(), /Something went wrong/);
	assert.match(await assign(), /cut off/);
	assert.deepEqual([alderUsed(store).length, debug.length, status.records.size], [1, 1, 1]);
	await click('scene.undo');
	assert.deepEqual([usage(store), status.records.size], [[], 0]);
});

// ── Assign XP ───────────────────────────────────────────────────────
// Each NPC gets one choice, which is saved in the file. Guard and Innkeeper are the first and second in the menu that asks which NPC it is

/// The choice in the file for an NPC, without the time. null while it waits, and undefined if there is none to make
const choiceFor = (award, name) =>
{
	const { reassign } = award.participants.find(p => p.char === name);
	if (!reassign)
		return reassign;
	const { at, ...choice } = reassign;
	return choice;
};

/// The names of the characters on the exp log post, without the fields below them
const namesOnLog = ({ logs }) => namesOf([...logs.values()][0]).slice(0, -2);

/// What was given for the Guard: the exp counted for each character, and the RPP that was noted
const givenForGuard = (store) =>
{
	const its = [...store.records.values()].flatMap(({ char, days }) => Object.values(days).flatMap(day => day.awards).filter(c => c.pid === `${ALDER}:Guard`).map(c => ({ ...c, char })));
	return { exp: its.filter(c => c.appliedMult > 0).map(c => c.char), rpp: its.reduce((sum, c) => sum + (c.rppPaid ?? 0), 0) };
};

/// A second character for Alder's player (addBrann)
const BRANN = { name: 'Brann', level: 3 };

/// The day the scenes here are closed
const today = () => time.getDayKey();

test('an NPC waits for its player when a scene is approved, and uses none of the cap', async (t) =>
{
	const { award, store, click } = await makeScene(t);
	const before = award();
	await click('scene.approve');
	// The Innkeeper gets RPP already, and Corin Vale and Zyx are no NPCs
	assert.deepEqual(award().participants.map(p => [p.char, p.reassign]), [['Corin Vale', undefined], ['Guard', null], ['Innkeeper', undefined], ['Zyx', undefined]]);
	assert.deepEqual([waitingNotes(store), alderUsed(store)], [['Guard'], []]);
	await click('scene.undo');
	assert.deepEqual([award(), waitingNotes(store), notedRpp(store)], [before, [], []]);
});

// Otherwise the first choice would change how the others look
test('the exp log post made from the file looks the same as the one that approving sent', async (t) =>
{
	for (const options of [{}, { paysRpp: false }, { store: await usedToday(2.5) }, { store: await usedToday(3) }])
	{
		const scene = await makeScene(t, options);
		writeNote('A note');
		await scene.click('scene.note');
		await scene.click('scene.approve');
		const [log] = scene.logs.values(), again = buildSceneLogPost(log, scene.award());
		// The builder adds empty details to an emoji, so only what a button does and says is compared
		const describe = (rows) => rows.flatMap(row => (row.toJSON?.() ?? row).components).map(({ custom_id: id, label, style, emoji }) => [id, label, style, emoji.name]);
		assert.deepEqual([again.embeds[0].toJSON(), describe(again.components)], [log.embeds[0].toJSON(), describe(log.components)]);
		t.mock.restoreAll();
	}
});

test('an NPC\'s exp goes to a character who wasn\'t in the scene, and the choice is saved', async (t) =>
{
	const scene = await makeScene(t, { answers: [['Alder']] });
	const { award, debug, logs, store, status, click, assign } = scene;
	await click('scene.approve');
	assert.equal(await assign(), `Guard → Alder (5) · 500 exp\n-# - [Updated](${[...logs.values()][0].url}) by <@${ALDER}>`);
	assert.deepEqual(choiceFor(award(), 'Guard'), { char: 'Alder', level: 5, mult: 1, xp: 500, cap: { prevMult: 0, appliedMult: 1 }, by: ALDER });
	assert.deepEqual([namesOnLog(scene), gainOn(scene, 'Alder (5)')], [['Corin Vale (6)', 'Alder (5)', 'Innkeeper (NPC)'], [500, 500, 1500]]);
	assert.deepEqual([alderUsed(store), waitingNotes(store), debug, status.records.size], [[[today(), 1]], [], [], 0]);

	// The one choice is used. Someone without an NPC never had one
	assert.match(await assign(), /already made/);
	assert.match(await assign(CORIN), /do not have any pending NPCs/);
	assert.deepEqual(alderUsed(store), [[today(), 1]]);
});

// The measure is the way it works for older scenes: the same field for Alder, and the same exp. Only the RPP for what is over the cap is new
test('a choice gives the same as on an older scene', async (t) =>
{
	const results = [];
	for (const isOlder of [true, false])
	{
		const scene = await makeScene(t, { isOlder, store: await usedToday(2.5, 'scene', TO_ALDER), answers: [['Alder']] });
		await scene.click('scene.approve');
		await scene.assign();
		const field = [...scene.logs.values()][0].embeds[0].toJSON().fields[1];
		results.push([field, alderUsed(scene.store)]);
		t.mock.restoreAll();
	}
	const [older, now] = results, overCap = `\n${config.emoji.rpp} \`500\` *for RP over the daily cap*`;
	assert.deepEqual(now, [{ ...older[0], value: older[0].value + overCap }, older[1]]);
	// Only 250 was left of the day
	assert.match(results[1][0].value, /Gain: `250`xp/);
});

// Edit makes the Guard Alder first. The Innkeeper wrote on another day, so together they earn 2, or on the same day, still only 1
for (const [apart, gain, mult] of [[true, [1000, 1000, 1500], 1], [false, [500, 500, 1500], 0]])
{
	test(`an NPC given to a character in the scene only adds the difference (${apart ? 'other day' : 'same day'})`, async (t) =>
	{
		const scene = await makeScene(t, { paysRpp: false, apart, answers: [['Guard'], ['Alder'], ['Alder']] });
		await scene.click('scene.edit');
		await scene.click('scene.approve');
		assert.match(await scene.assign(), /Innkeeper → Alder/);
		assert.equal(choiceFor(scene.award(), 'Innkeeper').mult, mult);
		// One field for both, which names the two they were played as
		assert.deepEqual([namesOnLog(scene), gainOn(scene, 'Alder (5)'), scene.debug], [['Corin Vale (6)', 'Alder (5)'], gain, []]);
		assert.match([...scene.logs.values()][0].embeds[0].toJSON().fields[1].value, /RP as `Guard`,`Innkeeper`/);
	});
}

test('a second NPC given to the same character only adds its own exp', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, apart: true, answers: [['0'], ['Alder'], ['Alder']] });
	await scene.click('scene.approve');
	await scene.assign();
	// The other one still waits
	assert.deepEqual([namesOnLog(scene), waitingNotes(scene.store)], [['Corin Vale (6)', 'Alder (5)', 'Innkeeper (NPC)'], ['Innkeeper']]);
	await scene.assign();
	assert.deepEqual([namesOnLog(scene), gainOn(scene, 'Alder (5)')], [['Corin Vale (6)', 'Alder (5)'], [1000, 1000, 1500]]);
	assert.deepEqual([alderUsed(scene.store), waitingNotes(scene.store)], [[[today(), 1], [today(), 1]], []]);
});

test('RPP for an NPC is paid once, uses none of the cap, and Undo takes it back', async (t) =>
{
	const scene = await makeScene(t, { answers: ['npc'] });
	const { post, award, store, click, assign } = scene;
	await click('scene.approve');
	const before = usage(store), buttons = buttonsOf(post);
	assert.match(await assign(), /Guard → 1000 RPP/);
	assert.deepEqual(choiceFor(award(), 'Guard'), { char: 'rpp', level: NPC, mult: 1, by: ALDER });
	assert.match([...scene.logs.values()][0].embeds[0].toJSON().fields[1].value, /`1000`/);
	assert.deepEqual([usage(store), waitingNotes(store), buttonsOf(post)], [before, [], buttons]);
	assert.deepEqual(notedRpp(store).toSorted(), [['Guard', GUARD_RPP], ['Innkeeper', INNKEEPER_RPP]]);
	assert.match(await assign(), /already made/);

	await click('scene.undo');
	assert.deepEqual([paidInFile(award()), notedRpp(store)], [[], []]);
	assert.equal(paid.reduce((sum, [, amount]) => sum + amount, 0), 0);
});

test('Undo frees the cap that an NPC\'s exp used, and nothing else', async (t) =>
{
	const { store, click, assign } = await makeScene(t, { store: await usedToday(0.5, 'scene', TO_ALDER), answers: [['Alder']] });
	const before = usage(store);
	await click('scene.approve');
	await assign();
	assert.equal(alderUsed(store).length, 2);
	await click('scene.undo');
	assert.deepEqual([usage(store), waitingNotes(store)], [before, []]);
});

// undefined stands for no answer. Alder is the only character, so Default would pick them
for (const answer of [undefined, 'cancel'])
{
	test(`an NPC keeps waiting after ${answer ?? 'no answer'}, and Default still picks the only character`, async (t) =>
	{
		const { award, logs, store, click, assign } = await makeScene(t, { answers: [answer, 'default'] });
		await click('scene.approve');
		const before = [award(), readLog([...logs.values()][0])];
		assert.match(await assign(), /Nothing was changed/);
		assert.deepEqual([award(), readLog([...logs.values()][0])], before);
		assert.deepEqual([waitingNotes(store), alderUsed(store)], [['Guard'], []]);
		assert.match(await assign(), /Guard → Alder/);
	});
}

test('nothing is given when no NPC is picked from the menu', async (t) =>
{
	const { store, click, assign } = await makeScene(t, { paysRpp: false, answers: [['null'], undefined] });
	await click('scene.approve');
	assert.match(await assign(), /Nothing was changed/);
	assert.match(await assign(), /Nothing was changed/);
	assert.deepEqual(waitingNotes(store), ['Guard', 'Innkeeper']);
});

// The question lists the characters, and its footer says what happens without an answer
test('only characters of levels 3 to 20 are offered, and without any there is only RPP', async (t) =>
{
	const { click, assign } = await makeScene(t);
	await click('scene.approve');
	const menus = [];
	const create = Prompt.createSelectRow;
	t.mock.method(Prompt, 'createSelectRow', (id, options, ...rest) => { menus.push(options.map(({ value }) => value)); return create(id, options.length ? options : [{ label: '-', value: '-' }], ...rest); });
	const levels = (...list) => list.map(level => ({ name: `Level ${level}`, level }));
	for (const [characters, offered] of [[levels(2, 3, 20, 21), ['Level 3', 'Level 20']], [levels(2), []]])
	{
		// The closest name is one who can't get it, so Default may not pick it
		t.mock.method(CharUtils, 'findClosestMatch', async () => ({ match: characters[0], matches: characters }));
		assert.match(await assign(), /Nothing was changed/);
		assert.deepEqual(menus.pop(), offered);
	}
	// A player whose characters were all removed. Default gives RPP
	t.mock.method(CharUtils, 'findClosestMatch', async () => null);
	t.mock.method(Prompt, 'collectAllInteractions', async () => 'default');
	assert.match(await assign(), /Guard → 1000 RPP/);
});

// Staff can choose for a player, and that is as final as the player's own choice. Another player can't
test('Staff can choose for a player', async (t) =>
{
	const { award, click, assign } = await makeScene(t, { answers: [['Alder']] });
	await click('scene.approve');
	assert.match(await assign(DM), /do not have any pending NPCs/);
	assert.match(await assign(DM, [config.role.Staff]), /Guard → Alder/);
	assert.equal(choiceFor(award(), 'Guard').by, DM);
	assert.match(await assign(), /already made/);
});

// The lock stands for a DM's click that is still being handled
for (const [what, meanwhile] of [['undone', (click) => click('scene.undo')], ['being changed', () => Mutex.lock(POST)],
	['undone and approved again', async (click) => { await click('scene.undo'); await click('scene.approve'); }]])
{
	for (const [reward, choice] of [['exp', ['Alder']], ['RPP', 'npc']])
	{
		test(`a choice of ${reward} gives nothing when the scene is ${what} meanwhile`, async (t) =>
		{
			const answers = [];
			const { award, store, debug, click, assign } = await makeScene(t, { answers });
			t.after(() => Mutex.unlock(POST));
			await click('scene.approve');
			answers.push(async () => { await meanwhile(click); return choice; });
			assert.match(await assign(), /nothing was given/);
			assert.deepEqual([alderUsed(store), choiceFor(award(), 'Guard')?.char, debug], [[], undefined, []]);
			assert.ok(!notedRpp(store).some(([char]) => char === 'Guard'));
		});
	}
}

// Without the file, nobody knows any more what the NPC earned
test('a player is told when the approval post was deleted', async (t) =>
{
	const breaks = {};
	const { debug, store, click, assign } = await makeScene(t, { breaks });
	await click('scene.approve');
	breaks.deleted = 1;
	// The bot still pays the RPP later, so it doesn't send them to a DM
	assert.match(await assign(), /was deleted[^]*still awarded automatically/);
	assert.deepEqual([debug, waitingNotes(store)], [[], ['Guard']]);
});

// ── Staff change or reset a choice ──────────────────────────────────────

/// Staff clicks Assign XP
const STAFF = [DM, [config.role.Staff]];

/// Give Alder's player a second character for this test
function addBrann(t)
{
	CHARACTERS[ALDER].push(BRANN);
	t.after(() => CHARACTERS[ALDER].pop());
}

/// What was really paid in all, without what the Innkeeper got on approval
const guardPaid = () => paid.reduce((sum, [, amount]) => sum + amount, 0) - (config.DEV ? 0 : INNKEEPER_RPP);

const CHANGES = [
	[['Alder'], ['Brann'], { exp: ['Brann'], rpp: 0 }], [['Alder'], 'npc', { exp: [], rpp: GUARD_RPP }], ['npc', ['Alder'], { exp: ['Alder'], rpp: 0 }],
	['npc', 'npc', { exp: [], rpp: GUARD_RPP }], [['Alder'], ['Alder'], { exp: ['Alder'], rpp: 0 }]];
for (const [first, second, expected] of CHANGES)
{
	test(`Staff can change a choice from ${first} to ${second}, and Undo takes all of it back`, async (t) =>
	{
		addBrann(t);
		const scene = await makeScene(t, { answers: [first, second] });
		const { award, store, status, click, assign } = scene;
		await click('scene.approve');
		await assign();
		assert.match(await assign(...STAFF), new RegExp(`Guard → .*\n-# - \\[Updated\\]\\(.*\\) by <@${DM}>`));
		assert.deepEqual([givenForGuard(store), waitingNotes(store), guardPaid()], [expected, [], config.DEV ? 0 : expected.rpp]);
		assert.deepEqual([choiceFor(award(), 'Guard').by, status.records.size], [DM, 0]);
		// The log shows only the new one
		const name = expected.rpp ? 'Guard (NPC)' : `${expected.exp[0]} (${expected.exp[0] === 'Brann' ? 3 : 5})`;
		assert.deepEqual(namesOnLog(scene), ['Corin Vale (6)', name, 'Innkeeper (NPC)']);
		// It is final for the player, who is told who chose
		assert.match(await assign(), new RegExp(`already made[^]*\\n-# - \\*Chosen by <@${DM}>\\*`));

		await click('scene.undo');
		assert.deepEqual([usage(store), notedRpp(store), waitingNotes(store), status.records.size], [[], [], [], 0]);
		assert.equal(paid.reduce((sum, [, amount]) => sum + amount, 0), 0);
	});

	// Saving the file fails: when the old choice is taken back (1), or when the new one is given (2). Changing the exp log post fails: after either
	for (const [what, nth] of [['edit', 1], ['edit', 2], ['logEdit', 1], ['logEdit', 2]])
	{
		for (const next of ['Staff try again', 'the scene is undone'])
		{
			test(`a change from ${first} to ${second} is cut off (${what} ${nth}), and ${next}`, async (t) =>
			{
				addBrann(t);
				const { award, logs, post, store, status, click, assign } = await makeScene(t, { answers: [first, second, second] });
				await click('scene.approve');
				await assign();
				const target = what === 'edit' ? post : [...logs.values()][0], original = target.edit;
				let count = 0;
				target.edit = async (view) => { if (++count === nth) throw new Error('Restarted'); return await original(view); };
				assert.match(await assign(...STAFF), /Something went wrong/);
				if (next === 'Staff try again')
				{
					await assign(...STAFF);
					assert.deepEqual([givenForGuard(store), waitingNotes(store), guardPaid()], [expected, [], config.DEV ? 0 : expected.rpp]);
				}
				await click('scene.undo');
				assert.deepEqual([award().status, usage(store), notedRpp(store), waitingNotes(store), status.records.size], ['pending', [], [], [], 0]);
				assert.equal(paid.reduce((sum, [, amount]) => sum + amount, 0), 0);
			});
		}
	}
}

// The notes of what was paid can be gone, but the file says it
test('Staff can change RPP to exp without the notes in the cap record', async (t) =>
{
	const { award, store, click, assign } = await makeScene(t, { answers: ['npc', ['Alder']] });
	await click('scene.approve');
	await assign();
	store.records.clear();
	assert.match(await assign(...STAFF), /Guard → Alder \(5\) · 500 exp/);
	assert.deepEqual([paidInFile(award()), guardPaid(), givenForGuard(store)], [[['Innkeeper', INNKEEPER_RPP]], 0, { exp: ['Alder'], rpp: 0 }]);
});

// Both wrote on the same day, so the Innkeeper added nothing for Alder while Alder had the Guard. Without the Guard, it is worth the full 1
test('taking an NPC away from a character works out the others of that character again', async (t) =>
{
	addBrann(t);
	const scene = await makeScene(t, { paysRpp: false, answers: [['0'], ['Alder'], ['Alder'], ['0'], ['Brann']] });
	await scene.click('scene.approve');
	await scene.assign();
	await scene.assign();
	assert.deepEqual([choiceFor(scene.award(), 'Innkeeper').xp, gainOn(scene, 'Alder (5)')], [0, [500, 500, 1500]]);
	assert.match(await scene.assign(...STAFF), /Guard → Brann \(3\) · 150 exp/);
	assert.deepEqual([choiceFor(scene.award(), 'Innkeeper').xp, gainOn(scene, 'Alder (5)'), gainOn(scene, 'Brann (3)')], [500, [500, 500, 1500], [150, 150, 450]]);
	assert.deepEqual(usage(scene.store).filter(([char]) => char !== 'Corin Vale').map(([char, , mult]) => [char, mult]).toSorted(), [['Alder', 1], ['Brann', 1]]);
});

// The cap belongs to the character who gets the exp, whoever it comes from. An NPC has no level, so no cap of its own. Each NPC is worth a full 1 here, and
// Alder can earn 3 a day (1500), of which another scene used 1.5
test('two NPCs given to one character share that character\'s one daily cap, also after Staff change one', async (t) =>
{
	addBrann(t);
	const scene = await makeScene(t, { paysRpp: false, apart: true, store: await usedToday(1.5, 'scene', TO_ALDER),
		answers: [['0'], ['Alder'], ['Alder'], ['0'], ['Brann'], ['0'], ['Alder']] });
	const { award, store, click, assign } = scene;
	const gains = () => ['Guard', 'Innkeeper'].map(name => choiceFor(award(), name).xp);
	const ofAlder = async () => (await createLedger({ store }).getCharCapUsed(ALDER, 'scene')).Alder;
	await click('scene.approve');
	await assign();
	await assign();
	// The second only gets the half that is left
	assert.deepEqual([gains(), gainOn(scene, 'Alder (5)'), await ofAlder()], [[500, 250], [750, 1500, 1500], 3]);
	// Brann has a cap of their own, at level 3. Alder has room for all of the Innkeeper now
	await assign(...STAFF);
	assert.deepEqual([gains(), gainOn(scene, 'Alder (5)'), gainOn(scene, 'Brann (3)'), await ofAlder()], [[150, 500], [500, 1250, 1500], [150, 150, 450], 2.5]);
	// Back to Alder, where it is the second one now
	await assign(...STAFF);
	assert.deepEqual([gains(), gainOn(scene, 'Alder (5)'), await ofAlder()], [[250, 500], [750, 1500, 1500], 3]);
	// The same again after Undo
	await click('scene.undo');
	assert.equal(await ofAlder(), 1.5);
	await click('scene.approve');
	assert.deepEqual([gains(), await ofAlder()], [[250, 500], 3]);
});

// Edit makes the Guard Alder, so Alder has exp of their own in the scene as well
test('a character\'s own exp and an NPC\'s share one daily cap', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, apart: true, store: await usedToday(1.5, 'scene', TO_ALDER), answers: [['Guard'], ['Alder'], ['Alder']] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	await scene.assign();
	assert.deepEqual([choiceFor(scene.award(), 'Innkeeper').xp, gainOn(scene, 'Alder (5)')], [250, [750, 1500, 1500]]);
});

for (const first of [['Alder'], 'npc'])
{
	test(`a reset takes back a choice of ${first}, and the player chooses from scratch`, async (t) =>
	{
		addBrann(t);
		const scene = await makeScene(t, { answers: [first, 'reset', undefined, ['Brann']] });
		const { award, logs, store, click, assign } = scene;
		// Everything that the choice can change
		const read = () => [award(), waitingNotes(store), usage(store), notedRpp(store).filter(([, amount]) => amount > 0), guardPaid(), [...logs.values()][0].embeds[0].toJSON()];
		await click('scene.approve');
		const before = read();
		await assign();
		assert.match(await assign(...STAFF), new RegExp(`^Reset\\.[^]*Guard <@${ALDER}> · \\*Pending\\*\n-# - \\[Updated\\]\\(.*\\) by <@${DM}>`));
		assert.deepEqual(read(), before);
		// No answer doesn't use up the new turn
		assert.match(await assign(), /Nothing was changed/);
		assert.match(await assign(), /Guard → Brann/);
		assert.deepEqual([givenForGuard(store), guardPaid()], [{ exp: ['Brann'], rpp: 0 }, 0]);
		assert.match(await assign(), /already made/);
	});
}

// Only Staff, and only for a choice that was made and isn't reset already
test('the question offers Reset only to Staff, and shows what was chosen', async (t) =>
{
	const { click, assign } = await makeScene(t, { answers: [undefined, undefined, ['Alder'], 'reset', undefined, undefined] });
	await click('scene.approve');
	const asked = [], create = Prompt.createButtonRow;
	t.mock.method(Prompt, 'createButtonRow', (buttons) => { asked.push(buttons.map(button => button.custom_id)); return create(buttons); });
	const hasReset = async (...who) => { asked.length = 0; await assign(...who); return asked.flat().includes('reset'); };
	assert.deepEqual([await hasReset(), await hasReset(...STAFF), await hasReset(), await hasReset(...STAFF), await hasReset(...STAFF), await hasReset()],
		[false, false, false, true, false, false]);
});

// ── Choices after Undo ──────────────────────────────────────────────────

test('approving again after Undo gives the same choices again, and the player\'s turn stays used', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, apart: true, store: await usedToday(1.5, 'scene', TO_ALDER), answers: [['1'], ['Alder'], ['Alder']] });
	const { award, logs, store, click, assign } = scene;
	await click('scene.approve');
	await assign();
	await assign();
	const read = () => [award().participants.map(({ char, reassign, cap }) => [char, reassign, cap]), usage(store).toSorted(), [...logs.values()][0].embeds[0].toJSON().fields.slice(0, -1)];
	const before = read();
	await click('scene.undo');
	// The file says what was chosen, but nothing is given any more
	assert.deepEqual(Object.keys(choiceFor(award(), 'Guard')), ['char', 'level', 'by']);
	assert.deepEqual(usage(store).length, 1);
	await click('scene.approve');
	assert.deepEqual(read(), before);
	assert.match(await assign(), /already made/);
});

test('RPP that was chosen is paid again after Undo, also when that approval is cut off', async (t) =>
{
	for (const what of ['log', 'edit'])
	{
		const breaks = {};
		const scene = await makeScene(t, { breaks, answers: ['npc'] });
		await scene.click('scene.approve');
		await scene.assign();
		await scene.click('scene.undo');
		breaks[what] = 1;
		assert.match(await scene.click('scene.approve'), /Something went wrong/);
		await scene.click('scene.approve');
		assert.deepEqual([paidInFile(scene.award()).toSorted(), waitingNotes(scene.store), guardPaid()], [[['Guard', GUARD_RPP], ['Innkeeper', INNKEEPER_RPP]], [], config.DEV ? 0 : GUARD_RPP]);
		assert.match([...scene.logs.values()][0].embeds[0].toJSON().fields[1].value, /`1000`/);
		t.mock.restoreAll();
	}
});

// Edit makes every entry again. Zyx is skipped, so that edit doesn't touch the Guard. Making the Guard Alder does
for (const [answers, kept] of [[[['Corin Vale'], ['Brann']], true], [[['Guard'], ['Alder']], false]])
{
	test(`Edit after Undo ${kept ? 'keeps the choice of an NPC that it didn\'t change' : 'drops the choice of the NPC that it changed'}`, async (t) =>
	{
		const { award, store, click, assign } = await makeScene(t, { answers: [['Alder'], ...answers] });
		await click('scene.approve');
		await assign();
		await click('scene.undo');
		await click('scene.edit');
		assert.equal(award().participants.some(p => p.reassign), kept);
		await click('scene.approve');
		assert.deepEqual([alderUsed(store), waitingNotes(store)], [[[today(), 1]], []]);
	});
}

// The post lists who the exp goes to once it is approved again. It says so only while the scene waits
for (const [first, line] of [[['Alder'], 'Assigned: `Alder (5)`'], ['npc', 'Assigned: `RPP`']])
{
	test(`a scene that waits again shows "${line}" until it is decided`, async (t) =>
	{
		const { post, click, assign } = await makeScene(t, { answers: [first, ['Corin Vale'], ['Brann']] });
		const shown = () => post.embeds[0].fields.filter(field => field.value.includes('Assigned:')).map(field => [field.name, field.value.split('\n').at(-1)]);
		// A note may say the same words, and is never touched
		writeNote('Mine\nAssigned: nobody');
		await click('scene.note');
		const noted = [['📝 Note', 'Assigned: nobody']], both = [['Guard (NPC)', line], ...noted];
		await click('scene.approve');
		await assign();
		assert.deepEqual(shown(), noted);
		await click('scene.undo');
		assert.deepEqual(shown(), both);
		// Editing someone else keeps it, once
		await click('scene.edit');
		assert.deepEqual(shown(), both);
		await click('scene.approve');
		assert.deepEqual(shown(), noted);
		await click('scene.undo');
		assert.deepEqual(shown(), both);
	});
}

for (const answer of ['npc', 'reset'])
{
	test(`Edit forgets who an NPC's exp was assigned to after ${answer}`, async (t) =>
	{
		const { post, award, store, click, assign } = await makeScene(t, { answers: [['Alder'], ['Guard'], answer] });
		const before = award();
		await click('scene.approve');
		await assign();
		await click('scene.undo');
		assert.match(await click('scene.edit'), answer === 'reset' ? /\nReset: Guard \(NPC\)\n/ : /\nGuard \(NPC\)\n/);
		assert.deepEqual(award(), before);
		assert.ok(!post.embeds[0].fields.some(field => field.value.includes('Assigned:')));
		await click('scene.approve');
		assert.deepEqual([alderUsed(store), waitingNotes(store)], [[], ['Guard']]);
	});
}

// Reset needs no more than this. What an entry still has itself isn't saved twice
test('the file keeps only what an edit changed, and apart only what a merge added up', async (t) =>
{
	const { award, click } = await makeScene(t, { answers: [['Corin Vale'], ['Brann'], ['Innkeeper'], ['Alder'], ['Guard'], ['Alder']] });
	const [, guard, innkeeper] = award().participants, find = (name) => award().participants.find(p => p.char === name);
	await click('scene.edit');
	assert.deepEqual(find('Brann').original, [{ char: 'Corin Vale', level: 6 }]);
	await click('scene.edit');
	assert.deepEqual(find('Alder').original, [{ char: 'Innkeeper', level: NPC, takesRpp: true }]);
	await click('scene.edit');
	assert.deepEqual(find('Alder').original.toSorted((a, b) => (a.char < b.char ? -1 : 1)), [
		{ names: guard.names, rp: guard.rp, char: 'Guard', level: NPC }, { names: innkeeper.names, rp: innkeeper.rp, char: 'Innkeeper', level: NPC, takesRpp: true }]);
});

/// What the file says was written under each name of a character: [name, posts, length, dates]. undefined if it has no parts
const partsOf = (award, name) => award.participants.find(p => p.char === name).parts?.map(({ names, rp }) => [names.join('+'), rp.posts, rp.length, rp.dates]);

/// Everyone's parts must add up to what the file says they wrote, under the same names
function checkParts({ participants })
{
	for (const { names, rp, parts } of participants.filter(p => p.parts))
	{
		const sum = (key) => parts.reduce((total, part) => total + part.rp[key], 0);
		assert.deepEqual([parts.flatMap(part => part.names), sum('posts'), sum('length')], [names, rp.posts, rp.length]);
		assert.deepEqual([...new Set(parts.flatMap(part => part.rp.dates))].toSorted(), rp.dates.toSorted());
	}
}

// Corin Vale posted as Corin on one day and as Corin Vale on the next. Merging adds that up, so it has to be kept apart as well
test('the file keeps what was written under each name, from closing on and through edits', async (t) =>
{
	const { award, click } = await makeScene(t, { answers: ['Guard', 'Innkeeper', 'Innkeeper', 'Alder', 'Alder', 'Reset', 'Corin Vale', 'Brann'] });
	const corin = [['Corin', 10, 10000, ['01.01.2026']], ['Corin Vale', 10, 10000, ['02.01.2026']]];
	const npcs = [['Guard', 10, 10000, ['01.01.2026']], ['Innkeeper', 10, 10000, ['01.01.2026']]];
	assert.deepEqual([partsOf(award(), 'Corin Vale'), partsOf(award(), 'Guard')], [corin, undefined]);

	// Merged, then given to someone else. Someone who isn't edited keeps theirs
	for (const name of ['Innkeeper', 'Alder'])
	{
		await click('scene.edit');
		assert.deepEqual([partsOf(award(), name).toSorted(), partsOf(award(), 'Corin Vale')], [npcs, corin]);
		checkParts(award());
	}
	// Reset splits them again
	await click('scene.edit');
	assert.deepEqual([partsOf(award(), 'Guard'), partsOf(award(), 'Innkeeper')], [undefined, undefined]);
	await click('scene.edit');
	assert.deepEqual(partsOf(award(), 'Brann'), corin);
	checkParts(award());
});

// Corin and Corin Vale were merged at closing, and Edit merges Brann into that. Reset must only undo the edit
test('Reset keeps apart what was already merged when the scene was closed', async (t) =>
{
	changeScene(t, { Brann: { user: CORIN, match: { name: 'Brann', level: 3, rating: 1 } } });
	const { award, click } = await makeScene(t, { answers: ['Brann', 'Corin Vale', 'Corin Vale', 'Reset'] });
	const before = partsOf(award(), 'Corin Vale');
	await click('scene.edit');
	assert.deepEqual(partsOf(award(), 'Corin Vale').map(([name]) => name).toSorted(), ['Brann', 'Corin', 'Corin Vale']);
	checkParts(award());
	await click('scene.edit');
	assert.deepEqual([partsOf(award(), 'Corin Vale'), partsOf(award(), 'Brann')], [before, undefined]);
});

// The exp depends on the number of days, which is counted from the dates. Older files have it saved, and a later version may leave it out
test('a scene gives the same with and without the number of days in its file', async (t) =>
{
	const results = [];
	for (const isSaved of [true, false])
	{
		const { post, award, removeDays, debug, click } = await makeScene(t, { apart: true, answers: ['Innkeeper', 'Guard', 'Guard', 'Reset', 'Guard', 'Alder'] });
		assert.ok(award().participants.every(p => p.rp.days === p.rp.dates.length));
		if (!isSaved)
			removeDays();
		const steps = [];
		for (const button of ['scene.edit', 'scene.edit', 'scene.edit', 'scene.approve', 'scene.undo', 'scene.approve'])
		{
			await click(button);
			steps.push([everyone(award()), post.embeds[0].fields.slice(0, 3).map(({ name, value }) => [name, value]), given(award())]);
		}
		assert.deepEqual(debug, []);
		results.push(steps);
		t.mock.restoreAll();
	}
	assert.deepEqual(results[1], results[0]);
});

// A scene that was closed before the file kept this. What was merged by then stays one part
test('a file without parts can still be edited, reset and approved', async (t) =>
{
	changeScene(t, { Brann: { user: CORIN, match: { name: 'Brann', level: 3, rating: 1 } } });
	const { award, removeParts, debug, click } = await makeScene(t, { answers: ['Brann', 'Corin Vale', 'Corin Vale', 'Reset'] });
	removeParts();
	const before = award();
	await click('scene.edit');
	assert.deepEqual(partsOf(award(), 'Corin Vale').map(([name]) => name).toSorted(), ['Brann', 'Corin+Corin Vale']);
	checkParts(award());
	await click('scene.edit');
	assert.deepEqual(award(), before);
	await click('scene.approve');
	assert.deepEqual([award().status, debug], ['approved', []]);
});

// Each list of edits is: who is picked, and what they become. Reset then gives back the file and the characters on the post as they were at the start
for (const [what, edits, picked, told] of [
	['another character', [['Corin Vale', ['Brann']]], 'Brann', 'Brann → Corin Vale (6)'],
	['several edits', [['Corin Vale', ['Brann']], ['Brann', 'npc'], ['Corin', 'skip']], 'Corin', 'Corin → Corin Vale (6)'],
	['a skip', [['Guard', 'skip']], 'Guard', 'Guard (NPC)'],
	['another character for an NPC that gets RPP', [['Innkeeper', ['Alder']]], 'Alder', 'Alder → Innkeeper (NPC)'],
	['a merge', [['Guard', ['Innkeeper']]], 'Innkeeper', 'Innkeeper → Guard (NPC), Innkeeper (NPC)'],
	['a merge into the first one', [['Innkeeper', ['Guard']]], 'Guard', 'Guard → Guard (NPC), Innkeeper (NPC)'],
	['a merge that was edited again', [['Guard', ['Innkeeper']], ['Innkeeper', ['Alder']]], 'Alder', 'Alder → Guard (NPC), Innkeeper (NPC)']])
{
	test(`Reset in Edit undoes ${what}`, async (t) =>
	{
		const { post, award, click } = await makeScene(t, { answers: [...edits, [picked, 'reset']].flatMap(([who, answer]) => [[who], answer]) });
		// Which of two NPCs comes first doesn't matter
		const read = () => [award().participants.toSorted((a, b) => (a.char < b.char ? -1 : 1)), namesOf(post).toSorted()];
		const before = read();
		for (const _ of edits)
			await click('scene.edit');
		assert.notDeepEqual(read(), before);
		assert.ok((await click('scene.edit')).includes(`\nReset: ${told}\n`));
		assert.deepEqual(read(), before);
	});
}

// An entry that was put back by hand is as it was at the start, so there is nothing to undo
test('Edit offers Reset beside Skip, only for an entry that was edited', async (t) =>
{
	const { menus, click } = await makeScene(t, { answers: [['Corin Vale'], ['Brann'], ['Brann'], ['Corin Vale'], ['Corin Vale'], 'cancel'] });
	for (let i = 0; i < 3; i++)
		await click('scene.edit');
	const characters = ['Corin Vale (6)', 'Brann (3)', 'Default', 'NPC', 'Skip', 'Cancel', 'Split Merged', 'Change Player'];
	assert.deepEqual([1, 3, 5].map(i => menus[i].options.map(({ label }) => label)),
		[characters, [...characters, 'Reset'], characters]);
	assert.deepEqual(menus[3].rows, [['Default', 'NPC', 'Skip', 'Cancel'], ['Split Merged', 'Change Player', 'Reset']]);
	assert.deepEqual([1, 3, 5].map(i => menus[i].text.includes('`Reset` Undo all edits')), [false, true, false]);
});

// ── Splitting merged names ──────────────────────────────────────────────

/// Everyone in the file, and the names on the post, without the order in which names and characters were merged
const readSorted = ({ award, post }) => [namesOf(post).toSorted(), award().participants.map(({ names, parts, original, rp, ...p }) => ({ ...p,
	names: names.toSorted(), parts: parts?.toSorted((a, b) => (a.names[0] < b.names[0] ? -1 : 1)), rp: { ...rp, dates: rp.dates.toSorted() },
	original: original?.map(({ names, rp, ...one }) => ({ ...one, names: names?.toSorted(), rp: rp && { ...rp, dates: rp.dates.toSorted() } })).toSorted((a, b) => (a.char < b.char ? -1 : 1)) }))
	.toSorted((a, b) => (a.char < b.char ? -1 : 1))];

/// One entry of the file, by its character
const entryOf = ({ award }, name) => award().participants.find(p => p.char === name);

/// Brann takes part under his own name, so Edit can merge him into Corin Vale, who was merged from two names when the scene was closed
const addBrannToScene = (t) => changeScene(t, { Brann: { user: CORIN, match: { name: 'Brann', level: 3, rating: 1 } } });

// Corin Vale posted as Corin on one day and as Corin Vale on the next, and the bot merged them. Each half must earn what it would have earned alone
test('Split Merged gives one name of an entry to another character, with its own roleplay', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Corin Vale', 'Split Merged', 'Corin', 'Brann'] });
	const { award, post, menus, click } = scene, whole = entryOf(scene, 'Corin Vale');
	const [corin, corinVale] = whole.parts;
	assert.equal(await click('scene.edit'), `**Edit Complete**\nSplit from Corin Vale: Corin → Brann (3)\n-# - [Updated](${post.url}) by <@${DM}>`);

	const kept = entryOf(scene, 'Corin Vale'), taken = entryOf(scene, 'Brann');
	assert.deepEqual([kept.names, kept.level, kept.rp], [['Corin Vale'], 6, { ...corinVale.rp, days: 1 }]);
	assert.deepEqual([taken.names, taken.level, taken.rp], [['Corin'], 3, { ...corin.rp, days: 1 }]);
	assert.deepEqual([kept.parts, taken.parts, kept.original, taken.original], [undefined, undefined, undefined, [{ char: 'Corin Vale', level: 6 }]]);
	// Guard wrote as much as each half, on one day
	assert.deepEqual([kept.mult, taken.mult], [entryOf(scene, 'Guard').mult, entryOf(scene, 'Guard').mult]);
	assert.ok(kept.reward.xp.calc > 0 && kept.reward.xp.calc < whole.reward.xp.calc && taken.reward.xp.calc > 0);
	assert.equal(post.embeds[0].fields.filter(({ name }) => /Corin Vale|Brann/.test(name)).length, 2);

	// The name that the entry goes by stays, so it isn't in the menu. Who it was taken from isn't either
	assert.deepEqual(menus[2].options.map(({ label, description }) => [label, description]), [['Corin', '10 posts, 10000 letters'], ['Cancel', menus[2].options[1].description]]);
	assert.deepEqual(menus[3].options.map(({ label }) => label), ['Brann (3)', 'NPC', 'Skip', 'Cancel']);
	// Which name is a menu with Cancel in it, and the last question has the buttons that fit there
	assert.deepEqual([menus[2].rows, menus[3].rows], [[], [['NPC', 'Skip', 'Cancel']]]);
	assert.equal(award().participants.length, 5);
});

test('Split Merged is only offered for an entry with several names that are kept apart', async (t) =>
{
	const { menus, removeParts, click } = await makeScene(t, { answers: ['Guard', 'cancel', 'Corin Vale', 'cancel', 'Corin Vale', 'cancel'] });
	const isOffered = (menu) => menu.options.some(({ label }) => label === 'Split Merged');
	await click('scene.edit');
	await click('scene.edit');
	removeParts();
	await click('scene.edit');
	assert.deepEqual([menus[1], menus[3], menus[5]].map(isOffered), [false, true, false]);
});

// Each way of splitting is what the name becomes. The other half stays Corin Vale, so resetting the name merges them again
for (const [to, picked] of [['Brann', 'Brann'], ['NPC', 'Corin (NPC)'], ['Skip', 'Corin (Skip)']])
{
	test(`Reset puts a name that was split off as ${to} back`, async (t) =>
	{
		const scene = await makeScene(t, { answers: ['Corin Vale', 'Split Merged', 'Corin', to, picked, 'Reset'] });
		const before = readSorted(scene);
		await scene.click('scene.edit');
		assert.notDeepEqual(readSorted(scene), before);
		assert.match(await scene.click('scene.edit'), /\nReset: .*Corin Vale \(6\)\n/);
		assert.deepEqual(readSorted(scene), before);
	});
}

// Both halves are someone else now. Each is reset on its own, in either order, and they only merge once both are Corin Vale again
for (const order of [['Corin (Skip)', 'Corin Vale (Skip)'], ['Corin Vale (Skip)', 'Corin (Skip)']])
{
	test(`each half of a split can be reset on its own: first ${order[0]}`, async (t) =>
	{
		const scene = await makeScene(t, { answers: ['Corin Vale', 'Split Merged', 'Corin', 'Skip', 'Corin Vale', 'Skip', ...order.flatMap(name => [name, 'Reset'])] });
		const before = readSorted(scene);
		for (let i = 0; i < 4; i++)
			await scene.click('scene.edit');
		assert.deepEqual(readSorted(scene), before);
	});
}

test('picking the character by hand merges a split again, as before', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Corin Vale', 'Split Merged', 'Corin', 'Brann', 'Brann', 'Corin Vale'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

test('Split Merged takes out again what Edit merged', async (t) =>
{
	addBrannToScene(t);
	const scene = await makeScene(t, { answers: ['Brann', 'Corin Vale', 'Corin Vale', 'Split Merged', 'Brann', 'Brann'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

// The entry then has two merges in it: the bot's (Corin and Corin Vale), and Edit's (Brann). Taking Corin out goes through the bot's
test('a split of an entry that was merged twice can be reset, in both halves', async (t) =>
{
	addBrannToScene(t);
	const scene = await makeScene(t, { answers: ['Brann', 'Corin Vale', 'Corin Vale', 'Split Merged', 'Corin', 'NPC', 'Corin Vale', 'Reset', 'Corin (NPC)', 'Reset'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual([entryOf(scene, 'Corin Vale').names.toSorted(), entryOf(scene, 'Corin').original], [['Brann', 'Corin Vale'], [{ char: 'Corin Vale', level: 6 }]]);
	checkParts(scene.award());
	await scene.click('scene.edit');
	assert.deepEqual([entryOf(scene, 'Corin Vale').names, entryOf(scene, 'Brann').names], [['Corin Vale'], ['Brann']]);
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

// Merged by hand from a file without parts, Corin and Corin Vale can't be told apart any more
test('names that were merged before the file kept them apart are split off as one', async (t) =>
{
	addBrannToScene(t);
	const scene = await makeScene(t, { answers: ['Corin Vale', 'Brann', 'Brann', 'Split Merged', 'Corin, Corin Vale', 'Corin Vale'] });
	scene.removeParts();
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

// The choice was for the exp of both names together
test('Split Merged forgets who the exp of the entry was assigned to', async (t) =>
{
	const scene = await makeScene(t, { paysRpp: false, answers: ['Guard', 'Innkeeper', ['Alder'], 'Innkeeper', 'Split Merged', 'Guard', 'NPC'] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	await scene.assign();
	await scene.click('scene.undo');
	assert.equal(entryOf(scene, 'Innkeeper').reassign.char, 'Alder');
	await scene.click('scene.edit');
	assert.deepEqual(['Guard', 'Innkeeper'].map(name => entryOf(scene, name).reassign), [undefined, undefined]);
	// Both wait for a choice of their own
	await scene.click('scene.approve');
	assert.deepEqual(waitingNotes(scene.store).toSorted(), ['Guard', 'Innkeeper']);
});

test('a split scene is approved, undone and approved again like any other', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Corin Vale', 'Split Merged', 'Corin', 'Brann'] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	const first = given(scene.award()), used = usage(scene.store);
	assert.ok(['Corin Vale', 'Brann'].every(name => first.some(([char, xp]) => char === name && xp > 0) && used.some(([char]) => char === name)));
	await scene.click('scene.undo');
	assert.deepEqual(usage(scene.store), []);
	await scene.click('scene.approve');
	assert.deepEqual([given(scene.award()), usage(scene.store), scene.debug], [first, used, []]);
});

test('Split Merged changes nothing when it is cancelled or not answered', async (t) =>
{
	for (const answers of [['Corin Vale', 'Split Merged', 'cancel'], ['Corin Vale', 'Split Merged'], ['Corin Vale', 'Split Merged', 'Corin', 'cancel'], ['Corin Vale', 'Split Merged', 'Corin']])
	{
		const { award, click } = await makeScene(t, { answers });
		const before = award();
		assert.match(await click('scene.edit'), /Nothing was changed/);
		assert.deepEqual(award(), before);
		t.mock.restoreAll();
	}
});

// A skipped Corin Vale has the same name as the character, so the one that is picked merges with it. The post must then say what the DM picked
test('merging into a character that was skipped gives the level that was picked', async (t) =>
{
	addBrannToScene(t);
	const scene = await makeScene(t, { answers: ['Corin Vale', 'Skip', 'Brann', 'Skip', 'Brann', 'Corin Vale'] });
	for (let i = 0; i < 3; i++)
		await scene.click('scene.edit');
	assert.equal(entryOf(scene, 'Corin Vale').level, 6);
});

// ── Changing the player ─────────────────────────────────────────────────

/// Someone whose player nobody knows, as when a scene closes by itself: there is nobody to ask
const addStranger = (t) => changeScene(t, { Stranger: { user: null } });

test('Change Player gives an entry with an unknown player to someone, who then gets the exp', async (t) =>
{
	addStranger(t);
	const scene = await makeScene(t, { answers: ['Stranger', 'Change Player', CORIN, 'Brann'] });
	const { post, menus, click } = scene;
	assert.deepEqual([entryOf(scene, 'Stranger').user, entryOf(scene, 'Stranger').level], ['Unknown', SKIP]);
	assert.equal(await click('scene.edit'), `**Edit Complete**\nStranger → Brann (3), played by <@${CORIN}> instead of an unknown player\n-# - [Updated](${post.url}) by <@${DM}>`);

	// An unknown player has no characters, and can't have an NPC
	assert.deepEqual(menus[1].options.map(({ label }) => label), ['Skip', 'Cancel', 'Change Player']);
	assert.deepEqual([menus[1].rows, menus[3].rows], [[['Skip', 'Cancel'], ['Change Player']], [['NPC', 'Skip', 'Cancel']]]);
	assert.match(menus[2].text, /^Who played `Stranger`\?/);
	assert.deepEqual(menus[3].options.map(({ label }) => label), ['Corin Vale (6)', 'Brann (3)', 'NPC', 'Skip', 'Cancel']);

	const brann = entryOf(scene, 'Brann');
	assert.deepEqual([brann.user, brann.names, brann.original], [CORIN, ['Stranger'], [{ user: 'Unknown', char: 'Stranger', level: SKIP }]]);
	assert.ok(post.embeds[0].fields.find(({ name }) => name === 'Brann (3)').value.includes(`<@${CORIN}>`));
	await click('scene.approve');
	assert.ok(entryOf(scene, 'Brann').reward.xp.applied > 0);
	assert.ok(usage(scene.store).some(([char]) => char === 'Brann'));
	await click('scene.undo');
	assert.deepEqual(usage(scene.store), []);
});

// What the entry becomes for the new player, and what Reset says. Guard was played by Alder's player
for (const [to, picked, told] of [
	['Brann', 'Brann', `Brann → Guard (NPC), played by <@${ALDER}> instead of <@${CORIN}>`],
	['NPC', 'Guard (NPC)', `Guard (NPC), played by <@${ALDER}> instead of <@${CORIN}>`],
	['Skip', 'Guard (Skip)', `Guard (NPC), played by <@${ALDER}> instead of <@${CORIN}>`],
	['Corin Vale', 'Corin Vale', `Corin Vale → Corin Vale (6), Guard (NPC), played by <@${ALDER}> instead of <@${CORIN}>`]])
{
	test(`Reset gives an entry back to its first player after Change Player to ${to}`, async (t) =>
	{
		const scene = await makeScene(t, { answers: ['Guard', 'Change Player', CORIN, to, picked, 'Reset'] });
		const before = readSorted(scene);
		await scene.click('scene.edit');
		assert.deepEqual(scene.award().participants.filter(p => p.user === ALDER).map(p => p.names).flat().includes('Guard'), false);
		checkParts(scene.award());
		assert.ok((await scene.click('scene.edit')).includes(`\nReset: ${told}\n`));
		assert.deepEqual(readSorted(scene), before);
	});
}

test('Reset gives back the first player, also after several changes', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Guard', 'Change Player', CORIN, 'NPC', 'Guard', 'Change Player', DM, 'Skip', 'Guard', 'Reset'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual([entryOf(scene, 'Guard').user, entryOf(scene, 'Guard').original], [DM, [{ user: ALDER, char: 'Guard', level: NPC }]]);
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

test('an entry that is given back to its first player by hand has nothing to reset', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Guard', 'Change Player', CORIN, 'NPC', 'Guard', 'Change Player', ALDER, 'NPC'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

// Guard, from another player, was merged into Corin Vale. Split Merged takes him out, but he then belongs to Corin Vale's player until he is reset
test('a name from another player can be split off, and Reset gives it back to that player', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Guard', 'Change Player', CORIN, 'Corin Vale', 'Corin Vale', 'Split Merged', 'Guard', 'Brann', 'Brann', 'Reset'] });
	const before = readSorted(scene);
	await scene.click('scene.edit');
	await scene.click('scene.edit');
	assert.deepEqual([entryOf(scene, 'Brann').user, entryOf(scene, 'Brann').original, entryOf(scene, 'Corin Vale').original], [CORIN, [{ user: ALDER, char: 'Guard', level: NPC }], undefined]);
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), before);
});

// Innkeeper gets RPP because the scene was closed without a character for their player. That must not go along to someone who has characters
test('whether an NPC gets RPP without a choice depends on the new player', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Innkeeper', 'Change Player', CORIN, 'NPC', 'Innkeeper', 'Change Player', DM, 'NPC'] });
	assert.equal(entryOf(scene, 'Innkeeper').reward.rpp.calc, INNKEEPER_RPP);
	await scene.click('scene.edit');
	assert.equal(entryOf(scene, 'Innkeeper').reward.rpp.calc, 0);
	// The DM has no characters in CHARACTERS
	await scene.click('scene.edit');
	assert.equal(entryOf(scene, 'Innkeeper').reward.rpp.calc, INNKEEPER_RPP);
});

// The entry is then the same as one from a scene that closed by itself
test('Unknown makes a player unknown in DEV, and does nothing on the live bot', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Guard', 'Guard', 'Change Player', CORIN, 'Brann', 'Brann', 'Reset'] });
	const before = scene.award(), reply = await scene.click('scene.unknown');
	if (!config.DEV)
		return assert.deepEqual([reply, scene.award()], [null, before]);

	assert.match(reply, new RegExp(`Guard \\(Skip\\), played by an unknown player instead of <@${ALDER}>`));
	const guard = entryOf(scene, 'Guard'), unknown = readSorted(scene);
	assert.deepEqual([guard.user, guard.level, guard.original, guard.reward.xp.calc], ['Unknown', SKIP, undefined, 0]);
	const isWarned = () => scene.post.embeds[0].fields.some(field => field.value.includes('⚠️ Unknown player'));
	assert.ok(isWarned());
	assert.equal(scene.award().participants.length, before.participants.length);
	// Change Player works on it, and Reset makes it unknown again
	await scene.click('scene.edit');
	assert.equal(entryOf(scene, 'Brann').user, CORIN);
	assert.ok(!isWarned(), 'The player is known now');
	await scene.click('scene.edit');
	assert.deepEqual(readSorted(scene), unknown);
	assert.ok(isWarned());
});

test('Change Player asks again after a bot was picked', async (t) =>
{
	const scene = await makeScene(t, { answers: ['Guard', 'Change Player', BOT, CORIN, 'Brann'] });
	assert.match(await scene.click('scene.edit'), /Guard → Brann/);
	assert.ok(!scene.menus[2].text.includes('bot') && scene.menus[3].text.includes('A bot can\'t be a player'));
	assert.equal(entryOf(scene, 'Brann').user, CORIN);
});

test('Change Player changes nothing when it is cancelled or not answered', async (t) =>
{
	for (const answers of [['Guard', 'Change Player', 'cancel'], ['Guard', 'Change Player'], ['Guard', 'Change Player', CORIN, 'cancel'], ['Guard', 'Change Player', CORIN]])
	{
		const { award, click } = await makeScene(t, { answers });
		const before = award();
		assert.match(await click('scene.edit'), /Nothing was changed/);
		assert.deepEqual(award(), before);
		t.mock.restoreAll();
	}
});

// The old player chose, so the new one has to choose for themselves
test('Change Player forgets who the exp was assigned to, and the new player can choose', async (t) =>
{
	const scene = await makeScene(t, { answers: [['Alder'], 'Guard', 'Change Player', CORIN, 'NPC', ['Brann']] });
	await scene.click('scene.approve');
	await scene.assign();
	await scene.click('scene.undo');
	assert.equal(entryOf(scene, 'Guard').reassign.char, 'Alder');
	await scene.click('scene.edit');
	assert.equal(entryOf(scene, 'Guard').reassign, undefined);
	await scene.click('scene.approve');
	assert.match(await scene.assign(CORIN), /Guard → Brann/);
	assert.deepEqual([entryOf(scene, 'Guard').user, entryOf(scene, 'Guard').reassign.char], [CORIN, 'Brann']);
});

// ── Finding the NPC of a player ─────────────────────────────────────────

/// Change who is in SCENE for one test. @changes: { name: entry }. An entry replaces the one with that name
function changeScene(t, changes)
{
	const before = { ...SCENE };
	Object.assign(SCENE, changes);
	t.after(() =>
	{
		for (const name of Object.keys(SCENE))
			delete SCENE[name];
		Object.assign(SCENE, before);
	});
}

// There is no character to choose, but a merge must still be undone
test('Reset in Edit undoes a merge for a player without characters', async (t) =>
{
	changeScene(t, {});
	delete SCENE.Zyx;
	const { award, click } = await makeScene(t, { answers: [['Guard'], ['Innkeeper'], ['Innkeeper'], 'reset'] });
	t.mock.method(CharUtils, 'findClosestMatch', async () => null);
	const names = () => award().participants.map(p => p.char).toSorted();
	await click('scene.edit');
	assert.deepEqual(names(), ['Corin Vale', 'Innkeeper']);
	await click('scene.edit');
	assert.deepEqual(names(), ['Corin Vale', 'Guard', 'Innkeeper']);
});

/// The characters on the exp log post, without the fields below them
const charactersOnLog = ({ logs }) => namesOf([...logs.values()][0]).filter(name => !['Scene', 'Log Your Rewards'].includes(name));

// A choice works in three ways: without a file, with the file of an older scene, and with choices in the file. All must find the right NPC
for (const [kind, options] of Object.entries({ 'without a file': { withFile: false }, 'on an older scene': { isOlder: true }, 'with choices in the file': {} }))
{
	// Someone who wrote too little isn't on the exp log post, but is in the scene's data, above the NPCs
	test(`a choice doesn't touch another player's NPC when someone wrote too little (${kind})`, async (t) =>
	{
		changeScene(t, { Alder: { user: ALDER, length: 300, match: { name: 'Alder', level: 5, rating: 1 } }, Innkeeper: { ...SCENE.Innkeeper, user: CORIN } });
		const scene = await makeScene(t, { ...options, paysRpp: false, answers: [['Alder'], ['Brann']] });
		await scene.click('scene.approve');
		await scene.assign();
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Alder (5)', 'Innkeeper (NPC)']);
		// The Guard is given, so its player has nothing left to choose
		assert.match(await scene.assign(), /do not have any pending NPCs|already made/);
		await scene.assign(CORIN);
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Alder (5)', 'Brann (3)']);
	});

	test(`a second NPC given to the same character adds up when someone wrote too little (${kind})`, async (t) =>
	{
		changeScene(t, { Alder: { user: ALDER, length: 300, match: { name: 'Alder', level: 5, rating: 1 } } });
		// The menu's answer is the NPC's place in the scene's data for older scenes, and in the list of NPCs otherwise
		const first = Object.keys(options).length ? '2' : '0';
		const scene = await makeScene(t, { ...options, paysRpp: false, apart: true, answers: [[first], ['Alder'], ['Alder']] });
		await scene.click('scene.approve');
		await scene.assign();
		await scene.assign();
		assert.match([...scene.logs.values()][0].embeds[0].toJSON().fields[1].value, /Gain: `1000`xp/);
	});

	// Whichever NPC is picked, only that one changes. Someone who wrote too little, above the NPCs in the scene's data, may not shift that
	for (const [who, tooLittle] of [['everyone wrote enough', {}], ['someone wrote too little', { Brann: { user: CORIN, length: 300, match: { name: 'Brann', level: 3, rating: 1 } } }]])
	{
		for (const [place, picked] of ['Guard', 'Innkeeper', 'Smith'].entries())
		{
			test(`with three NPCs of one player, only the ${picked} is replaced when ${who} (${kind})`, async (t) =>
			{
				changeScene(t, { ...tooLittle, Smith: { user: ALDER, match: { name: 'Smith', level: NPC, rating: 1 } } });
				const answers = [];
				const scene = await makeScene(t, { ...options, paysRpp: false, answers });
				await scene.click('scene.approve');
				const before = charactersOnLog(scene);
				assert.deepEqual(before, ['Corin Vale (6)', 'Guard (NPC)', 'Innkeeper (NPC)', 'Smith (NPC)']);
				// The menu's answer, as in the test above
				const shift = Object.keys(options).length ? 1 + Object.keys(tooLittle).length : 0;
				answers.push([String(place + shift)], ['Alder']);
				await scene.assign();
				assert.deepEqual(charactersOnLog(scene), before.with(place + 1, 'Alder (5)'));
				assert.match([...scene.logs.values()][0].embeds[0].toJSON().fields[place + 1].value, new RegExp(`RP as \`${picked}\``));
			});
		}
	}

	test(`an NPC that posted under two names is found (${kind})`, async (t) =>
	{
		const scene = await makeScene(t, { ...options, paysRpp: false, answers: [['Innkeeper'], ['Guard'], ['Alder']] });
		await scene.click('scene.edit');
		await scene.click('scene.approve');
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Guard (NPC)']);
		await scene.assign();
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Alder (5)']);
	});

	// A character that is saved at level 0 counts as an NPC
	test(`an NPC that posted under another name than its own is found (${kind})`, async (t) =>
	{
		changeScene(t, { Guard: { user: ALDER, match: { name: 'The Guard', level: NPC, rating: 0.95 } } });
		const scene = await makeScene(t, { ...options, answers: [['Alder']] });
		await scene.click('scene.approve');
		await scene.assign();
		assert.deepEqual(charactersOnLog(scene).toSorted(), ['Alder (5)', 'Corin Vale (6)', 'Innkeeper (NPC)']);
	});

	test(`two players can have an NPC with the same name (${kind})`, async (t) =>
	{
		changeScene(t, { Innkeeper: { user: CORIN, match: { name: 'Guard', level: NPC, rating: 1 } } });
		const scene = await makeScene(t, { ...options, answers: [['Brann'], ['Alder']] });
		await scene.click('scene.approve');
		await scene.assign(CORIN);
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Guard (NPC)', 'Brann (3)']);
		await scene.assign();
		assert.deepEqual(charactersOnLog(scene), ['Corin Vale (6)', 'Alder (5)', 'Brann (3)']);
	});
}

// ── Level 20s ───────────────────────────────────────────────────────────

///
/// Give Alder's player a Level 20 in this test's scene, worth a full 1, and Brann as another character. Zora is the first in the menu that asks whose exp,
/// and the Guard the second
/// @date: The day they wrote on, the Guard's if not given. On another day, both together earn more than one does
///
function addZora(t, date = '01.01.2026')
{
	changeScene(t, { Zora: { user: ALDER, date, match: { name: 'Zora', level: 20, rating: 1 } } });
	const before = CHARACTERS[ALDER];
	CHARACTERS[ALDER] = [...before, BRANN, { name: 'Zora', level: 20 }];
	t.after(() => { CHARACTERS[ALDER] = before; });
}

/// The exp counted for characters other than Corin Vale: [character, how much of the limit]
const countedFor = (store) => usage(store).filter(([char]) => char !== 'Corin Vale').map(([char, , mult]) => [char, mult]).toSorted();

/// The texts of a character's fields on the exp log post
const textsOnLog = ({ logs }, name) => [...logs.values()][0].embeds[0].toJSON().fields.filter(field => field.name === name).map(field => field.value);

// Also the only one with a choice in the scene, so that the button doesn't depend on an NPC
test('a Level 20 waits for the player when a scene is approved, and uses none of the cap', async (t) =>
{
	addZora(t);
	delete SCENE.Guard;
	const scene = await makeScene(t);
	const { award, logs, store, capped, click } = scene;
	const before = award();
	await click('scene.approve');
	assert.deepEqual([choiceFor(award(), 'Zora'), given(award())[0]], [null, ['Zora', 0]]);
	// Neither in the record nor in the old daily cap
	assert.deepEqual([waitingNotes(store), countedFor(store), capped], [['Zora'], [], []]);
	assert.deepEqual(textsOnLog(scene, 'Zora (20)').map(text => text.replace(DEADLINE_LINE, '')), [`<@${ALDER}> - \`Level 20 (Pending)\`\n`]);
	assert.deepEqual(readLog([...logs.values()][0]).buttons.map(button => [button.custom_id, button.label]), [['scene.npc', 'Assign XP']]);
	await click('scene.undo');
	assert.deepEqual([award(), waitingNotes(store), usage(store)], [before, [], []]);
});

// Without a file nobody can choose later, so it works as before
test('a Level 20 on a post without a file gets the exp on approval', async (t) =>
{
	addZora(t);
	const { capped, click } = await makeScene(t, { withFile: false });
	await click('scene.approve');
	assert.deepEqual(capped, [['Zora', 5700], ['Corin Vale', capped[1][1]]]);
});

/// Each choice for Zora: the answer, what the player is told, the name on the exp log post, what the file says, and what is counted
const ZORA_CHOICES = [
	['keep', 'Zora → Zora (20) · 5700 exp', 'Zora (20)', { char: 'keep', level: 20 }, [['Zora', 1]]],
	['default', 'Zora → Zora (20) · 5700 exp', 'Zora (20)', { char: 'keep', level: 20 }, [['Zora', 1]]],
	[['Brann'], 'Zora → Brann (3) · 150 exp', 'Brann (3)', { char: 'Brann', level: 3 }, [['Brann', 1]]],
	['npc', 'Zora → 1000 RPP', 'Zora (20)', { char: 'rpp', level: 0 }, []]];
for (const [answer, told, name, choice, counted] of ZORA_CHOICES)
{
	test(`a Level 20's exp is given once after ${answer}, and again after Undo`, async (t) =>
	{
		addZora(t);
		const scene = await makeScene(t, { answers: [['0'], answer, undefined] });
		const { award, store, status, debug, click, assign } = scene;
		const rpp = answer === 'npc' ? 1000 : 0;
		const read = () =>
		{
			const { char, level } = choiceFor(award(), 'Zora');
			return [{ char, level }, countedFor(store), waitingNotes(store), guardPaid(), textsOnLog(scene, name)];
		};
		await click('scene.approve');
		assert.ok((await assign()).startsWith(`${told}\n`));
		const after = read();
		assert.deepEqual(after.slice(0, 4), [choice, counted, ['Guard'], config.DEV ? 0 : rpp]);
		assert.match(after[4][0], rpp ? /`1000`/ : /Gain: `(5700|150)`xp/);
		// Only the Guard is left for the player, so there is no menu any more, and no answer changes nothing
		assert.match(await assign(), /Nothing was changed/);
		assert.deepEqual(read(), after);

		await click('scene.undo');
		assert.deepEqual([usage(store), notedRpp(store), waitingNotes(store), status.records.size], [[], [], [], 0]);
		assert.equal(paid.reduce((sum, [, amount]) => sum + amount, 0), 0);
		assert.deepEqual(choiceFor(award(), 'Zora').char, choice.char);
		await click('scene.approve');
		assert.deepEqual([choiceFor(award(), 'Zora').char, textsOnLog(scene, name).length > 0, debug], [choice.char, true, []]);
	});
}

test('a Level 20 who keeps the exp gets what is left of the cap, and RPP for the rest', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t, { store: await usedToday(2.5, 'scene', { user: ALDER, char: 'Zora' }), answers: [['0'], 'keep'] });
	await scene.click('scene.approve');
	assert.match(await scene.assign(), /Zora \(20\) · 2850 exp · 500 RPP/);
	assert.deepEqual(gainOn(scene, 'Zora (20)'), [2850, 17100, 17100]);
	assert.deepEqual([guardPaid(), rppFor(scene, 'Zora')], [config.DEV ? 0 : 500, 500]);
	assert.match(textsOnLog(scene, 'Zora (20)')[0], /`500` \*for RP over the daily cap\*$/);

	// Undo takes it back, and approving again gives the same for the same choice
	await scene.click('scene.undo');
	assert.deepEqual([balance(), rppFor(scene, 'Zora'), notedRpp(scene.store)], [0, undefined, []]);
	await scene.click('scene.approve');
	assert.deepEqual([guardPaid(), rppFor(scene, 'Zora')], [config.DEV ? 0 : 500, 500]);
	assert.deepEqual(gainOn(scene, 'Zora (20)'), [2850, 17100, 17100]);
});

/// The RPP that the file says was paid for an entry
const rppFor = ({ award }, name) => award().participants.find(p => p.char === name).reward.rpp.paid;

/// All payments of this test together, the Innkeeper's too. guardPaid leaves those out
const balance = () => paid.reduce((sum, [, amount]) => sum + amount, 0);

/// A scene where Brann has only half a multiplier left of the day's cap. The Guard earns a full 1
const makeCappedBrann = async (t, options) => await makeScene(t, { store: await usedToday(2.5, 'scene', { user: ALDER, char: 'Brann' }), ...options });

// Each change of the Guard's choice: what Staff answer, and the RPP that the player has in the end
for (const [what, answers, left] of [['RPP', ['npc'], 1000], ['a character with room under the cap', [['Alder']], 0], ['a reset', ['reset'], 0]])
{
	test(`RPP for given exp over the cap is put right when Staff change the choice to ${what}`, async (t) =>
	{
		addBrann(t);
		const scene = await makeCappedBrann(t, { answers: [['Brann'], ...answers] });
		await scene.click('scene.approve');
		assert.match(await scene.assign(), /Brann \(3\) · 80 exp · 500 RPP/);
		assert.deepEqual([rppFor(scene, 'Guard'), guardPaid()], [500, config.DEV ? 0 : 500]);
		await scene.assign(...STAFF);
		assert.deepEqual([rppFor(scene, 'Guard'), guardPaid()], [left || undefined, config.DEV ? 0 : left]);
		await scene.click('scene.undo');
		assert.deepEqual([balance(), notedRpp(scene.store), scene.debug], [0, [], []]);
	});
}

/// Give Alder's player Brann as another character, in this test
function addBrann(t)
{
	const before = CHARACTERS[ALDER];
	CHARACTERS[ALDER] = [...before, BRANN];
	t.after(() => { CHARACTERS[ALDER] = before; });
}

// The save breaks, so the file doesn't know of the RPP yet. The next choice has to start from what was really paid
for (const [answer, left] of [[['Brann'], 500], ['npc', 1000], [['Alder'], 0]])
{
	test(`a choice over the cap that was cut off is carried on without paying twice: ${answer}`, async (t) =>
	{
		addBrann(t);
		const breaks = {}, scene = await makeCappedBrann(t, { breaks, answers: [['Brann'], answer] });
		await scene.click('scene.approve');
		breaks.edit = 1;
		await scene.assign();
		assert.deepEqual([choiceFor(scene.award(), 'Guard'), guardPaid()], [null, config.DEV ? 0 : 500]);
		await scene.assign();
		assert.deepEqual([rppFor(scene, 'Guard'), guardPaid()], [left || undefined, config.DEV ? 0 : left]);
	});
}

// Zora and the Guard wrote on different days, so both add a full 1, and Zora has 1.5 left. The Guard is given last, so half of it is over the cap.
// Without Zora's own exp there is room for all of it, so its RPP goes back
for (const isCutOff of [false, true])
{
	test(`RPP for exp over the cap goes back when a change makes room for it${isCutOff ? ', also after a cut-off' : ''}`, async (t) =>
	{
		addZora(t, '03.01.2026');
		const breaks = {}, store = await usedToday(1.5, 'scene', { user: ALDER, char: 'Zora' });
		const scene = await makeScene(t, { store, breaks, answers: [['1'], ['Zora'], ['0'], 'npc', ['0'], 'npc'] });
		await scene.click('scene.approve');
		assert.match(await scene.assign(), /Guard → Zora \(20\) · 2850 exp · 500 RPP/);
		assert.deepEqual([rppFor(scene, 'Guard'), guardPaid()], [500, config.DEV ? 0 : 500]);
		if (isCutOff)
		{
			breaks.edit = 1;
			await scene.assign(...STAFF);
			// The file still says 500, but it went back already
			assert.deepEqual([rppFor(scene, 'Guard'), guardPaid()], [500, 0]);
		}
		await scene.assign(...STAFF);
		assert.deepEqual([rppFor(scene, 'Guard'), rppFor(scene, 'Zora'), guardPaid()], [undefined, 1000, config.DEV ? 0 : 1000]);
		// Zora's own RPP is apart on the post, and the Guard's exp no longer has any with it
		const [own, given] = textsOnLog(scene, 'Zora (20)');
		assert.match(own, /`1000`/);
		assert.match(given, /Gain: `5700`xp \[Cap: \|\|`14250` \/ `17100`\|\|\]$/);
		await scene.click('scene.undo');
		assert.equal(balance(), 0);
	});
}

// The same cut-off, but then a DM clicks Undo, twice because that is cut off as well. Only what is really there may be taken back
test('Undo after a cut-off change takes back what the notes say, not what the file still says', async (t) =>
{
	addZora(t, '03.01.2026');
	const breaks = {}, store = await usedToday(1.5, 'scene', { user: ALDER, char: 'Zora' });
	const scene = await makeScene(t, { store, breaks, answers: [['1'], ['Zora'], ['0'], 'npc'] });
	await scene.click('scene.approve');
	await scene.assign();
	breaks.edit = 1;
	await scene.assign(...STAFF);
	breaks.edit = 1;
	await scene.click('scene.undo');
	assert.equal(scene.award().status, 'approved');
	await scene.click('scene.undo');
	assert.deepEqual([scene.award().status, balance(), notedRpp(store)], ['pending', 0, []]);
});

// The same as for a character without a choice: the roleplay is put together. So on the same day the Guard adds nothing, and on another day a full 1
for (const [date, xp] of [['01.01.2026', 5700], ['03.01.2026', 11400]])
{
	test(`an NPC given to a Level 20 who still waits settles both, on ${date}`, async (t) =>
	{
		addZora(t, date);
		const scene = await makeScene(t, { answers: [['1'], ['Zora']] });
		const { award, store, click, assign } = scene;
		await click('scene.approve');
		assert.match(await assign(), new RegExp(`^Guard → Zora \\(20\\) · ${xp - 5700} exp\nZora → Zora \\(20\\) · 5700 exp\n`));
		assert.deepEqual([choiceFor(award(), 'Zora').char, choiceFor(award(), 'Guard').char, waitingNotes(store)], ['keep', 'Zora', []]);
		assert.deepEqual(gainOn(scene, 'Zora (20)'), [xp, xp, 17100]);
		assert.match(textsOnLog(scene, 'Zora (20)')[0], /RP as `Zora`,`Guard`/);
		assert.match(await assign(), /already made/);
	});
}

// What is given to someone stays when their own exp is taken back, and is worked out again: the Guard added nothing next to Zora's own roleplay
test('Staff can take back what a Level 20 kept, and what others gave them stays', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t, { answers: [['1'], ['Zora'], ['0'], 'reset', 'keep', ['0'], 'npc'] });
	const { award, store, click, assign } = scene;
	const xpOf = (name) => choiceFor(award(), name).xp;
	await click('scene.approve');
	await assign();
	assert.match(await assign(...STAFF), /^Reset\.[^]*Zora <@\d+> · \*Pending\*/);
	assert.deepEqual([choiceFor(award(), 'Zora'), xpOf('Guard'), waitingNotes(store), countedFor(store)], [null, 5700, ['Zora'], [['Zora', 1]]]);
	// Apart on the post: one waits, and the other is the Guard's exp
	const texts = textsOnLog(scene, 'Zora (20)');
	assert.equal(texts.length, 2);
	assert.match(texts[0], /Level 20 \(Pending\)/);
	assert.match(texts[1], /RP as `Guard`[^]*Gain: `5700`xp/);

	// The player keeps it now, as the later one, so together it is still a full 1
	assert.match(await assign(), /Zora \(20\) · 0 exp/);
	assert.deepEqual(gainOn(scene, 'Zora (20)'), [5700, 5700, 17100]);
	await assign(...STAFF);
	assert.deepEqual([xpOf('Guard'), guardPaid(), textsOnLog(scene, 'Zora (20)').length], [5700, config.DEV ? 0 : 1000, 2]);
});

// Kept as the later one, Zora's own exp added nothing next to the Guard's. Without the Guard, it is worth the full 1
test('what a Level 20 kept is worked out again when an NPC is taken away from them', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t, { answers: [['1'], ['Zora'], ['0'], 'reset', 'keep', ['1'], ['Brann']] });
	await scene.click('scene.approve');
	await scene.assign();
	await scene.assign(...STAFF);
	await scene.assign();
	assert.equal(choiceFor(scene.award(), 'Zora').xp, 0);
	await scene.assign(...STAFF);
	assert.deepEqual([choiceFor(scene.award(), 'Zora').xp, countedFor(scene.store)], [5700, [['Brann', 1], ['Zora', 1]]]);
	assert.deepEqual(gainOn(scene, 'Zora (20)'), [5700, 5700, 17100]);
});

// Edit makes the Guard Alder, so Alder has roleplay of their own
test('a Level 20\'s exp given to a character in the scene only adds the difference', async (t) =>
{
	addZora(t, '03.01.2026');
	const scene = await makeScene(t, { answers: [['Guard'], ['Alder'], ['Alder']] });
	await scene.click('scene.edit');
	await scene.click('scene.approve');
	assert.match(await scene.assign(), /Zora → Alder \(5\) · 500 exp/);
	assert.deepEqual(gainOn(scene, 'Alder (5)'), [1000, 1000, 1500]);
});

// The most that Discord allows in a row is five. Zora isn't in Zora's own menu, because Keep is that
test('the question offers Keep only to a Level 20, and says when a choice also keeps their own exp', async (t) =>
{
	addZora(t);
	const { click, assign } = await makeScene(t, { answers: [['0'], undefined, ['1'], undefined, ['0'], 'keep', ['0'], undefined] });
	await click('scene.approve');
	const buttons = [], menus = [], notes = [], { createButtonRow, createSelectRow } = Prompt;
	t.mock.method(Prompt, 'createButtonRow', (list) => { buttons.push(list.map(button => button.custom_id)); return createButtonRow(list); });
	t.mock.method(Prompt, 'createSelectRow', (id, options, ...rest) => { menus.push(options.map(({ value }) => value)); return createSelectRow(id, options, ...rest); });
	const { setDescription } = require('discord.js').EmbedBuilder.prototype;
	t.mock.method(require('discord.js').EmbedBuilder.prototype, 'setDescription', function (text) { notes.push(/Zora` \(Level 20\).*Also keeps/.test(text)); return setDescription.call(this, text); });
	const ask = async (...who) =>
	{
		buttons.length = menus.length = notes.length = 0;
		await assign(...who);
		return [buttons[0], menus.at(-1), notes.includes(true)];
	};
	assert.deepEqual(await ask(), [['default', 'keep', 'npc', 'cancel'], ['Alder', 'Brann'], false]);
	assert.deepEqual(await ask(), [['default', 'npc', 'cancel'], ['Alder', 'Brann', 'Zora'], true]);
	await ask();
	assert.deepEqual((await ask(...STAFF))[0], ['default', 'keep', 'npc', 'reset', 'cancel']);
});

// Approved before Level 20s had a choice: Zora has no mark, and got the exp then. The file is changed to that after approving
test('a Level 20 who was paid on approval gets no choice, and an NPC only adds to that', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t, { answers: [['Zora']] });
	await scene.click('scene.approve');
	const older = scene.award(), zora = older.participants.find(p => p.char === 'Zora');
	delete zora.reassign;
	Object.assign(zora, { cap: { prevMult: 0, appliedMult: 1 } });
	zora.reward.xp.applied = 5700;
	const read = globalThis.fetch;
	t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => structuredClone(older) }));
	// Nobody asks whose exp it is, because only the Guard has a choice
	const told = await scene.assign();
	t.mock.method(globalThis, 'fetch', read);
	assert.match(told, /^Guard → Zora \(20\) · 0 exp\n-#/);
	assert.equal(choiceFor(scene.award(), 'Zora'), undefined);
	assert.deepEqual(gainOn(scene, 'Zora (20)')[0], 5700);
});

test('a scene that waits again shows what a Level 20 kept, and Edit keeps or forgets it', async (t) =>
{
	addZora(t);
	const { award, post, click, assign } = await makeScene(t, { answers: [['0'], 'keep', ['Guard'], 'skip', ['Zora'], 'reset'] });
	await click('scene.approve');
	await assign();
	await click('scene.undo');
	const line = () => post.embeds[0].fields[0].value.match(/\nAssigned: .*$/)?.[0];
	assert.equal(line(), '\nAssigned: `Zora (20)`');
	// Another entry is edited, and then Zora
	await click('scene.edit');
	assert.deepEqual([line(), choiceFor(award(), 'Zora').char], ['\nAssigned: `Zora (20)`', 'keep']);
	await click('scene.edit');
	assert.deepEqual([line(), choiceFor(award(), 'Zora')], [undefined, undefined]);
});

// Both choices are made before the file is saved, so either both are in it or none
test('settling an NPC and a Level 20 together can be cut off and done again', async (t) =>
{
	addZora(t);
	for (const next of [['Zora'], ['Brann']])
	{
		const breaks = {};
		const { award, store, click, assign } = await makeScene(t, { breaks, answers: [['1'], ['Zora'], ['1'], next, 'keep'] });
		await click('scene.approve');
		breaks.edit = 1;
		assert.match(await assign(), /Something went wrong/);
		assert.deepEqual([choiceFor(award(), 'Zora'), choiceFor(award(), 'Guard'), waitingNotes(store).toSorted()], [null, null, ['Guard', 'Zora']]);
		await assign();
		// The second time, Zora still has to choose
		if (next[0] === 'Brann')
			await assign();
		assert.deepEqual([countedFor(store).filter(([, mult]) => mult > 0), waitingNotes(store)], [next[0] === 'Zora' ? [['Zora', 1]] : [['Brann', 1], ['Zora', 1]], []]);
		t.mock.restoreAll();
	}
});

// ── Choices that are cut off ────────────────────────────────────────────


// The exp or RPP was given, but the file doesn't say it yet. The NPC still waits, also in the cap record, and any second choice is the only one that stays
for (const [first, second, expected] of CHANGES)
{
	test(`a choice cut off before it is saved is replaced by the next: ${first}, then ${second}`, async (t) =>
	{
		const breaks = {};
		addBrann(t);
		const { award, store, click, assign } = await makeScene(t, { breaks, answers: [first, second] });
		await click('scene.approve');
		breaks.edit = 1;
		assert.match(await assign(), /Something went wrong/);
		assert.deepEqual([choiceFor(award(), 'Guard'), waitingNotes(store)], [null, ['Guard']]);
		assert.match(await assign(), /Guard → /);
		assert.deepEqual([givenForGuard(store), waitingNotes(store)], [expected, []]);
		// What was really paid is the same as what is noted
		const total = paid.reduce((sum, [, amount]) => sum + amount, 0);
		assert.equal(total, config.DEV ? 0 : INNKEEPER_RPP + expected.rpp);
	});
}

test('a choice cut off before it is saved is taken back by Undo', async (t) =>
{
	for (const choice of [['Alder'], 'npc'])
	{
		const breaks = {};
		const { store, click, assign } = await makeScene(t, { breaks, answers: [choice] });
		await click('scene.approve');
		breaks.edit = 1;
		await assign();
		await click('scene.undo');
		assert.deepEqual([usage(store), notedRpp(store), waitingNotes(store)], [[], [], []]);
		assert.equal(paid.reduce((sum, [, amount]) => sum + amount, 0), 0);
		t.mock.restoreAll();
	}
});

// The choice is saved, but the exp log post doesn't show it, and the waiting note is still there. The next click does both
test('a choice cut off after it is saved is finished by the next click', async (t) =>
{
	const breaks = {};
	const scene = await makeScene(t, { breaks, answers: [['Alder']] });
	await scene.click('scene.approve');
	breaks.logEdit = 1;
	assert.match(await scene.assign(), /Something went wrong/);
	assert.deepEqual([choiceFor(scene.award(), 'Guard').char, namesOnLog(scene)[1], waitingNotes(scene.store)], ['Alder', 'Guard (NPC)', ['Guard']]);
	assert.match(await scene.assign(), /already made/);
	assert.deepEqual([namesOnLog(scene)[1], alderUsed(scene.store).length, waitingNotes(scene.store)], ['Alder (5)', 1, []]);
});

// DEV makes no payments, so none can fail there
test('an NPC keeps waiting when its RPP could not be paid', { skip: config.DEV }, async (t) =>
{
	const { award, debug, store, click, assign } = await makeScene(t, { paysRpp: false, answers: [['0'], 'npc', ['0'], 'npc'] });
	await click('scene.approve');
	failedPayments = 1;
	assert.match(await assign(), /Something went wrong/);
	assert.deepEqual([paid, choiceFor(award(), 'Guard'), debug.length, waitingNotes(store)], [[], null, 1, ['Guard', 'Innkeeper']]);
	assert.match(await assign(), /Guard → 1000 RPP/);
	assert.deepEqual(paid, [[ALDER, GUARD_RPP]]);
});

// Each step of Undo fails once. The exp log post is gone from the first step on, so there is no button left, and the next click does the rest
for (const step of ['the record of the exp log post', 'the cap', 'the file'])
{
	test(`an Undo cut off at ${step} leaves no button to choose with, and the next click finishes it`, async (t) =>
	{
		const breaks = {};
		const { award, logs, store, status, click, assign } = await makeScene(t, { breaks, answers: [['Alder']] });
		await click('scene.approve');
		await assign();
		const failOnce = (object, name) =>
		{
			const original = object[name];
			object[name] = async (...args) =>
			{
				// deleteStatus is called for the approval post first
				if (name === 'deleteStatus' && args[0] === POST)
					return await original(...args);
				object[name] = original;
				throw new Error('Restarted');
			};
		};
		if (step === 'the file')
			breaks.edit = 1;
		else
			failOnce(...(step === 'the cap' ? [store, 'saveCapRecord'] : [status, 'deleteStatus']));
		assert.match(await click('scene.undo'), /Click Undo again/);
		assert.deepEqual([award().status, logs.size], ['approved', 0]);
		await click('scene.undo');
		assert.deepEqual([award().status, usage(store), notedRpp(store), waitingNotes(store)], ['pending', [], [], []]);
		assert.deepEqual(paid, onLive([[ALDER, INNKEEPER_RPP], [ALDER, -INNKEEPER_RPP]]));
	});
}

// The scene still says approved then, but its exp log post is gone. The question was open since before that
test('a question left open during an Undo that is cut off gives nothing', async (t) =>
{
	const answers = [], breaks = {};
	const { award, store, debug, click, assign } = await makeScene(t, { answers, breaks });
	await click('scene.approve');
	answers.push(async () => { breaks.edit = 1; await click('scene.undo'); return ['Alder']; });
	assert.match(await assign(), /nothing was given/);
	assert.deepEqual([award().status, alderUsed(store), debug.length], ['approved', [], 1]);
});

/// A random number from 0 up to n, the same ones each time for a seed
function makeRandom(seed)
{
	return (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
}

// Many scenes in which players and Staff choose, change and reset, and DMs undo and approve, in a random order. Any step may fail once, wherever it saves
// something. After each round without a failure, what was counted and paid must be exactly what the file says. One failure is left out: right after a
// payment, before it is noted, because that gap can't be closed (payout.js). DEV makes no payments. Everyone with a choice is one player's: a Level 20
// and two NPCs
test('whatever is clicked and wherever it is cut off, what was given is what the file says', { skip: config.DEV }, async (t) =>
{
	addZora(t);
	// Who had the exp in the end, so that a test that never gets to a case can't pass
	const seen = new Set();
	for (let seed = 1; seed <= 600; seed++)
	{
		const random = makeRandom(seed * 7919), answers = [];
		// In two of three scenes, one of the characters has only half a multiplier left of the day's cap, or nothing
		const cappedName = ['', 'Zora', 'Brann'][seed % 3], room = cappedName ? [0.5, 0][seed % 4 >> 1] : 3;
		const capStore = cappedName ? await usedToday(3 - room, 'scene', { user: ALDER, char: cappedName }) : memoryStore(), usedBefore = usage(capStore);
		const scene = await makeScene(t, { paysRpp: false, apart: seed % 2 === 0, answers, store: capStore });
		const { award, store, status, post, click, assign } = scene;
		// The save at which this click fails, counting down. Below 0, none does
		let failAt = -1, payments = 0, wasCutOff = false;
		const failing = (object, name) =>
		{
			const original = object[name];
			object[name] = async (...args) =>
			{
				const isRightAfterPayment = paid.length !== payments;
				payments = paid.length;
				if (failAt >= 0 && failAt-- === 0 && !isRightAfterPayment)
				{
					wasCutOff = true;
					throw new Error('Restarted');
				}
				return await original(...args);
			};
		};
		failing(store, 'saveCapRecord');
		failing(status, 'updateStatus');
		failing(status, 'startStatus');
		failing(status, 'deleteStatus');
		failing(post, 'edit');
		await click('scene.approve');

		const history = [];
		const clickSomething = async (canFail) =>
		{
			failAt = canFail && random(2) ? random(10) : -1;
			if (award().status !== 'approved')
				return history.push('approve', failAt) && await click('scene.approve');
			if (!scene.logs.size || random(8) === 0)
				return history.push('undo', failAt) && await click('scene.undo');
			// The menu that asks whose exp, if there are several, then the question. Staff see everyone with a choice
			const isStaff = random(2) === 0, picked = [['Alder'], ['Brann'], ['Zora'], 'npc', 'reset'][random(isStaff ? 5 : 4)];
			const open = award().participants.filter(p => p.reassign === null || (isStaff && p.reassign));
			const which = random(open.length || 1);
			const answer = open[which]?.char === 'Zora' && picked[0] === 'Zora' ? 'keep' : picked;
			answers.splice(0, Infinity, ...(open.length > 1 ? [[String(which)]] : []), answer === 'reset' && !open[which]?.reassign ? 'cancel' : answer);
			history.push(isStaff ? 'Staff' : 'player', which, String(answer), failAt);
			await assign(...(isStaff ? STAFF : []));
		};
		for (let round = 0; round < 6; round++)
		{
			await clickSomething(true);
			// Whoever is cut off tries again, or something else happens. Staff then choose for all three without a failure
			failAt = -1;
			while (award().status !== 'approved' || !scene.logs.size)
				await click(award().status === 'approved' ? 'scene.undo' : 'scene.approve');
			for (const which of ['0', '1', '2'])
			{
				answers.splice(0, Infinity, [which], [['Alder'], ['Brann'], which === '0' ? 'keep' : ['Zora'], 'npc'][random(4)]);
				assert.match(await assign(...STAFF), /→/, `seed ${seed}: ${history}`);
			}
			const chosen = award().participants.filter(p => p.reassign);
			chosen.forEach(p => seen.add(`${p.char} ${p.reassign.char}`));
			const inFile = chosen.filter(p => p.reassign.level > 0)
				.map(p => [`${ALDER}:${p.char}`, p.reassign.char === 'keep' ? p.char : p.reassign.char, p.reassign.cap.appliedMult]).toSorted();
			const counted = [...store.records.values()].flatMap(({ char, days }) => Object.values(days).flatMap(day => day.awards)
				.filter(c => c.rppPaid === undefined && !c.waiting && c.awardId !== 'other' && char !== 'Corin Vale').map(c => [c.pid, char, c.appliedMult])).toSorted();
			assert.deepEqual(counted, inFile, `seed ${seed}: ${history}`);
			// Whoever has the exp of several gets exactly what their roleplay together is worth: 1 for each day. Only the Innkeeper can have another day
			for (const name of ['Alder', 'Brann', 'Zora'])
			{
				const its = inFile.filter(([, to]) => to === name), days = new Set(its.map(([pid]) => seed % 2 === 0 && pid.endsWith('Innkeeper')));
				// A choice that was cut off keeps its room under the cap until it is made again, so others can get RPP for that instead
				const fits = Math.min(days.size, name === cappedName ? room : 3), exp = its.reduce((sum, [, , mult]) => sum + mult, 0);
				assert.ok(exp === fits || (wasCutOff && name === cappedName && exp < fits), `seed ${seed}: ${history}`);
				// And RPP for the rest
				const rpp = chosen.filter(p => its.some(([pid]) => pid === `${ALDER}:${p.char}`)).reduce((sum, p) => sum + (p.reward.rpp.paid ?? 0), 0);
				assert.equal(rpp, 1000 * (days.size - exp), `seed ${seed}: ${history}`);
			}
			const rppInFile = chosen.reduce((sum, p) => sum + (p.reward.rpp.paid ?? 0), 0);
			assert.deepEqual([paid.reduce((sum, [, amount]) => sum + amount, 0), notedRpp(store).reduce((sum, [, rpp]) => sum + rpp, 0), waitingNotes(store)], [rppInFile, rppInFile, []],
				`seed ${seed}: ${history}`);
		}
		await click('scene.undo');
		assert.deepEqual([paid.reduce((sum, [, amount]) => sum + amount, 0), usage(store), notedRpp(store), waitingNotes(store)], [0, usedBefore, [], []], `seed ${seed}: ${history}`);
		t.mock.restoreAll();
	}
	assert.equal(seen.size, 12, [...seen].join(', '));
});

// ── The deadline for choosing ───────────────────────────────────────────

/// Set the clock to the deadline of a scene, or some ms after it. Before it with a negative number
function goToDeadline(t, award, after = 0)
{
	const now = time.getChoiceDeadline(award.loggedAt) + after;
	t.mock.method(Date, 'now', () => now);
}

test('the exp log post says until when a player can choose', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t);
	await scene.click('scene.approve');
	const deadline = time.getChoiceDeadline(scene.award().loggedAt) / 1000;
	for (const name of ['Guard (NPC)', 'Zora (20)'])
		assert.ok(textsOnLog(scene, name)[0].includes(`Automatically awards RPP on <t:${deadline}:f>`), name);
	// Those with nothing to choose have no deadline
	assert.equal(['Corin Vale (6)', 'Innkeeper (NPC)'].some(name => DEADLINE_LINE.test(textsOnLog(scene, name)[0])), false);
});

test('a player can choose until the last moment, and nobody can after it', async (t) =>
{
	const { award, store, click, assign } = await makeScene(t, { answers: [['Alder']] });
	await click('scene.approve');
	const [before, notes] = [award(), waitingNotes(store)];
	goToDeadline(t, award());
	// Nothing is asked, so the answer is still there afterwards
	for (const who of [[], STAFF])
		assert.match(await assign(...who), /option has expired[^]*Guard <@\d+> · \*Pending\*/);
	assert.deepEqual([award(), waitingNotes(store)], [before, notes]);
	goToDeadline(t, award(), -1);
	assert.match(await assign(), /Guard → Alder \(5\) · 500 exp/);
});

test('nothing is given if the deadline passes while the question is open', async (t) =>
{
	const scene = await makeScene(t, { answers: [() => { goToDeadline(t, scene.award()); return ['Alder']; }] });
	await scene.click('scene.approve');
	assert.match(await scene.assign(), /option has expired/);
	assert.deepEqual([choiceFor(scene.award(), 'Guard'), waitingNotes(scene.store), alderUsed(scene.store)], [null, ['Guard'], []]);
});

test('not even Staff can change or reset a choice after the deadline', async (t) =>
{
	const { award, click, assign } = await makeScene(t, { answers: [['Alder'], 'reset'] });
	await click('scene.approve');
	await assign();
	const before = award();
	goToDeadline(t, award());
	assert.match(await assign(...STAFF), /option has expired[^]*\n-# - \*Chosen by <@\d+>\*/);
	assert.deepEqual(award(), before);
});

test('a scene that is approved after the deadline gives RPP at once, and Undo takes it back', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t);
	const { award, store, click, assign } = scene;
	goToDeadline(t, award());
	// Approving again after Undo gives the same
	for (let round = 0; round < 2; round++)
	{
		paid.length = 0;
		await click('scene.approve');
		for (const name of ['Guard', 'Zora'])
		{
			const { char, level, by } = choiceFor(award(), name);
			assert.deepEqual([char, level, by], ['rpp', 0, null], name);
		}
		assert.deepEqual(waitingNotes(store), []);
		assert.deepEqual(paidInFile(award()).map(([char]) => char).toSorted(), ['Guard', 'Innkeeper', 'Zora']);
		assert.equal(paid.length, config.DEV ? 0 : 3);
		// Only what nobody chose says so
		const isAuto = (name) => /-# - \*Awarded Automatically\*/.test(textsOnLog(scene, name)[0]);
		assert.deepEqual(['Guard (NPC)', 'Zora (20)', 'Innkeeper (NPC)'].map(isAuto), [true, true, false]);
		assert.match(await assign(), /option has expired[^]* RPP\n-# - \*Awarded Automatically\*/);
		await click('scene.undo');
		assert.deepEqual([award().status, notedRpp(store), paid.reduce((sum, [, amount]) => sum + amount, 0)], ['pending', [], 0]);
	}
});

test('a choice from before Undo is kept when the scene is approved after the deadline', async (t) =>
{
	const { award, click, assign } = await makeScene(t, { answers: [['Alder']] });
	await click('scene.approve');
	await assign();
	await click('scene.undo');
	goToDeadline(t, award());
	await click('scene.approve');
	const { char, xp, by } = choiceFor(award(), 'Guard');
	assert.deepEqual([char, xp, by], ['Alder', 500, ALDER]);
});

// The first try pays, but sends no exp log post
test('a late approval that is cut off pays the RPP once', async (t) =>
{
	const { award, click } = await makeScene(t, { breaks: { log: 1 } });
	goToDeadline(t, award());
	await click('scene.approve');
	assert.equal(award().status, 'pending');
	await click('scene.approve');
	assert.deepEqual(paidInFile(award()), [['Guard', GUARD_RPP], ['Innkeeper', INNKEEPER_RPP]]);
	assert.equal(paid.length, config.DEV ? 0 : 2);
});

// ── The nightly job for choices that nobody made ─────────────────────────

/// Everything that was paid, taken together, as it should be on this bot: DEV pays nothing
const sumPaid = () => paid.reduce((sum, [, amount]) => sum + amount, 0);
const onBot = (amount) => (config.DEV ? 0 : amount);

/// A report from the job, without the fault reports
const reportsOf = (debug) => debug.map(view => view.embeds[0]).filter(embed => embed.title.includes('Choice deadline')).map(embed => embed.description);

test('the job gives RPP for what nobody chose, once, from the deadline on', async (t) =>
{
	addZora(t);
	const scene = await makeScene(t);
	const { award, store, debug, click, runJob } = scene;
	await click('scene.approve');
	const before = award();
	goToDeadline(t, before, -1);
	await runJob();
	assert.deepEqual([award(), waitingNotes(store).toSorted()], [before, ['Guard', 'Zora']]);

	goToDeadline(t, before);
	await runJob();
	const total = award().participants.reduce((sum, p) => sum + (p.reward.rpp.paid ?? 0), 0);
	assert.deepEqual(['Guard', 'Zora'].map(name => [choiceFor(award(), name).char, choiceFor(award(), name).by]), [['rpp', null], ['rpp', null]]);
	assert.deepEqual([waitingNotes(store), sumPaid(), debug], [[], onBot(total), []]);
	for (const name of ['Guard (NPC)', 'Zora (20)'])
		assert.match(textsOnLog(scene, name)[0], /-# - \*Awarded Automatically\*/);
	// Again changes nothing, and Undo takes all of it back
	const after = award();
	await runJob();
	assert.deepEqual([award(), sumPaid()], [after, onBot(total)]);
	await click('scene.undo');
	assert.deepEqual([award().status, sumPaid(), notedRpp(store)], ['pending', 0, []]);
});

test('the job leaves alone what was chosen, and a scene that was undone', async (t) =>
{
	const { award, click, assign, runJob } = await makeScene(t, { answers: [['Alder']] });
	await click('scene.approve');
	await assign();
	const chosen = award();
	goToDeadline(t, chosen);
	await runJob();
	assert.deepEqual(award(), chosen);
	await click('scene.undo');
	const undone = award();
	await runJob();
	assert.deepEqual(award(), undone);
});

// edit: before the file is saved. logEdit: after it, so only the exp log post and the note are left
for (const what of ['edit', 'logEdit'])
	test(`a job that is cut off (${what}) is finished by the next one, and pays once`, async (t) =>
	{
		const breaks = {}, scene = await makeScene(t, { breaks });
		const { award, store, debug, click, runJob } = scene;
		await click('scene.approve');
		goToDeadline(t, award());
		breaks[what] = 1;
		await runJob();
		// Reported, and the note stays, so its day does too
		assert.deepEqual([debug.length, waitingNotes(store)], [1, ['Guard']]);
		await createLedger().clearOldDays();
		await runJob();
		assert.deepEqual([debug.length, waitingNotes(store), sumPaid()], [1, [], onBot(GUARD_RPP + INNKEEPER_RPP)]);
		assert.deepEqual(paidInFile(award()), [['Guard', GUARD_RPP], ['Innkeeper', INNKEEPER_RPP]]);
		assert.match(textsOnLog(scene, 'Guard (NPC)')[0], /-# - \*Awarded Automatically\*/);
	});

test('a payment that fails is tried again by the next job', { skip: config.DEV }, async (t) =>
{
	const { award, store, debug, click, runJob } = await makeScene(t);
	await click('scene.approve');
	goToDeadline(t, award());
	failedPayments = 1;
	await runJob();
	assert.deepEqual([choiceFor(award(), 'Guard'), waitingNotes(store), debug.length], [null, ['Guard'], 1]);
	await runJob();
	assert.deepEqual([choiceFor(award(), 'Guard').char, waitingNotes(store), sumPaid()], ['rpp', [], GUARD_RPP + INNKEEPER_RPP]);
});

test('without the exp log post the job pays nothing and tells nobody, and Undo and Approve still work', async (t) =>
{
	const { award, logs, store, debug, click, runJob } = await makeScene(t);
	await click('scene.approve');
	const before = award(), paidBefore = sumPaid();
	goToDeadline(t, before);
	logs.clear();
	await runJob();
	await runJob();
	assert.deepEqual([debug.length, award(), waitingNotes(store), sumPaid()], [0, before, [], paidBefore]);
	await click('scene.undo');
	await click('scene.approve');
	assert.deepEqual([choiceFor(award(), 'Guard').by, waitingNotes(store), sumPaid()], [null, [], onBot(GUARD_RPP + INNKEEPER_RPP)]);
});

// Undo and Approve read who waits from the file, but only the note knows of this payment
test('RPP that was paid but not saved isn\'t paid again when the exp log post is gone too', async (t) =>
{
	const breaks = {}, { award, logs, store, debug, click, runJob } = await makeScene(t, { breaks });
	await click('scene.approve');
	goToDeadline(t, award());
	breaks.edit = 1;
	await runJob();
	logs.clear();
	await runJob();
	await createLedger().clearOldDays();
	assert.deepEqual([reportsOf(debug), debug.length, waitingNotes(store)], [[], 2, ['Guard']]);
	await click('scene.undo');
	assert.equal(sumPaid(), 0);
	await click('scene.approve');
	assert.deepEqual([choiceFor(award(), 'Guard').char, sumPaid()], ['rpp', onBot(GUARD_RPP + INNKEEPER_RPP)]);
});

test('the job keeps the note if the exp log channel can\'t be found', async (t) =>
{
	const breaks = {}, { award, store, debug, click, runJob } = await makeScene(t, { breaks });
	await click('scene.approve');
	goToDeadline(t, award());
	breaks.noLogChannel = 1;
	await runJob();
	assert.deepEqual([reportsOf(debug), debug.length, waitingNotes(store)], [[], 1, ['Guard']]);
});

test('without the approval post the job pays the RPP from the note, and shows it on the exp log post', async (t) =>
{
	addZora(t);
	const breaks = {}, scene = await makeScene(t, { breaks }), { award, logs, store, debug, click, runJob } = scene;
	await click('scene.approve');
	const paidBefore = sumPaid(), names = namesOf([...logs.values()][0]), corin = textsOnLog(scene, 'Corin Vale (6)');
	goToDeadline(t, award());
	breaks.deleted = 1;
	await runJob();
	await runJob();
	// The exp log post says enough, so the debug channel isn't told
	assert.deepEqual([debug.length, waitingNotes(store), sumPaid() - paidBefore], [0, [], onBot(2 * GUARD_RPP)]);
	// The post says the same as with the file, and nothing else on it changed
	for (const name of ['Guard (NPC)', 'Zora (20)'])
		assert.match(textsOnLog(scene, name)[0], new RegExp(`^<@${ALDER}> - .* \`${GUARD_RPP}\`\n-# - \\*Awarded Automatically\\*\n?$`));
	const [log] = logs.values();
	assert.deepEqual([namesOf(log), textsOnLog(scene, 'Corin Vale (6)'), log.components], [names, corin, []]);
});

// logEdit: the RPP was paid, but the exp log post couldn't be changed
test('a payment from the note is made once if the job is cut off', async (t) =>
{
	const breaks = {}, { award, store, debug, click, runJob } = await makeScene(t, { breaks });
	await click('scene.approve');
	const paidBefore = sumPaid();
	goToDeadline(t, award());
	Object.assign(breaks, { deleted: 1, logEdit: 1 });
	await runJob();
	// Only the fault is reported
	assert.deepEqual([debug.length, waitingNotes(store)], [1, ['Guard']]);
	await runJob();
	assert.deepEqual([debug.length, waitingNotes(store), sumPaid() - paidBefore], [1, [], onBot(GUARD_RPP)]);
});

test('without both posts the job pays nothing and tells nobody', async (t) =>
{
	const breaks = {}, { award, logs, store, debug, click, runJob } = await makeScene(t, { breaks });
	await click('scene.approve');
	const paidBefore = sumPaid();
	goToDeadline(t, award());
	breaks.deleted = 1;
	logs.clear();
	await runJob();
	assert.deepEqual([debug.length, waitingNotes(store), sumPaid()], [0, [], paidBefore]);
});

// Staff's reset after RPP makes a new note, which needs the amount and the exp log post too
test('an entry that was reset is still paid from its new note', async (t) =>
{
	const breaks = {}, scene = await makeScene(t, { breaks, answers: ['npc', 'reset'] }), { award, debug, click, assign, runJob } = scene;
	await click('scene.approve');
	await assign();
	await assign(...STAFF);
	const paidBefore = sumPaid();
	goToDeadline(t, award());
	breaks.deleted = 1;
	await runJob();
	assert.deepEqual([debug.length, sumPaid() - paidBefore], [0, onBot(GUARD_RPP)]);
	assert.match(textsOnLog(scene, 'Guard (NPC)')[0], /-# - \*Awarded Automatically\*/);
});

test('the job keeps the note if Discord can\'t be reached', async (t) =>
{
	const breaks = {}, { award, store, debug, click, runJob } = await makeScene(t, { breaks });
	await click('scene.approve');
	goToDeadline(t, award());
	breaks.offline = 1;
	await runJob();
	assert.deepEqual([reportsOf(debug), debug.length, waitingNotes(store)], [[], 1, ['Guard']]);
	breaks.offline = 0;
	await runJob();
	assert.deepEqual([choiceFor(award(), 'Guard').char, waitingNotes(store)], ['rpp', []]);
});

test('the job skips a scene that a DM is changing', async (t) =>
{
	const { award, store, click, runJob } = await makeScene(t);
	await click('scene.approve');
	goToDeadline(t, award());
	Mutex.lock(POST);
	// It must not take the DM's lock off either
	await assert.rejects(runJob(), { code: 'ERR_ASSERTION' });
	Mutex.unlock(POST);
	assert.deepEqual([choiceFor(award(), 'Guard'), waitingNotes(store)], [null, ['Guard']]);
	await runJob();
	assert.equal(choiceFor(award(), 'Guard').char, 'rpp');
});

// The first try sends the exp log post and leaves a note, but the file isn't saved. The approval gives the RPP when it is finished
test('the job leaves an approval that was cut off to the DM', async (t) =>
{
	const scene = await makeScene(t, { breaks: { edit: 1 } }), { award, store, debug, click, runJob } = scene;
	await click('scene.approve');
	const faults = debug.length;
	goToDeadline(t, award());
	await runJob();
	assert.deepEqual([award().status, waitingNotes(store), debug.length], ['pending', ['Guard'], faults]);
	await click('scene.approve');
	assert.match(textsOnLog(scene, 'Guard (NPC)')[0], /-# - \*Awarded Automatically\*/);
	// The note that is left over goes at the next run
	await runJob();
	assert.deepEqual([choiceFor(award(), 'Guard').char, waitingNotes(store), sumPaid()], ['rpp', [], onBot(GUARD_RPP + INNKEEPER_RPP)]);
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
