/// Tests for /expcap with the cap record: what it shows for duels and scenes, Staff's reset, removing a character, and what happens with more
/// characters than Discord has room for. The databases are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

// charUtils.js reads every character from the database as soon as it is loaded. /expcap only needs its RefreshCache, so a
// stand-in is put in its place before /expcap loads it
const charUtilsPath = require.resolve('../../utilities/charUtils.js');
require.cache[charUtilsPath] = { id: charUtilsPath, filename: charUtilsPath, loaded: true, exports: { RefreshCache() {} } };

const config = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/cmd_ExpCap.js');
const Daily = require('../../database/dailyExpSchema.js');
const Level = require('../../database/levelSchema.js');
const ExpUtils = require('../../utilities/expUtils.js');
const LevelUtils = require('../../utilities/levelUtils.js');
const { createLedger } = require('../../utilities/awards/capTracker.js');
const CapRecordDB = require('../../utilities/awards/capRecordDB.js');
const time = require('../../utilities/awards/time.js');
const { LAYOUT, LEDGER } = require('../../utilities/awards/constants.js');
const { memoryStore } = require('./memoryStore.js');

const ALDER = '100000000000000001';

///
/// Run /expcap for Alder (level 5, a duel cap of 500), and give back the line for each type.
///   daily     the old cap's records (dailyExp)
///   store     the cap record
///   scenes    the setting for scenes. Only "on" uses the cap record
///   click     if given, this button is clicked on the view instead, such as a day button
///   pick      with click, this is picked in the menu with that id. A list picks several
///   on        with click, the view that it is clicked on, as an earlier call gave it back. A pick in the second reset menu needs it
///   staff     whether the one using it is Staff
///   chars     the characters on record. Without it, one called `name`
/// → { duel, scene, resets, description, dayRow, menu, types, choices, embed, rows }: the line of each type, what was deleted from the old cap, the text above
///   the characters, the day buttons as { id: disabled }, or null when they aren't shown, the options of the first menu, those of the menu that
///   asks what to reset (null when it isn't shown), the ids of the buttons that ask whether to remove, and the whole embed and rows of
///   buttons and menus
///
async function expcap(t, { daily = [], store = memoryStore(), scenes = 'off', click = null, pick = null, on = null, staff = true, name = 'Alder', chars = null } = {})
{
	config.FEATURES.AWARDS.SCENE = scenes;
	t.mock.method(Level, 'find', async () => chars ?? [{ name, user: ALDER, level: 5 }]);
	t.mock.method(Daily, 'find', async () => daily);
	t.mock.method(CapRecordDB, 'awardCapDB', () => store);
	const resets = [];
	t.mock.method(ExpUtils, 'resetDailyExp', async (char) => { resets.push(char); });

	let embed = null, components = [];
	const interaction = {
		user: { id: ALDER }, member: { roles: { cache: new Map(staff ? [[config.role.Staff, {}]] : []) } },
		options: { getUser: () => null },
		deferReply: async () => {}, deferUpdate: async () => {},
		editReply: async (reply) => { embed = reply.embeds[0]; components = reply.components; },
	};
	t.mock.method(console, 'log', () => {});	// Each click is logged
	// On a message, discord.js gives each part's id as customId
	const shown = (on?.rows ?? []).map(row => ({ components: row.map(({ custom_id, ...part }) => ({ ...part, customId: custom_id })) }));
	const message = { embeds: [{ footer: { text: ALDER } }], components: shown };
	if (pick)
		await command.select({ ...interaction, customId: click, values: [pick].flat(), message });
	else if (click)
		await command.button({ ...interaction, customId: click, message });
	else
		await command.execute(interaction);

	// The character's field has one line for each type. One from the old cap has its reset below it
	const lines = embed.data.fields[0].value.split('\n- ');
	const find = (type) => lines.find(line => line.includes(`\`${type}\``));
	// The day buttons are the row with Today on it
	const rows = components.map(row => JSON.parse(JSON.stringify(row)).components);
	const days = rows.find(row => row.some(button => button.custom_id.endsWith('.today')));
	const dayRow = days ? Object.fromEntries(days.map(button => [button.custom_id, button.disabled ?? false])) : null;
	const menus = rows.flat().filter(({ options }) => options);
	const values = (list) => list?.options.map(({ value }) => value);
	const menu = values(menus[0]) ?? [];
	const types = values(menus.find(({ custom_id }) => custom_id === id('resettype'))) ?? null;
	const choices = rows.flat().map(button => button.custom_id).filter(name => name?.startsWith(id('delete.')));
	return { duel: find('duel'), scene: find('scene'), resets, description: embed.data.description ?? null, dayRow, menu, types, choices, embed: embed.data, rows };
}

