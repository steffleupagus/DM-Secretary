/// Tests for /expcap with the cap record: what it shows for duels and scenes, and Staff's reset. The databases are stand-ins.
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
///   resetId   if given, Staff then click Reset Daily Exp on this character instead
///   click     if given, this button is clicked on the view instead, such as a day button
///   staff     whether the one using it is Staff
/// → { duel, scene, resets, description, dayRow }: the line of each type, who the old cap's reset was for, the text above the characters,
///   and the day buttons as { id: disabled }, or null when they aren't shown
///
async function expcap(t, { daily = [], store = memoryStore(), scenes = 'off', resetId = null, click = null, staff = true } = {})
{
	config.FEATURES.AWARDS.SCENE = scenes;
	t.mock.method(Level, 'find', async () => [{ name: 'Alder', user: ALDER, level: 5 }]);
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
	const message = { embeds: [{ footer: { text: ALDER } }] };
	if (resetId)
		await command.button({ ...interaction, customId: resetId, values: ['Alder'], message });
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
	return { duel: find('duel'), scene: find('scene'), resets, description: embed.data.description ?? null, dayRow };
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

/// A cap record in which Alder's duels, or scenes, used `mult` of the exp limit, today or `ago` days back
async function recordWith(mult, ago = 0, store = memoryStore(), type = 'duel')
{
	await createLedger({ store }).countAwardAgainstCap({ awardId: `${type}${ago}`, type, closedAt: Date.now() - ago * time.DAY_MS,
		entries: [{ user: ALDER, char: 'Alder', earned: mult }] });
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

/// Staff's reset gives the cap for scenes back as well
test('a reset gives both caps back', async (t) => {
	const store = await recordWith(1, 0, await recordWith(2, 0, memoryStore(), 'scene'));
	const { duel, scene } = await expcap(t, { store, scenes: 'on', resetId: id('resetchar') });
	assert.ok(duel.includes('No Exp Today') && scene.includes('No Exp Today'), `${duel}\n${scene}`);
});

/// Staff's reset clears the old cap as before, and gives the full duel cap back in the record without deleting what was approved
test('a reset gives the duel cap back and keeps the record', async (t) => {
	const store = await recordWith(1);
	const { duel, resets } = await expcap(t, { store, resetId: `${command.data.name}.resetchar` });
	assert.ok(duel.includes('No Exp Today'), duel);
	assert.deepEqual(resets, [{ user: ALDER, name: 'Alder' }]);
	const [entry] = store.records.get(`${ALDER}:Alder`).days[time.getDayKey()].awards;
	assert.equal(entry.forgiven, true);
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
