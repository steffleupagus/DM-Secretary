/// Tests for /expcap with the new cap record: what it shows for duels and scenes, and Staff's reset. The databases are stand-ins.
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
const { createLedger } = require('../../utilities/awards/ledger.js');
const LedgerStore = require('../../utilities/awards/ledgerStore.js');
const time = require('../../utilities/awards/time.js');
const { memoryStore } = require('./memoryStore.js');

const ALDER = '100000000000000001';

///
/// Run /expcap for Alder (level 5, a duel cap of 500), and give back the line for each type.
///   setting   config.FEATURES.AWARDS.DUEL: "on" reads duels from the cap record
///   daily     the old cap's records (dailyExp)
///   store     the cap record
///   resetId   if given, Staff then click Reset Daily Exp on this character instead
/// → { duel, scene, resets }: the line of each type, and who the old cap's reset was for
///
async function expcap(t, { setting = 'on', daily = [], store = memoryStore(), resetId = null } = {})
{
	// Put the setting back afterwards: every test shares the config
	const before = config.FEATURES.AWARDS.DUEL;
	config.FEATURES.AWARDS.DUEL = setting;
	t.after(() => { config.FEATURES.AWARDS.DUEL = before; });
	t.mock.method(Level, 'find', async () => [{ name: 'Alder', user: ALDER, level: 5 }]);
	t.mock.method(Daily, 'find', async () => daily);
	t.mock.method(LedgerStore, 'mongoStore', () => store);
	const resets = [];
	t.mock.method(ExpUtils, 'resetDailyExp', async (char) => { resets.push(char); });

	let embed = null;
	const interaction = {
		user: { id: ALDER }, member: { roles: { cache: new Map([[config.role.Staff, {}]]) } },
		options: { getUser: () => null },
		deferReply: async () => {}, deferUpdate: async () => {},
		editReply: async (reply) => { embed = reply.embeds[0]; },
	};
	if (resetId)
		await command.button({ ...interaction, customId: resetId, values: ['Alder'], message: { embeds: [{ footer: { text: ALDER } }] } });
	else
		await command.execute(interaction);

	// The character's field has one line for each type, each with its reset below it
	const lines = embed.data.fields[0].value.split('\n- ');
	const find = (type) => lines.find(line => line.includes(`\`${type}\``));
	return { duel: find('duel'), scene: find('scene'), resets };
}

/// A cap record in which Alder's duels today used `mult` of the day's cap
async function recordWith(mult)
{
	const store = memoryStore();
	await createLedger({ store }).charge({ awardId: 'A', type: 'duel', closedAt: Date.now(),
		entries: [{ user: ALDER, char: 'Alder', earned: mult }] });
	return store;
}

/// With the setting on, duels come from the cap record: 0.9 of a level 5 cap is 450 of 500, resetting at the cap's midnight
test('duels come from the cap record', async (t) => {
	const { duel } = await expcap(t, { store: await recordWith(0.9) });
	const reset = Math.floor(time.nextReset() / 1000);
	assert.ok(duel.includes('[`450` / `500`]') && duel.includes(`<t:${reset}:R>`), duel);
});

/// A duel in the old cap doesn't count while the setting is on, and does while it isn't. Scenes always come from the old cap
test('the old cap is read for scenes, and for duels only with the setting off', async (t) => {
	const reset = new Date(Date.now() + 3600 * 1000);
	const daily = [{ name: 'Alder', type: 'duel', exp: 100, cap: 500, reset }, { name: 'Alder', type: 'scene', exp: 300, cap: 1500, reset }];
	const on = await expcap(t, { daily });
	assert.ok(on.duel.includes('No Exp Today'), on.duel);
	assert.ok(on.scene.includes('[`300` / `1500`]'), on.scene);

	const off = await expcap(t, { setting: 'off', daily, store: await recordWith(0.9) });
	assert.ok(off.duel.includes('[`100` / `500`]'), off.duel);
});

/// Staff's reset clears the old cap as before, and gives the full duel cap back in the record without deleting what was approved
test('a reset gives the duel cap back and keeps the record', async (t) => {
	const store = await recordWith(1);
	const { duel, resets } = await expcap(t, { store, resetId: `${command.data.name}.resetchar` });
	assert.ok(duel.includes('No Exp Today'), duel);
	assert.deepEqual(resets, [{ user: ALDER, name: 'Alder' }]);
	const [entry] = store.records.get(`${ALDER}:Alder`).days[time.dayKey()].awards;
	assert.equal(entry.forgiven, true);
});