/// The id of one of /expcap's buttons
const id = (name) => `${command.data.name}.${name}`;

/// When the day `ago` days back began, in seconds, as /expcap shows it
const dayStart = (ago) => Math.floor((time.getNextCapReset(Date.now() - ago * time.DAY_MS) - time.DAY_MS) / 1000);

/// The text above the characters: for Staff which day is shown, and for everyone when its caps reset, then the spacer
function above(ago, staff = true)
{
	const reset = dayStart(ago - 1);
	const resets = `⏰ Cap Reset <t:${reset}:F> (<t:${reset}:R>)\n${LAYOUT.SPACER}`;
	return staff ? `📅 Showing the day that began <t:${dayStart(ago)}:F>\n${resets}` : resets;
}

/// A cap record in which a character's duels, or scenes, used `mult` of the exp limit, today or `ago` days back
async function recordWith(mult, ago = 0, store = memoryStore(), type = 'duel', char = 'Alder')
{
	await createLedger({ store }).countAwardAgainstCap({ awardId: `${type}${ago}${char}`, type, closedAt: Date.now() - ago * time.DAY_MS,
		entries: [{ user: ALDER, char, earned: mult }] });
	return store;
}

/// Duels come from the cap record: 0.9 of a level 5 cap is 450 of 500
test('duels come from the cap record', async (t) => {
	const { duel } = await expcap(t, { store: await recordWith(0.9) });
	assert.ok(duel.includes('[`450` / `500`]'), duel);
});

/// The reset is above the characters, once for both types, and not under each line
test('the reset is shown once', async (t) => {
	const store = await recordWith(0.9, 0, await recordWith(2, 0, memoryStore(), 'scene'));
	const { duel, scene, description } = await expcap(t, { store, scenes: 'on', staff: false });
	assert.equal(description, above(0, false));
	assert.ok(!duel.includes('<t:') && !scene.includes('<t:'), `${duel}\n${scene}`);
});

/// A type whose cap is reached gets a lock beside its amount, and only then
test('a reached cap shows a lock', async (t) => {
	const full = await expcap(t, { store: await recordWith(1) });
	assert.ok(full.duel.includes('[`500` / `500`] 🔒'), full.duel);
	const part = await expcap(t, { store: await recordWith(0.9) });
	assert.ok(!part.duel.includes('🔒'), part.duel);
});

/// Without award files, scenes come from the old cap, which has a reset of its own. A duel in there doesn't count
test('the old cap is only read for scenes', async (t) => {
	const reset = new Date(Date.now() + 3600 * 1000);
	const daily = [{ name: 'Alder', type: 'duel', exp: 100, cap: 500, reset }, { name: 'Alder', type: 'scene', exp: 300, cap: 1500, reset }];
	const { duel, scene } = await expcap(t, { daily });
	assert.ok(duel.includes('No Exp Today'), duel);
	assert.ok(scene.includes('[`300` / `1500`]') && scene.includes(`<t:${reset / 1000}:R>`), scene);
});

/// With award files, scenes come from the cap record too: 2 of a level 5 limit is 1000 of the 1500 for a day. One in the old cap doesn't count
test('scenes with award files come from the cap record, also on past days', async (t) => {
	const reset = new Date(Date.now() + 3600 * 1000);
	const daily = [{ name: 'Alder', type: 'scene', exp: 300, cap: 1500, reset }];
	const store = await recordWith(3, 1, await recordWith(2, 0, memoryStore(), 'scene'), 'scene');
	const today = await expcap(t, { daily, store, scenes: 'on' });
	assert.ok(today.scene.includes('[`1000` / `1500`]'), today.scene);
	assert.ok(today.duel.includes('No Exp Today'), today.duel);
	const before = await expcap(t, { store, scenes: 'on', click: id('prev.1') });
	assert.ok(before.scene.includes('[`1500` / `1500`] 🔒'), before.scene);
});

// ── Staff's reset ───────────────────────────────────────────────────────

