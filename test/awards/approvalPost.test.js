/// Tests for deleting an approval post: its record of a decision in progress goes too, and nothing else. No Discord or database.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const messageDelete = require('../../handlers/events/messageDelete.js');
const handler = require('../../handlers/message/approvalPostMsg.js');
const CapRecordDB = require('../../utilities/awards/capRecordDB.js');
const StatusRecordDB = require('../../utilities/awards/statusRecordDB.js');
const { memoryStatus } = require('./memoryStore.js');

const APPROVALS = config.DEV ? config.debug.dmPing : config.chan.dmPing;
const POST = '600000000000000001', OTHER_POST = '600000000000000002';

///
/// Delete a message the way the bot hears of it, with a decision in progress on both posts. The cap records can't be used: trying
/// to is an error, which would end up in `debug`.
///   message       the deleted message. One from before the last restart has no author
///   removeFails   how many deletes of a record fail first
/// → { left, debug }: the posts that still have a record, and what was posted to the debug channel
///
async function deletePost(t, { id = POST, channelId = APPROVALS, author = { bot: true } } = {}, { removeFails = 0 } = {})
{
	const status = memoryStatus({ removeFails });
	for (const awardId of [POST, OTHER_POST])
		await status.startStatus({ awardId, action: 'approve', by: '1', at: 0 });
	t.mock.method(StatusRecordDB, 'awardStatusDB', () => status);
	t.mock.method(CapRecordDB, 'awardCapDB', () => { throw new Error('The cap records were used'); });
	t.mock.method(console, 'error', () => {});	// Faults are logged too

	const debug = [];
	const client = { messageHandlers: [handler], channels: { fetch: async () => ({ send: async (post) => { debug.push(post); } }) } };
	await messageDelete.execute(client, { id, channelId, author });
	return { left: [...status.records.keys()], debug };
}

/// Only the deleted post's record goes, also when the bot no longer knows who wrote the post
test('deleting an approval post deletes its record', async (t) => {
	for (const author of [{ bot: true }, null])
	{
		const { left, debug } = await deletePost(t, { author });
		assert.deepEqual([left, debug], [[OTHER_POST], []]);
	}
});

/// A message without a record, or one in another channel, changes nothing
test('deleting any other message deletes no record', async (t) => {
	for (const message of [{ id: '700000000000000001' }, { channelId: '700000000000000002' }])
		assert.deepEqual((await deletePost(t, message)).left, [POST, OTHER_POST]);
});

/// If the database fails, the debug channel hears of it
test('a record that can\'t be deleted is reported', async (t) => {
	const { left, debug } = await deletePost(t, {}, { removeFails: 1 });
	assert.deepEqual([left, debug.length], [[POST, OTHER_POST], 1]);
});
