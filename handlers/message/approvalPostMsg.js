///
/// Cleans up after a deleted DM approval post. If a decision on it was cut off part way, its rewardStatus record is deleted too:
/// the record is only there so that another click on the post can finish the decision, and nobody can click a deleted post.
/// The cap records (rewardLedger) are left alone, because exp that was given still counts.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { reportFault } = require('../../utilities/awards/report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../utilities/awards/statusRecordDB.js');

/// The channel the approval posts are in, the same one as in funcsDuel.js
const APPROVAL_CHANNEL = config.DEV ? config.debug.dmPing : config.chan.dmPing;

/// Only messages in the approval channel. Of a post from before the last restart, only the ids are known, so it can't be told from
/// the channel's other messages. That is fine, as those have no record to delete. This is only asked about deleted messages, because
/// there is no function here for new or edited ones (utilities/messageHandlers.js)
///
async function shouldHandle(client, message)
{
	return message.channelId === APPROVAL_CHANNEL;
}

/// Delete the post's record. Nothing happens if it has none. If it fails, the debug channel is told, as for any other award fault
async function handleDelete(client, message)
{
	try
	{
		await StatusRecordDB.awardStatusDB().deleteStatus(message.id);
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, step: 'delete', data: { awardId: message.id } });
	}
}

module.exports = {
	name: 'approvalPostMsg',
	bot: true,
	menu: false,
	shouldHandle: shouldHandle,
	handleDelete: handleDelete
};