/// What a reset deletes from the old cap. In DEV its types end in "dev"
const oldCap = (...types) => [{ user: ALDER, name: 'Alder', type: { $in: types.flatMap(type => [type, `${type}dev`]) } }];

/// Three characters: Alder has a duel and a scene today, Birch a duel, and Cedar nothing
const three = ['Alder', 'Birch', 'Cedar'].map(name => ({ name, user: ALDER, level: 5 }));
const threeRecords = async () => recordWith(1, 0, await recordWith(2, 0, await recordWith(1), 'scene'), 'duel', 'Birch');

/// The exp a view shows for a character, as one text
const shownFor = (view, name) => view.embed.fields.find(field => field.name.startsWith(name)).value;

/// Only characters with exp today are listed, with a Cancel, and several can be picked. Picking changes nothing yet, and the picked ones stay marked
test('a reset asks for the characters, and then what to reset', async (t) => {
	const setup = { store: await threeRecords(), scenes: 'on', chars: three };
	const first = await expcap(t, { ...setup, click: id('reset') });
	assert.deepEqual([first.menu, first.types, first.description], [['Alder', 'Birch', '❌ Cancel'], null, above(0)]);
	const second = await expcap(t, { ...setup, click: id('resetchar'), pick: ['Alder', 'Birch'], on: first });
	assert.ok(second.description.startsWith('**What should be reset today'), second.description);
	const { options, max_values } = second.rows.flat().find(({ custom_id }) => custom_id === id('resetchar'));
	assert.deepEqual([options.filter(option => option.default).map(({ value }) => value), max_values], [['Alder', 'Birch'], 3]);
	assert.deepEqual([second.types, second.resets], [['duel', 'scene', 'both', '❌ Cancel'], []]);
	assert.ok(shownFor(second, 'Alder').includes('[`500` / `500`]'));
	assertFits(second);
});

/// Only the types that a picked character has exp for are offered, and Both only with both
test('the second menu leaves out types without exp', async (t) => {
	const { types } = await expcap(t, { store: await threeRecords(), scenes: 'on', chars: three, click: id('resetchar'), pick: 'Birch' });
	assert.deepEqual(types, ['duel', '❌ Cancel']);
});

/// Each choice gives back only its own cap, in the record and in the old cap, for every picked character. The view after it has no menu any more
for (const [choice, picked] of [['duel', ['duel']], ['scene', ['scene']], ['both', ['duel', 'scene']]])
{
	test(`a reset gives back only what was picked: ${choice}`, async (t) => {
		const setup = { store: await threeRecords(), scenes: 'on', chars: three };
		const on = await expcap(t, { ...setup, click: id('resetchar'), pick: ['Alder', 'Birch'] });
		const after = await expcap(t, { ...setup, click: id('resettype'), pick: choice, on });
		for (const type of ['duel', 'scene'])
			assert.equal(after[type].includes('No Exp Today'), picked.includes(type), after[type]);
		assert.equal(shownFor(after, 'Birch').includes('[`500` / `500`]'), !picked.includes('duel'));
		assert.deepEqual(after.resets, ['Alder', 'Birch'].map(name => ({ ...oldCap(...picked)[0], name })));
		assert.deepEqual([after.menu, after.description], [[], above(0)]);
	});
}

/// Characters who weren't picked keep their cap used
test('a reset leaves the other characters alone', async (t) => {
	const setup = { store: await threeRecords(), scenes: 'on', chars: three };
	const on = await expcap(t, { ...setup, click: id('resetchar'), pick: 'Birch' });
	const after = await expcap(t, { ...setup, click: id('resettype'), pick: 'duel', on });
	assert.ok(shownFor(after, 'Alder').includes('[`500` / `500`]'));
	assert.ok(!shownFor(after, 'Birch').includes('[`500` / `500`]'));
});

/// Cancel in either menu shows the plain view again, also when it is picked with a character. The Remove menu has the same Cancel, and removes nobody
test('Cancel resets nothing', async (t) => {
	const store = await recordWith(1);
	t.mock.method(LevelUtils, 'PurgeChar', async () => assert.fail('Nobody should be removed'));
	const on = await expcap(t, { store, click: id('resetchar'), pick: 'Alder' });
	for (const cancel of [{ click: id('resetchar'), pick: ['Alder', '❌ Cancel'] }, { click: id('resettype'), pick: '❌ Cancel', on },
		{ click: id('deletechar'), pick: '❌ Cancel' }])
	{
		const { duel, resets, menu, description } = await expcap(t, { store, ...cancel });
		assert.ok(duel.includes('[`500` / `500`]'), duel);
		assert.deepEqual([resets, menu, description], [[], [], above(0)]);
	}
});

