///
/// Undo on a scene that was closed too long ago for the bot to take its RPP back (undoScene in approval.js uses this).
///
/// What was paid is noted in the cap record, which is cleared after LEDGER.DAYS_KEPT days. After that, only a Builder can undo a scene that paid
/// RPP, and the bot moves none of it: it lists what to take back by hand, before the Undo and after it, and in the debug channel. A scene that paid
/// no RPP has nothing to fix, so any DM can undo it at any time, like a duel.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const Utils = require('../../../utilFuncs.js');
const { askToConfirm } = require('../../approvalPrompts.js');
const { LEDGER } = require('../../constants.js');
const { CLICK_REPLY } = require('../../replies.js');
const time = require('../../time.js');

/// Who can undo such a scene
const LATE_UNDO_ROLES = [config.role.Builder];

/// How many days ago a scene was closed, on the cap's clock
const getDaysSinceClosed = (award) => time.getCapDayAge(time.getDayKey(award.loggedAt));

///
/// The RPP that has to be taken back by hand if a scene is undone now, from its award file.
/// → [{ user, char, amount }]. Empty if the scene paid none, or is recent enough for the bot to do it
///
function getRppToFixByHand(award)
{
	if (getDaysSinceClosed(award) < LEDGER.DAYS_KEPT)
		return [];
	return award.participants.map(({ user, char, reward }) => ({ user, char, amount: reward.rpp.paid })).filter(({ amount }) => amount > 0);
}

/// Whether whoever clicked may undo a scene whose RPP has to be taken back by hand
function canUndoLate(member)
{
	return Utils.hasAnyRole(member, LATE_UNDO_ROLES);
}

/// Show the Builder what they will have to do by hand, and ask whether to go on. → true or false
async function askLateUndo(interaction, award)
{
	return await askToConfirm(interaction, buildManualSteps(award), 'Undo anyway');
}

/// What has to be done by hand, in words. @award: The award as it was before the Undo
function buildManualSteps(award)
{
	return CLICK_REPLY.SCENE_LATE_UNDO.MANUAL_STEPS(getDaysSinceClosed(award), getRppToFixByHand(award));
}

///
/// Keep the list in the debug channel after the Undo, because the reply to the click goes away. Never throws: the scene is undone by then, and the
/// Builder has the list too.
/// @interaction: The click on Undo
/// @text: The list, from buildManualSteps
///
async function postManualSteps({ client, user, message }, text)
{
	try
	{
		const channel = await client.channels.fetch(config.debug.scene);
		await channel.send({ embeds: [{ title: 'Late Undo: RPP to take back by hand', description: `${text}\n\nUndone by <@${user.id}> · [Post](${message.url})` }],
			allowedMentions: { parse: [] } });		// Names are for reading: never ping anyone
	}
	catch (error)
	{
		console.error('Could not post the late Undo:', error);
	}
}

module.exports = { askLateUndo, buildManualSteps, canUndoLate, getRppToFixByHand, postManualSteps };
