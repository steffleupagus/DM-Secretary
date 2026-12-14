/// delivery.js tests: where messages go and who they may ping. DEV shares the real server, so a mistake here would reach
/// real players. Each mode is loaded on its own, because the config is picked when the file loads.
const test = require('node:test');
const assert = require('node:assert/strict');

const FILE = require.resolve('../../utilities/awards/delivery.js');

/// Load delivery.js with the config of one mode ('' = the live bot, 'dev' = DEV), then put everything back
function load(mod)
{
	const { mod: before } = process.env, cached = require.cache[FILE];
	process.env.mod = mod;
	delete require.cache[FILE];
	try { return { config: require(`../../config/${mod}_config.json`), delivery: require(FILE) }; }
	finally
	{
		// Setting an environment variable to undefined would store the text "undefined"
		if (before === undefined)
			delete process.env.mod;
		else
			process.env.mod = before;
		// Other code keeps the copy it already had
		if (cached)
			require.cache[FILE] = cached;
		else
			delete require.cache[FILE];
	}
}

const REAL = { type: 'duel', dryRun: false }, DRY = { type: 'duel', dryRun: true };

test('the live bot posts in the real channels and pings', () => {
	const { config, delivery } = load('');
	assert.equal(delivery.LOG_CHANNEL, config.chan.xpLog);
	assert.equal(delivery.dmChannelId(REAL), config.chan.dmPing);
	assert.deepEqual(delivery.allowedMentions(REAL, ['u1']), { users: ['u1'] });
	assert.equal(delivery.rolePing(REAL, ['1', '2']), '<@&1> <@&2>');
	assert.equal(delivery.userPing(REAL, ['1', '2']), '<@1> <@2>');
	assert.equal(delivery.hasButtons(REAL), true);
});

test('a dry run of the live bot stays in the debug channel, pings nobody and has no buttons', () => {
	const { config, delivery } = load('');
	assert.equal(delivery.dmChannelId(DRY), config.debug.duel);
	assert.deepEqual(delivery.allowedMentions(DRY, ['u1']), { users: [] });
	assert.equal(delivery.rolePing(DRY, ['1', '2']), '<~&1> <~&2>');
	assert.equal(delivery.userPing(DRY, ['1', '2']), '<~1> <~2>');
	// They would charge and pay for real
	assert.equal(delivery.hasButtons(DRY), false);
});

test('DEV never pings or uses the real channels, and always has buttons', () => {
	const { config, delivery } = load('dev');
	assert.equal(delivery.LOG_CHANNEL, config.debug.xpLog);
	assert.equal(delivery.dmChannelId(REAL), config.debug.dmPing);
	assert.equal(delivery.dmChannelId(DRY), config.debug.duel);
	for (const ctx of [REAL, DRY])
	{
		assert.deepEqual(delivery.allowedMentions(ctx, ['u1']), { users: [] });
		assert.equal(delivery.rolePing(ctx, ['1']), '<~&1>');
		assert.equal(delivery.userPing(ctx, ['1']), '<~1>');
		assert.equal(delivery.hasButtons(ctx), true);
	}
});
