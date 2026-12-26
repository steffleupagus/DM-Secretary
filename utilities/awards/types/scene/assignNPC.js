///
/// The Assign NPC XP button on a scene's exp log post, for a scene with an award file: the NPC's player gives its exp to one of their characters,
/// or takes RPP for it. Each NPC gets one choice, whether the player or Staff makes it. assignNPC in funcsScene.js sends the clicks here (chooseForNPC).
///
/// The choice is saved in the award file, and the exp log post is made again from that (logPost.js). A choice is given in this order: count the exp or
/// pay the RPP, save the file, change the exp log post, remove the waiting note. If it is cut off before the file is saved, the NPC still waits, and the
/// next choice first takes back what this one gave. If it is cut off after that, the next click does the rest.
/// The approval post is locked meanwhile, so that a DM can't undo the scene halfway. Undo (approval.js) takes everything back.
///
/// countNPCAgainstCap and payNPCRpp are for scenes that were approved before choices were saved in the file. Their NPCs have no mark (reassign),
/// and assignNPC in funcsScene.js does the rest for them. Scene 10 removes both.
///
const { EmbedBuilder } = require('discord.js');
const CharUtils = require('../../../charUtils.js');
const Mutex = require('../../../mutexUtils.js');
const Prompt = require('../../../promptUtils.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { ASSIGN, COMMAND_CANCELED, LEVEL, MULT, ROLEPLAY } = require('../../constants.js');
const { assignUnknownCharacter } = require('../../participants/prompts.js');
const { payAwardRpp, takeBackNotedRpp } = require('../../payout.js');
const { fetchMessage } = require('../../posts.js');
const { CLICK_REPLY } = require('../../replies.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcAddedMult } = require('../../rules/reassign.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { calcCappedExp } = require('./calc.js');
const { buildSceneLogPost } = require('./logPost.js');

/// Whether an NPC still waits for its player's choice
const isWaiting = (p) => p.reassign?.to === null;

///
/// Let a player choose what happens to the exp of their NPC. Staff and Moderators can choose for anyone.
/// Works in three steps: find the NPCs that still wait, ask, then give what was chosen (giveChoice). Without an answer, nothing changes.
/// @interaction: The click on Assign NPC XP, already answered (deferReply)
/// @message: The approval post
/// @award: Its award, as it was read for this click
/// @isStaff: Whether Staff or a Moderator clicked
///
async function chooseForNPC(interaction, message, award, isStaff)
{
	const { client, user } = interaction, logId = interaction.message.id;
	// Also takes away the menus of the question
	const reply = async (text) => { await interaction.editReply({ content: '', embeds: [new EmbedBuilder().setDescription(text)], components: [] }); };

	const own = award.participants.filter(p => p.reassign && (isStaff || p.user === user.id));
	const waiting = own.filter(isWaiting);
	if (!own.length)
		return await reply(CLICK_REPLY.SCENE_CHOICE.NONE_WAITING);
	if (!waiting.length)
	{
		// The post may not show the last choice yet, if that was cut off
		await giveIfApproved(message, logId, (fresh) => showChoices(client, message, fresh));
		return await reply(CLICK_REPLY.SCENE_CHOICE.ALREADY_CHOSEN);
	}

	const npc = waiting.length > 1 ? await askWhichNPC(interaction, waiting) : waiting[0];
	const target = npc && await askReceiver(interaction, npc);
	if (!target)
		return await reply(CLICK_REPLY.COMMON.NOTHING_CHANGED);
	const text = await giveIfApproved(message, logId, (fresh) => giveChoice(client, message, fresh, npc, target, user.id));
	await reply(text ?? CLICK_REPLY.SCENE_CHOICE.UNDONE);
}

///
/// Ask which of several NPCs the choice is for.
/// @waiting: The NPCs that still wait, from the award
/// → one of them, or null if it was cancelled or not answered
///
async function askWhichNPC(interaction, waiting)
{
	const list = waiting.map(({ user, char }) => ` • \`${char}\` <@${user}>`).join('\n');
	const embed = new EmbedBuilder().setDescription(`${CLICK_REPLY.SCENE_CHOICE.WHICH_NPC}\n${list}`);
	// An option's value is its place in the list, because two players can have an NPC with the same name
	const options = waiting.map(({ char }, i) => Prompt.createSelectOption(char.slice(0, 100), '', String(i)));
	const cancel = Prompt.createSelectOption('❌ Cancel', '', 'null');
	const select = Prompt.createSelectRow(interaction.id + interaction.customId, [...options, cancel], 1, 1, 'Select an NPC...');
	const prompt = await interaction.editReply({ embeds: [embed], components: [select] });
	const answer = await Prompt.collectAllInteractions(prompt, {}, null);
	return waiting[answer?.[0]] ?? null;
}

///
/// Ask who gets an NPC's exp: one of the player's characters who can earn exp, or nobody, for RPP.
/// → { name, level }: the character, or level LEVEL.NPC for RPP. null if it was cancelled or not answered
///
async function askReceiver(interaction, { user, char })
{
	const canEarn = ({ level }) => level >= ASSIGN.MIN_LEVEL && level <= ASSIGN.MAX_LEVEL;
	const { match, matches } = await CharUtils.findClosestMatch(char, user, true) ?? {};
	try
	{
		// t says that it is an NPC, so that Default can be RPP
		const answer = await assignUnknownCharacter(interaction, { name: char, char, user, t: true, matches: (matches ?? []).filter(canEarn),
			match: match && canEarn(match) ? match : null }, true);
		return answer === 'npc' ? { name: ASSIGN.RPP, level: LEVEL.NPC } : answer;
	}
	catch (error)
	{
		if (error?.message === COMMAND_CANCELED)
			return null;
		throw error;
	}
}

///
/// Give what was chosen for an NPC, save it in the award file, and show it. Only called through giveIfApproved. Throws if a payment or a save fails.
/// Then the NPC still waits, and the player can click again.
/// @message: The approval post
/// @award: The award, read fresh. It is changed
/// @npc: Whose exp it is: { user, char }
/// @target: Who gets it, from askReceiver
/// @by: Who chose. If that was Staff, the player's one choice is used just the same
/// → what to tell them. null if the exp log post is gone, because the scene is being undone: then nothing was given
///
async function giveChoice(client, message, award, { user, char }, target, by)
{
	const log = await fetchMessage(client, award.decision.log);
	if (!log)
		return null;
	const npc = award.participants.find(p => p.user === user && p.char === char);
	if (!npc || !isWaiting(npc))
		return CLICK_REPLY.SCENE_CHOICE.ALREADY_CHOSEN;

	// A choice that was cut off before it was saved may have counted exp already, perhaps for another character
	const ledger = createLedger(), id = { awardId: message.id, type: 'scene', closedAt: award.loggedAt };
	await ledger.refundNPCCap({ awardId: message.id, user, npc: char });

	let given = null, what = '';
	if (target.level === LEVEL.NPC)
	{
		// Paid already, if only the save was cut off: then this pays nothing more
		const amount = npc.mult * ROLEPLAY.RPP_MULT;
		await payAwardRpp({ ...id, entries: [{ user, char, amount }] });
		npc.reward.rpp.paid = amount;
		given = { mult: npc.mult };
		what = `${char} → RPP · ${amount} RPP`;
	}
	else
	{
		await takeBackNotedRpp({ ...id, users: [user], npc: char });
		const mult = calcAddedMult(npc.rp, getPaidRoleplay(award, user, target.name), MULT.SCENE);
		const [cap] = await ledger.countAwardAgainstCap({ ...id, entries: [{ user, char: target.name, earned: mult, pid: `${user}:${char}` }] });
		const { xp } = calcCappedExp(target.level, calcSceneExp(target.level, mult), mult, cap);
		given = { mult, xp, cap };
		what = `${char} → ${target.name} · ${xp} exp`;
	}
	npc.reassign = { to: target.name, toLevel: target.level, ...given, at: Date.now(), by, playerUsed: true };
	// Only the file changes: the approval post still says what the scene earned
	await saveAwardToPost(message, award, {});
	await showChoices(client, message, award);
	return `**${what}**\n[Updated](${log.url})`;
}

/// The roleplay that a character already got exp for in this scene: their own, and that of NPCs given to them
function getPaidRoleplay(award, user, char)
{
	return award.participants.filter(p => p.user === user && (p.reassign?.toLevel > LEVEL.NPC ? p.reassign.to === char : p.char === char && p.level > LEVEL.NPC))
		.map(p => p.rp);
}

///
/// Do what is left once choices are saved in the file: show them on the exp log post, then remove their waiting notes. Doing it again changes nothing.
/// @message: The approval post
/// @award: The award with the choices
///
async function showChoices(client, message, award)
{
	const log = await fetchMessage(client, award.decision.log);
	await log?.edit(buildSceneLogPost(log, award));
	for (const { user, char } of award.participants.filter(p => p.reassign && !isWaiting(p)))
		await createLedger().removeWaitingNote({ awardId: message.id, user, npc: char });
}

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

module.exports = { chooseForNPC, countNPCAgainstCap, payNPCRpp };
