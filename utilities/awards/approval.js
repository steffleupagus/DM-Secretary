///
/// The DM approval post of a duel, with its award in a file. Used by funcsDuel.js when config.FEATURES.AWARDS.DUEL is "on".
///
const { reportFault } = require('./report.js');
const { awardDuel } = require('./shadow.js');
const { toFile } = require('./store.js');

///
/// Send the approval post with the award file on it. Never throws: the duel is already closed by now, so the post has to reach
/// the DMs either way.
/// Works in two steps: work out the award, then send the post with its file.
/// @channel: The DMs' channel
/// @post: The post as the live bot wrote it
/// @closed, @details: The duel, see awardDuel in shadow.js
/// → the sent message, or null if it couldn't be sent with a file. The live bot then sends the post without one
///
async function sendWithAward(channel, post, { client, closed, details })
{
	// If there is none, awardDuel has already told the debug channel why
	const award = await awardDuel(client, closed, details);
	if (!award)
		return null;
	try
	{
		return await channel.send({ ...post, files: [toFile(award)] });
	}
	catch (error)
	{
		// For example, the bot isn't allowed to attach files in that channel
		await reportFault(error, { client, type: 'duel', channel: closed.channel, step: 'send', award });
		return null;
	}
}

module.exports = { sendWithAward };