/// The Reset button is off when nobody has exp today. On a past day it stays on, and says so when it is clicked
test('nobody has exp to reset', async (t) => {
	const isOff = ({ rows }) => rows.flat().find(({ custom_id }) => custom_id === id('reset')).disabled ?? false;
	assert.equal(isOff(await expcap(t)), true);
	assert.equal(isOff(await expcap(t, { store: await recordWith(1) })), false);
	assert.equal(isOff(await expcap(t, { click: id('prev.1') })), false);
	const { menu, description } = await expcap(t, { click: id('reset') });
	assert.deepEqual([menu, description], [[], `**Nobody has exp to reset today.**\n${above(0)}`]);
});

/// Others never get these menus, and their ids do nothing if they are sent anyway
test('only Staff can reset', async (t) => {
	const store = await recordWith(1);
	const { menu } = await expcap(t, { store, click: id('resetchar'), pick: 'Alder', staff: false });
	const on = await expcap(t, { store, click: id('resetchar'), pick: 'Alder' });
	const { duel, resets } = await expcap(t, { store, click: id('resettype'), pick: 'both', on, staff: false });
	assert.deepEqual([menu, resets], [[], []]);
	assert.ok(duel.includes('[`500` / `500`]'), duel);
});

/// What was approved stays in the record, only marked, so that it can still be undone
test('a reset keeps the record', async (t) => {
	const store = await recordWith(1);
	const on = await expcap(t, { store, click: id('resetchar'), pick: 'Alder' });
	await expcap(t, { store, click: id('resettype'), pick: 'duel', on });
	const [entry] = store.records.get(`${ALDER}:Alder`).days[time.getDayKey()].awards;
	assert.equal(entry.forgiven, true);
});

// ── Removing a character ────────────────────────────────────────────────

/// Picking a character only asks. Remove then deletes that one, also with a dot in the name, and Cancel deletes nobody
test('Remove asks first', async (t) => {
	const removed = [];
	t.mock.method(LevelUtils, 'PurgeChar', async (char) => { removed.push(char); });
	const name = 'Dr. B. Vale';
	const { choices, description } = await expcap(t, { name, click: id('deletechar'), pick: name, staff: false });
	assert.deepEqual(choices, [id(`delete.yes.${name}`), id('delete.cancel')]);
	assert.ok(description.startsWith(`**Remove ${name}?**`), description);
	const cancelled = await expcap(t, { name, click: id('delete.cancel'), staff: false });
	assert.deepEqual([removed, cancelled.choices, cancelled.description], [[], [], above(0, false)]);
	const after = await expcap(t, { name, click: id(`delete.yes.${name}`), staff: false });
	assert.deepEqual([removed, after.choices], [[{ user: ALDER, name }], []]);
});

// ── More characters than fit ────────────────────────────────────────────

/// Characters on record, all with different names of `length` letters
const many = (count, length = 20) => Array.from({ length: count }, (_, i) => ({ name: String(i + 1).padEnd(length, 'x'), user: ALDER, level: 5 }));

/// Check a view against Discord's limits, which the stand-ins for its library may not check themselves
function assertFits({ embed, rows })
{
	assert.ok(embed.fields.length <= 25, `${embed.fields.length} fields`);
	const text = [embed.title, embed.description, embed.footer.text, ...embed.fields.flatMap(({ name, value }) => [name, value])].join('');
	assert.ok(text.length <= 6000, `${text.length} characters in the embed`);
	for (const { name, value } of embed.fields)
		assert.ok(name.length <= 256 && value.length <= 1024, name);
	assert.ok(rows.length <= 5, `${rows.length} rows`);
	const ids = rows.flat().map(part => part.custom_id);
	assert.equal(new Set(ids).size, ids.length, 'an id is there twice');
	assert.ok(ids.every(name => name.length <= 100), ids.join('\n'));
	for (const { options } of rows.flat().filter(part => part.options))
	{
		assert.ok(options.length >= 1 && options.length <= 25, `${options.length} options`);
		assert.equal(new Set(options.map(({ value }) => value)).size, options.length, 'an option is there twice');
		assert.ok(options.every(({ label, value }) => label.length <= 100 && value.length <= 100), 'an option is too long');
	}
}

