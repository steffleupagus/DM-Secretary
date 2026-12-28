///
/// The Assign XP button on a scene's exp log post, for a scene with an award file: the player gives the exp of an NPC or a Level 20 to one of their
/// characters, or takes RPP for it. A Level 20 can also keep it. Each of them (an "entry" here) gets one choice, whether the player or Staff makes it. After that, only
/// Staff can change it, or take it back so that the entry is pending again and the player can choose (reset). After the deadline (time.getChoiceDeadline)
/// nobody can choose or change anything. assignNPC in funcsScene.js sends the clicks
/// here (chooseForEntry).
///
/// This file asks the questions and shows the result. choices.js gives the exp or RPP. The choice is saved in the award file, and the exp log post is
/// made again from that (logPost.js). A choice is given in this order: count the exp or pay the RPP, save the file, change the exp log post, remove the
/// waiting note. If it is cut off before the file is saved, the entry still waits, and the next choice first takes back what this one gave. If it is cut
/// off after that, the next click does the rest.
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
const { ASSIGN, COMMAND_CANCELED, LEVEL } = require('../../constants.js');
const { assignUnknownCharacter } = require('../../participants/prompts.js');
const { payAwardRpp } = require('../../payout.js');
const { fetchMessage } = require('../../posts.js');
const { CLICK_REPLY } = require('../../replies.js');
const { calcSceneExp } = require('../../rules/exp.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { calcCappedExp } = require('./calc.js');
const { isAutomatic, isPastDeadline, isWaiting, wentToCharacter, getReceiverName, giveNewChoice, takeBackChoice } = require('./choices.js');
const { buildSceneLogPost } = require('./logPost.js');

/// Whether someone may choose for an entry now: Staff always, and the player while nothing was chosen yet
const canChoose = (p, isStaff) => isStaff || isWaiting(p);

///
/// Let a player choose what happens to the exp of their NPC or Level 20. Staff and Moderators can choose for anyone, also after a choice was made.
/// Works in three steps: find the entries they can choose for, ask, then give what was chosen (saveChoice). Without an answer, nothing changes.
/// @interaction: The click on Assign XP, already answered (deferReply)
/// @message: The approval post
/// @award: Its award, as it was read for this click
/// @isStaff: Whether Staff or a Moderator clicked
///
async function chooseForEntry(interaction, message, award, isStaff)
{
	const { client, user } = interaction, logId = interaction.message.id;
	// Also takes away the menus of the question
	const reply = async (text) => { await interaction.editReply({ content: '', embeds: [new EmbedBuilder().setDescription(text)], components: [] }); };

	// An entry without a mark (reassign) has nothing to choose
	const own = award.participants.filter(p => p.reassign !== undefined && (isStaff || p.user === user.id));
	const open = own.filter(p => canChoose(p, isStaff));
	if (!own.length)
		return await reply(CLICK_REPLY.SCENE_CHOICE.NONE_WAITING);
	const isLate = isPastDeadline(award);
	if (isLate || !open.length)
	{
		// The post may not show the last choice yet, if that was cut off
		await giveIfApproved(message, logId, (fresh) => showChoices(client, message, fresh));
		const answer = isLate ? CLICK_REPLY.SCENE_CHOICE.TOO_LATE : CLICK_REPLY.SCENE_CHOICE.ALREADY_CHOSEN;
		return await reply(answer(own.map(describeChoice).join('\n')));
	}

	const entry = open.length > 1 ? await askWhichEntry(interaction, open) : open[0];
	const target = entry && await askReceiver(interaction, award, entry, isStaff);
	if (!target)
		return await reply(CLICK_REPLY.COMMON.NOTHING_CHANGED);
	const text = await giveIfApproved(message, logId, (fresh) => saveChoice(client, message, fresh, entry, target, { by: user.id, isStaff }));
	await reply(text ?? CLICK_REPLY.SCENE_CHOICE.UNDONE);
}

/// An entry and what it became, in one line: the character with their level and the exp, with the RPP for what was over the daily cap, or only the RPP. A Level 20 who kept it is on both sides of the
/// arrow. Mentions in an embed never ping anyone
function describeResult(p)
{
	const { user, char, reward, reassign } = p;
	if (isWaiting(p))
		return `\`${char}\` <@${user}> · *Pending*`;
	const rpp = reward.rpp.paid > 0 ? `${reward.rpp.paid} RPP` : '';
	const got = wentToCharacter(p) ? `\`${getReceiverName(p)} (${reassign.level})\` · ${reassign.xp} exp${rpp ? ` · ${rpp}` : ''}` : rpp;
	return `\`${char}\` <@${user}> → ${got}`;
}

/// The same, with a small line below it: who chose it, or that nobody did in time
function describeChoice(p)
{
	if (isWaiting(p))
		return describeResult(p);
	return `${describeResult(p)}\n-# - *${isAutomatic(p) ? 'Awarded Automatically' : `Chosen by <@${p.reassign.by}>`}*`;
}

///
/// Ask which of several entries the choice is for.
/// @open: The entries they can choose for, from the award
/// → one of them, or null if it was cancelled or not answered
///
async function askWhichEntry(interaction, open)
{
	const embed = new EmbedBuilder().setDescription(`${CLICK_REPLY.SCENE_CHOICE.WHICH_ENTRY}\n${open.map(p => ` • ${describeChoice(p)}`).join('\n')}`);
	// An option's value is its place in the list, because two players can have an NPC with the same name
	const options = open.map((p, i) => Prompt.createSelectOption(p.char.slice(0, 100), isWaiting(p) ? 'Pending' : `Now: ${getReceiverName(p)}`.slice(0, 100), String(i)));
	const cancel = Prompt.createSelectOption('❌ Cancel', '', 'null');
	const select = Prompt.createSelectRow(interaction.id + interaction.customId, [...options, cancel], 1, 1, 'Select whose exp...');
	const prompt = await interaction.editReply({ embeds: [embed], components: [select] });
	const answer = await Prompt.collectAllInteractions(prompt, {}, null);
	return open[answer?.[0]] ?? null;
}

///
/// Ask who gets an entry's exp: one of the player's characters who can earn exp, or nobody, for RPP. A Level 20 can keep it. Staff can also reset a
/// choice that was made.
/// → { name, level }, as for giveNewChoice. { reset: true } for a reset. null if it was cancelled or not answered
///
async function askReceiver(interaction, award, entry, isStaff)
{
	const { user, char, level: ownLevel } = entry, canKeep = ownLevel === LEVEL.MAX;
	// The Level 20 themselves isn't in the menu, because Keep is that
	const canGet = ({ name, level }) => level >= ASSIGN.MIN_LEVEL && level <= ASSIGN.MAX_LEVEL && !(canKeep && name === char);
	// Say it beforehand if the choice also settles another one (saveChoice)
	const addNote = (option) => (findKeeper(award, entry, option) ? { ...option, note: 'Also keeps their own exp from this scene' } : option);
	const { match, matches } = await CharUtils.findClosestMatch(char, user, true) ?? {};
	try
	{
		// t says that it is an NPC, so that Default can be RPP
		const answer = await assignUnknownCharacter(interaction, { name: char, char, user, t: true, matches: (matches ?? []).filter(canGet).map(addNote),
			match: match && canGet(match) ? match : null }, true,
			{ isStaff, canKeep, current: isWaiting(entry) ? null : describeChoice(entry), canReset: isStaff && !isWaiting(entry) });
		if (answer === 'reset')
			return { reset: true };
		if (answer === 'keep')
			return { name: ASSIGN.KEEP, level: ownLevel };
		return answer === 'npc' ? { name: ASSIGN.RPP, level: LEVEL.NPC } : answer;
	}
	catch (error)
	{
		if (error?.message === COMMAND_CANCELED)
			return null;
		throw error;
	}
}

/// The Level 20 in the scene who is given an entry's exp while their own still waits, or undefined. @receiver: Who gets the exp: { name }
const findKeeper = (award, entry, receiver) =>
	award.participants.find(p => p.level === LEVEL.MAX && isWaiting(p) && p.user === entry.user && p.char === receiver.name && p.char !== entry.char);

///
/// Do what was answered: give a first choice, change one, or reset one. Saves it in the award file, and shows it. Only called through giveIfApproved.
/// A Level 20 who is given exp while their own still waits keeps that too: their roleplay is worked out together.
/// Throws if a payment or a save fails. Then the entry waits, or still has its old choice, and it can be tried again.
/// @message: The approval post
/// @award: The award, read fresh. It is changed
/// @entry: Whose exp it is: { user, char }
/// @target: The answer, from askReceiver
/// @click: { by, isStaff }: who chose
/// → what to tell them. null if the exp log post is gone, because the scene is being undone: then nothing was given
///
async function saveChoice(client, message, award, { user, char }, target, { by, isStaff })
{
	const log = await fetchMessage(client, award.decision.log);
	if (!log)
		return null;
	const entry = award.participants.find(p => p.user === user && p.char === char);
	// It can pass while the question is open
	if (isPastDeadline(award))
		return CLICK_REPLY.SCENE_CHOICE.TOO_LATE(describeChoice(entry));
	if (!canChoose(entry, isStaff))
		return CLICK_REPLY.SCENE_CHOICE.ALREADY_CHOSEN(describeChoice(entry));

	const updated = CLICK_REPLY.COMMON.UPDATED_BY(log.url, by);
	// A change and a reset both start by taking the old choice back
	if (!isWaiting(entry))
	{
		await takeBackChoice(message, award, entry, by);
		// Shown at once, so that the post never says that someone has exp that was taken back, also not if the new choice then fails
		await showChoices(client, message, award);
	}
	if (target.reset)
		return `${CLICK_REPLY.SCENE_CHOICE.RESET(describeResult(entry))}\n${updated}`;
	// First, so that what is given to them only adds the difference
	const keeper = findKeeper(award, entry, target);
	if (keeper)
		await giveNewChoice(message, award, keeper, { name: ASSIGN.KEEP, level: keeper.level }, by);
	await giveNewChoice(message, award, entry, target, by);
	// Only the file changes: the approval post still says what the scene earned
	await saveAwardToPost(message, award, {});
	await showChoices(client, message, award);
	return `${[entry, keeper].filter(Boolean).map(describeResult).join('\n')}\n${updated}`;
}

///
/// Do what is left once choices are saved in the file: show them on the exp log post, then remove their waiting notes. Doing it again changes nothing.
/// The nightly job uses it too (deadline.js). The approval post must be locked.
/// @message: The approval post
/// @award: The award with the choices
///
async function showChoices(client, message, award)
{
	const log = await fetchMessage(client, award.decision.log);
	await log?.edit(buildSceneLogPost(log, award));
	for (const { user, char } of award.participants.filter(p => p.reassign))
		await createLedger().removeWaitingNote({ awardId: message.id, user, char });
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

module.exports = { chooseForEntry, showChoices, countNPCAgainstCap, payNPCRpp };
