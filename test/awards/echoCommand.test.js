/// /awardecho tests: which clicks the command handles itself. The pipeline is a stand-in here.
const test = require('node:test');
const assert = require('node:assert/strict');

const command = require('../../handlers/commands/testcmd_AwardEcho.js');
const Awards = require('../../utilities/awards/index.js');

test('clicks on the pipeline\'s own questions are left alone', async (t) => {
	const handle = t.mock.method(Awards, 'handleComponent', async () => {});
	// Step mode's buttons and the confirmation's 👍: whoever asked is waiting for these, and a second response would fail
	for (const customId of ['next', 'stop', '👍'])
		await command.button({ customId });
	assert.equal(handle.mock.callCount(), 0);
});

test('clicks on the award\'s buttons go to the pipeline', async (t) => {
	const handle = t.mock.method(Awards, 'handleComponent', async () => {});
	const click = { customId: 'awardecho.approve' };
	await command.button(click);
	// Passed on once, unchanged, as the echo type
	assert.deepEqual(handle.mock.calls.map(c => c.arguments), [['_echo', click]]);
});
