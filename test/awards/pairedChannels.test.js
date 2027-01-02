/// Tests for paired channels, whose scenes count as one: finding a channel's partner (utilities/channelUtils.js), and the pairs in the configs.
/// Discord is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChanUtils = require('../../utilities/channelUtils.js');

const INN = '200000000000000001', CELLAR = '200000000000000002', MARKET = '200000000000000003', THREAD = '200000000000000009';

/// A server where the inn and its cellar are paired, and the market isn't → its channels by id, with a thread in the inn
function makeChannels(t)
{
	const pairs = config.pairChannels;
	config.pairChannels = [{ NAME: 'Inn and Cellar', CHANNELS: [INN, CELLAR] }];
	t.after(() => { config.pairChannels = pairs; });

	const channels = {}, guild = { channels: { fetch: async (id) => channels[id] ?? Promise.reject(new Error('Unknown Channel')) } };
	for (const id of [INN, CELLAR, MARKET])
		channels[id] = { id, guild, isThread: () => false };
	channels[THREAD] = { id: THREAD, guild, isThread: () => true, parent: channels[INN] };
	return channels;
}

/// The ids of a channel's partners
const partnersOf = async (channel) => (await ChanUtils.getPairedRPChannel(channel)).map(({ id }) => id);

test('a pair is found from both channels, and other channels have no partner', async (t) =>
{
	const channels = makeChannels(t);
	assert.deepEqual([await partnersOf(channels[INN]), await partnersOf(channels[CELLAR]), await partnersOf(channels[MARKET])], [[CELLAR], [INN], []]);
});

// Nothing says which thread of the partner it would belong to
test('a thread in a paired channel has no partner', async (t) =>
{
	assert.deepEqual(await partnersOf(makeChannels(t)[THREAD]), []);
});

test('a partner that can\'t be read is an error, not a channel without a partner', async (t) =>
{
	const channels = makeChannels(t);
	delete channels[CELLAR];
	await assert.rejects(ChanUtils.getPairedRPChannel(channels[INN]), /Unknown Channel/);
});

// The pairs are typed in by hand, so this finds the mistakes before the bot does. A pair with both ids empty isn't filled in yet, which is fine
for (const name of ['_config', 'dev_config'])
{
	test(`the pairs in ${name}.json can be used`, () =>
	{
		const { pairChannels, duelChannels } = require(`../../config/${name}.json`);
		const filledIn = pairChannels.filter(({ CHANNELS }) => CHANNELS?.length !== 2 || CHANNELS.some(id => id !== ''));
		const duelIds = duelChannels.flatMap(({ RP, MECHANICS }) => [RP, MECHANICS]);
		for (const { NAME, CHANNELS } of filledIn)
		{
			assert.equal(CHANNELS?.length, 2, `${NAME} needs two channels`);
			assert.ok(CHANNELS.every(id => /^\d{17,20}$/.test(id)), `${NAME} has an id that isn't one. Ids are numbers in quotes`);
			assert.ok(!CHANNELS.some(id => duelIds.includes(id)), `${NAME} has a duel channel`);
		}
		const ids = filledIn.flatMap(({ CHANNELS }) => CHANNELS);
		assert.equal(new Set(ids).size, ids.length, 'A channel is in two pairs, or paired with itself');
	});
}
