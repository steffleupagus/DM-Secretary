///
/// What a player's choice on Assign NPC XP gives, for a scene with an award file: exp for one of their characters, or RPP. assignNPC in funcsScene.js
/// asks the questions and changes the exp log post.
///
/// Both work on the approval post, which is locked meanwhile, so that a DM can't undo the scene halfway. Undo (approval.js) takes both back.
///
const Mutex = require('../../../mutexUtils.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { payAwardRpp } = require('../../payout.js');
const { calcSceneExp } = require('../../rules/exp.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { calcCappedExp } = require('./approval.js');

///
/// Lock the approval post, and give something if its scene is still approved.
/// @message: The approval post
/// @logId: The exp log post that was clicked
/// @give: Does the work. Gets the award, read fresh
/// → what `give` gives back. null if the scene was undone, or a DM is changing it right now: then nothing was given
///
async function giveIfApproved(message, logId, give)
{
	if (Mutex.test(message.id))
		return null;
	Mutex.lock(message.id);
	try
	{
		// An undone scene has no decision, and one that was approved again has another exp log post
		const award = await readAwardForChange(message);
		return award.decision?.log?.id === logId ? await give(award) : null;
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Count the exp of an NPC against the daily cap of the character that a player gave it to, on the day the scene was closed. It is counted under the
/// NPC's name, next to what the character may have earned in the scene. Undo frees both.
/// @message, @logId: As for giveIfApproved
/// @npc: The NPC's name in the award
/// @to: Who gets the exp, and how much the NPC adds for them: { user, char, level, mult }
/// @markStarted: Called just before anything is counted, to note that it started
/// → capped, as for countSceneAgainstCap in approval.js. null as for giveIfApproved
///
async function countNPCAgainstCap(message, logId, npc, { user, char, level, mult }, markStarted)
{
	return await giveIfApproved(message, logId, async (award) =>
	{
		await markStarted();
		// Levels 0-2 can't earn exp, so they use none of the cap
		const xp = calcSceneExp(level, mult), earned = xp > 0 ? mult : 0;
		const [counted] = await createLedger().countAwardAgainstCap({ awardId: message.id, type: 'scene', closedAt: award.loggedAt,
			entries: [{ user, char, earned, pid: `${user}:${npc}` }] });
		return calcCappedExp(level, xp, earned, counted);
	});
}

///
/// Pay a player the RPP they took for an NPC, and save it in the award file, where Undo finds it.
/// @message, @logId: As for giveIfApproved
/// @index: The NPC's place in the award's list of characters
/// @amount: The RPP
/// @markStarted: Called just before the payment, to note that it started
/// → true once it is paid. null as for giveIfApproved. Throws if the payment fails. Then the player can click again
///
async function payNPCRpp(message, logId, index, amount, markStarted)
{
	return await giveIfApproved(message, logId, async (award) =>
	{
		const { user, char, reward } = award.participants[index];
		await markStarted();
		try
		{
			await payAwardRpp({ awardId: message.id, type: 'scene', closedAt: award.loggedAt, entries: [{ user, char, amount }] });
		}
		catch (error)
		{
			// Nothing was given, so take the mark off again. Otherwise the button would refuse every later click
			await StatusRecordDB.awardStatusDB().deleteStatus(logId);
			throw error;
		}
		// Only the file changes: the approval post still says what the scene earned
		reward.rpp.paid = amount;
		await saveAwardToPost(message, award, {});
		return true;
	});
}

module.exports = { countNPCAgainstCap, payNPCRpp };