/// With 30 characters, 24 are shown and listed, and the view says how many aren't. Long names (75) and every step still fit in Discord's limits
test('30 characters with long names fit in every step', async (t) => {
	const chars = many(30, 75);
	// All of them have a duel and a scene today, so that the reset menus are full
	const store = memoryStore();
	for (const { name } of chars)
		await recordWith(3, 0, await recordWith(1, 0, store, 'duel', name), 'scene', name);
	const all = { chars, store, scenes: 'on' };
	for (const step of [{}, { click: id('reset') }, { click: id('delete') }, { click: id('resetchar'), pick: chars.slice(0, 24).map(({ name }) => name) }, { click: id('deletechar'), pick: chars[0].name }])
	{
		const view = await expcap(t, { ...all, ...step });
		assertFits(view);
		assert.equal(view.embed.fields.length, 25);
		assert.ok(view.embed.fields.at(-1).value.startsWith('-# **6 more not shown.**'), view.embed.fields.at(-1).value);
	}
	for (const which of ['reset', 'delete'])
	{
		const { menu } = await expcap(t, { ...all, click: id(which) });
		assert.deepEqual([menu.length, menu.at(-1)], [25, '❌ Cancel']);
	}
});

/// 24 characters all fit, so nothing is said about others
test('24 characters are all shown', async (t) => {
	const { embed } = await expcap(t, { chars: many(24) });
	assert.equal(embed.fields.length, 25);
	assert.ok(!embed.fields.at(-1).value.includes('not shown'));
});

/// A name on record twice would make Discord refuse the menu, so it is listed once. A player without characters only gets Cancel
test('a name on record twice is listed once', async (t) => {
	const [char] = many(1);
	const twice = await expcap(t, { chars: [char, { ...char, level: 3 }], click: id('delete') });
	assertFits(twice);
	assert.deepEqual(twice.menu, [char.name, '❌ Cancel']);
	const none = await expcap(t, { chars: [], click: id('delete') });
	assert.deepEqual(none.menu, ['❌ Cancel']);
});

// ── Staff's day buttons ─────────────────────────────────────────────────

/// Staff see which day is shown, and the day buttons. Today can't go forward, but can go back
test('Staff see today with the day buttons', async (t) => {
	const { description, dayRow } = await expcap(t);
	assert.equal(description, above(0));
	assert.deepEqual(dayRow, { [id('prev.1')]: false, [id('today')]: true, [id('next.0')]: true });
});

/// Prev shows yesterday from the cap record. Scenes without award files aren't in the record, so they have no past days
test('Prev shows the day before from the cap record', async (t) => {
	const store = await recordWith(0.5, 1, await recordWith(0.9));
	const { duel, scene, description, dayRow } = await expcap(t, { store, click: id('prev.1') });
	assert.ok(duel.includes('[`250` / `500`]'), duel);
	assert.ok(scene.includes('Not kept for past days'), scene);
	assert.equal(description, above(1));
	assert.deepEqual(dayRow, { [id('prev.2')]: false, [id('today')]: false, [id('next.0')]: false });
});

/// A past day without duels says so, rather than "today"
test('a past day without duels', async (t) => {
	const { duel } = await expcap(t, { click: id('prev.3') });
	assert.ok(duel.includes('No Exp That Day'), duel);
});

/// The record keeps LEDGER.DAYS_KEPT days, so Prev stops at the oldest
test('Prev stops at the oldest day the record keeps', async (t) => {
	const oldest = LEDGER.DAYS_KEPT - 1;
	const { description, dayRow } = await expcap(t, { click: id(`prev.${oldest}`) });
	assert.equal(description, above(oldest));
	assert.equal(dayRow[id(`prev.${oldest + 1}`)], true);
});

/// Others don't get the buttons, and a day button's id sent anyway shows today
test('only Staff can look at past days', async (t) => {
	const store = await recordWith(0.5, 1, await recordWith(0.9));
	const { duel, description, dayRow } = await expcap(t, { store, click: id('prev.1'), staff: false });
	assert.ok(duel.includes('[`450` / `500`]'), duel);
	assert.equal(description, above(0, false));
	assert.equal(dayRow, null);
});
