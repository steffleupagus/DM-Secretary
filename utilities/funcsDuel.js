const { EmbedBuilder, ButtonStyle, MessageFlags } = require('discord.js')

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const Utils = require(`./utilFuncs.js`)
const Prompt = require(`./promptUtils.js`);
const MsgUtils = require(`./messageUtils.js`);
const ChanUtils = require(`./channelUtils.js`);

const Mutex = require(`./mutexUtils.js`);
const { CAP, DUEL_DETAILS_ROW, EDIT, LAYOUT, NOTE, STAGE, THUMB } = require(`./awards/constants.js`);
const { showProgress, describeHP, describePlayer, postQuestion, askWinner, askDuelPlayer, askCloseType, askAbort } = require(`./awards/closingPrompts.js`);
const { addReaction, buildLogRewardsField } = require(`./awards/posts.js`);
const { placeIssues } = require(`./awards/issues.js`);
const { hasDuelRewards } = require(`./awards/record.js`);
const { reportFault } = require(`./awards/report.js`);
const { calcDuelExp } = require(`./awards/rules/exp.js`);
const { createDuelAward, postDuelRefusal } = require(`./awards/types/duel/award.js`);
const { getDuelData, isInitiative, isActiveInitiative, generateTranscriptFromData } = require(`./awards/types/duel/parse.js`);
const { findDuelCharacter } = require(`./awards/types/duel/players.js`);

const DEBUG = config.DEV;
const MIN_CHARS = DEBUG ? 0 : 750;
const MIN_POSTS = DEBUG ? 0 : 3;
const DUELTITLE = `${config.emoji.xp} Duel Complete`;
const DUELXPTITLE = `${config.emoji.xp} Duel`

/// Error Messages
const ERROR_WRONG_CHANNEL = "Cannot process duels in this channel."
const ERROR_RP_CHANNEL = "*Please run this in the Mechanics channel*"
const ERROR_ACTIVE_DUEL = "**Duel Active**\nPlease end the duel with `!i end` before running this command.\n*If there is still a pinned message after ending, please inform a DM on Duty.*"
const ERROR_NOT_ENDED = "**No finished duel found**\nAn initiative is still pinned here. If the duel is still active, end it with `!i end` and try again."
const ERROR_PROCESS_DUEL = "Already processing this duel"
const ERROR_NO_MECH = "**No duel found**\n*Run this command in the associated Mechanics channel.*"
const ERROR_NO_DUEL = "**No duel found**\nThe most recent duel may have already been processed.\n*If this is in error, please inform a DM on Duty.*"
const ERROR_NO_RP = "**No roleplay found**\nThere is no RP found for the current duel.\n*If you need help, please ask a DM on Duty.*"
const ERROR_PARTICIPANTS = "**Not a 1v1 duel**\nA duel needs exactly 2 characters with a known level, each with their own player."
const ERROR_APPROVAL_NOT_SENT = "The approval post couldn't be sent to the DMs."
const CONTACT_DM_HELP = "\n*If this is in error, please contact a DM on Duty.*"
const LEFT_OUT_HELP = "Fine for companions, summons and monsters."
const ERROR_SETUP = `\n${LEFT_OUT_HELP} If one of them is your character, run \`!setup\` and try again.`

const CONFIRM_INSTRUCTIONS = `React with 👍 if this looks correct.\n__If your level looks wrong__: \n• React with 👎 to cancel`
const REFRESH_INSTRUCTIONS = `• Go to <#704307298407022622> and run \`!xp\`\n• Come back and do the \`duel\` command again.`
const WRONG_WINNER_INSTRUCTIONS = `__If the winner or HP looks wrong__: \n• React with 👎 and tell a DM on Duty`
const NO_CLOSE_TYPE = "Nobody chose how to close it."
const CONFIRM_FOOTER = `👍 confirm (both players) / 👎 cancel (one player).\nWill auto-confirm after 30 seconds.`
/// Why a duel stays open when its thread is archived, and what staff can do about it. For the debug channel
const AUTO_ACTIVE = (url) => `The thread was archived, but [an initiative](${url}) is still pinned.\nEnd it with \`!i end\` and run \`/duel\`, or close it from the message menu and unpin it.`
const AUTO_NOT_1V1 = (list) => `${ERROR_PARTICIPANTS}\n${list}\n\nRun \`/duel\` in the thread to abort it.`
const AUTO_UNCLEAR = (list) => `**Player unclear**\nSeveral players have a character with this name:\n${list}\n\nRun \`/duel\` in the thread to pick the player.`
/// 

const Debug = config.DEV;
const dmPingChannel = Debug ? config.debug.dmPing : config.chan.dmPing;

///
/// Process the most recent duel in the channel where the command was run
/// @interaction: The command. Questions go through it, so they are as private as its reply
/// @message: Optionally, the message on which the menu command was run
///
async function processDuel(interaction, message)
{
	const channel = interaction.channel;
	//A refusal here only throws. This command holds no lock yet, so unlocking would release another command's: a duel or a scene
	//being closed at the same time
	//Resolve the RP/Mech pair into actual channels
	var channelPair = ChanUtils.getDuelChannelPair(channel)	
	if (!channelPair) throw new Error(ERROR_WRONG_CHANNEL);
	
	const guild = channel.guild
	const rpChan = guild.channels.resolve(channelPair.RP);
	const mechChan = guild.channels.resolve(channelPair.MECHANICS);
	
	if (!mechChan) throw new Error(ERROR_NO_MECH);
	if (channelPair.RP == channel.id) throw new Error(ERROR_RP_CHANNEL);

	//Avrae pins the initiative while a duel is active, so /duel stops here if one is pinned, also if it has ended. Other pins don't
	//matter. From the message menu, staff can close the duel anyway, and the DMs get a warning
	const pins = await mechChan.messages.fetchPins()
	const isPinned = pins.items.some(({message}) => isInitiative(message));
	//Only a duel that has ended can be closed, so a pinned initiative without the mark belongs to another one, or Avrae never marked this one
	const isActivePinned = pins.items.some(({message}) => isActiveInitiative(message));
	if (isPinned && !message) throw new Error(ERROR_ACTIVE_DUEL);
	//Mutex to prevent the same duel from being processed twice
	Mutex.lock(mechChan, ERROR_PROCESS_DUEL);

	//Locking is outside the try: if someone else holds the lock, it isn't ours to release
	try {
		return await processLockedDuel({interaction, rpChan, mechChan, message, isPinned, isActivePinned});
	} finally {
		//However it ended, including a crash, so that the duel can be tried again without restarting the bot
		Mutex.unlock(mechChan);
	}
}

///
/// The rest of processDuel, once the mechanics channel is locked. The caller releases the lock.
/// @interaction, @message: as for processDuel
/// @rpChan, @mechChan: The duel's two channels
/// @isPinned: Whether an initiative is pinned in the mechanics channel. Only possible from the message menu
/// @isActivePinned: Whether one of those isn't marked as ended. It is another duel's, or this one's, which has a warning of its own
///
async function processLockedDuel({interaction, rpChan, mechChan, message, isPinned, isActivePinned})
{
	const guild = interaction.guild
	//True if nothing may be posted in the duel's channels, so that the duel stays open: a test, or one that is only sent for approval. In DEV, /duel with the "private"
	//option is always one. From the message menu, the moderator is asked at the end
	let isTest = config.DEV && interaction.ephemeral === true && !message;
	//Whether the DMs still get their post then (Send Approval). For a duel that was closed before
	let withApproval = false;

	await showProgress(interaction, STAGE.GATHER);
	//Get the raw duel & RP data and throw an error if we don't have any
	let duelData = await getDuelData(mechChan, message);
	//A duel whose combat hasn't ended has no result yet, so not even staff can close it
	if (!duelData) return Mutex.unlock(mechChan, isPinned ? ERROR_NOT_ENDED : ERROR_NO_DUEL);
	//The roleplay since the last scene break. For a duel that something else comes after, it is what was there at that time. It doesn't go by
	//the message that staff clicked, because a break posted after that one, such as Avrae's !br, wouldn't cut off what came before
	const rpData = await MsgUtils.getRoleplayData(rpChan, duelData.nextBreak);
	const isClosed = Boolean(duelData.nextBreak);
	//For a duel that can't be closed: says why, and offers to abort it instead. Gives the command's reply if it was aborted, or null
	//if it is still open. Not offered for a test or if something else comes after the duel, because aborting posts in the duel's channels
	const offerAbort = async (problem) => isTest || isClosed ? null : await offerDuelAbort({interaction, rpChan, mechChan, duelData}, problem);
	//Nobody wrote anything. From the message menu, staff can close it anyway. rpData is then null, and the DMs see the low RP
	if (!rpData && !message) return await offerAbort(ERROR_NO_RP) ?? Mutex.unlock(mechChan, ERROR_NO_RP); 
	
/*/ ^^^ Gathering all necessary data                    \*\
|*| <<< TODO: Branch off here for informational output  |*|
\*\ vvv Proccessing data for approval                   /*/

	//Consolidate the RP and Duel data
	duelData = await consolidateData(duelData, rpData);
	//Ask whose character someone is, if several players have one with that name
	const canceled = await settleUnclear(interaction, duelData, rpData);
	if (canceled) return buildDuelCanceledReply(canceled);
	//Noted now, because verifyParticipants removes everyone who isn't a character: all combatants for the award, and who was left out
	const combatants = listEveryone(duelData);
	const leftOut = Object.values(duelData.characters).filter(char => !char.pc).map(char => char.name);
	
	//Verify that there were exactly two participants. Even a mod can't force anything else, because only a 1v1 can be awarded
	const participants = await verifyParticipants(duelData);	
	if (participants !== true) 
		return await offerAbort(participants) ?? Mutex.unlock(mechChan, participants);
	
	//Verify that both participants put in sufficient effort in their roleplay
	//Override / ignore this if the duel is being force-validated by a mod.
	const rpValid = await verifyRoleplay(duelData);
	if (null == message && rpValid !== true)
		return await offerAbort(rpValid) ?? Mutex.unlock(mechChan, rpValid);

	//Determine the winner of the duel
	const outcome = await determineWinner(duelData, interaction);
	if (outcome.aborted)
	{
		const choice = message ? await askCloseType(interaction, "duel", {isClosed, isAbort:true}) : null;
		if (message && !choice) return buildDuelCanceledReply(NO_CLOSE_TYPE);
		return await abortDuel({rpChan, mechChan, isTest: isTest || choice == "test", user:outcome.aborted});
	}
	if (!outcome.winner || !outcome.loser)
		return buildDuelCanceledReply(outcome);
	duelData.outcome = outcome
	duelData = calculateExp(duelData);

/*/                                                    \*\ 
|*| ^^^ Processed all necessary data                   |*|
|*| <<< TODO: Branch off here for informational output |*|
\*\                                                    /*/

	const cleanedData = cleanData(duelData);
	const confirm = await awaitConfirmation(interaction, cleanedData, duelData.characters, leftOut);
	if (confirm !== true)
		return buildDuelCanceledReply(confirm.error);

	//From the message menu, the moderator decides last whether this is for real. Nothing has been posted yet
	if (message)
	{
		const choice = await askCloseType(interaction, "duel", {isClosed});
		if (!choice) return buildDuelCanceledReply(NO_CLOSE_TYPE);
		isTest = choice != "official";
		withApproval = choice == "approval";
	}
	if (isTest && !withApproval) return await showDuelTestResult(interaction, duelData, cleanedData);
	await showProgress(interaction, STAGE.CLOSE);

	const closing = {mode:message ? "menu" : "command", by:interaction.user.id, pickedBy:outcome.pickedBy ?? null, isPinned:isPinned && !isActivePinned};
	//Without posting in the channels, only the person who ran it sees the transcript
	const sendPage = post => isTest ? sendPrivately(interaction, post) : mechChan.send(post);
	const {summary, changed, problem} = await postFinishedDuel({guild, rpChan, mechChan, duelData, cleanedData, combatants, rpData, closing, isTest, sendPage});
	//A level was updated since the players confirmed: they only have to run the command again and confirm the new one
	if (changed) return buildDuelCanceledReply(changed);
	if (problem) return await offerAbort(problem) ?? buildDuelNotClosedReply(problem);

	//The empty content clears what showProgress wrote
	return {content:"", embeds:[summary]}
}

/// Everyone in the initiative, as the award needs them. Before verifyParticipants, which removes those who aren't characters
const listEveryone = (duelData) => Object.values(duelData.characters).map(({name, user, hp, maxHp, group}) => ({name, user, hp, maxHp, group}));

///
/// The last steps of closing a duel, once it has a winner and nobody has to be asked anything more: make the award, then post the transcript, the
/// DMs' approval post, the scene breaks and the players' summary. Used by /duel, the message menu and archiving
/// @rpChan, @mechChan: The duel's two channels
/// @duelData: The duel, with its events and characters
/// @cleanedData: Its winner and loser, from cleanData. The rest that the posts need is added to it
/// @combatants: Everyone in the initiative, from listEveryone
/// @rpData: The roleplay, or null if nobody wrote any
/// @closing: How it was closed, for the warnings on the DMs' post: { mode, by, pickedBy, isPinned }, see findDuelIssues in awards/types/duel/award.js
/// @isTest: True if it is only sent for approval, and nothing is posted in the duel's channels
/// @sendPage: Sends one page of the transcript and returns the message
/// → one of these three. With the last two, the duel is still open:
///     { summary }   the players' summary, which is in the RP channel already unless this is a test
///     { changed }   a level changed meanwhile
///     { problem }   why it couldn't be closed. The debug channel has been told
///
async function postFinishedDuel({guild, rpChan, mechChan, duelData, cleanedData, combatants, rpData, closing, isTest, sendPage})
{
	cleanedData.channel = mechChan.id
	cleanedData.id = duelData.startId
	cleanedData.rounds = duelData.rounds
	cleanedData.combatants = combatants
	cleanedData.links = {
		rp:rpData?.start,
		duel:duelData.start
	}

	//Make the award while nothing has been posted yet. Without one, the duel stays open and can be closed again later
	const {winner, loser} = cleanedData;
	//How much was written for everyone else whose player is known. It is kept in the file, also for those who were left out
	const others = Object.fromEntries(combatants.filter(({user}) => rpData?.[user])
							.map(({user}) => [user, {posts:rpData[user].posts, length:rpData[user].length}]));
	const {award, changed, problem} = await createDuelAward(guild.client, cleanedData, {
		rp:{...others, [winner.uid]:winner.rp, [loser.uid]:loser.rp},
		roleplay:rpData ? {channel:rpChan.id, start:rpData.startId} : null,
		closing:{
			...closing,
			isUnmarked:duelData.isUnmarked,
			//Nothing at all is always too little, also in DEV
			minRp:{posts:Math.max(MIN_POSTS, 1), length:MIN_CHARS},
			partlyRead:[...(rpData?.truncated ? ["RP"] : []), ...(duelData.truncated ? ["duel"] : [])]
		}
	});
	if (!award) return {changed, problem};

	const transcriptLink = await sendTranscript(duelData, sendPage);
	//The link to a private transcript would work for nobody else, so the DMs' post doesn't get it
	if (!isTest)
	{
		cleanedData.transcript = transcriptLink?.url
		award.sources[0].transcript = transcriptLink?.id ?? null;
	}
	const dmPost = await sendApprovalMessage(cleanedData, guild, duelData.characters, award, isTest);
	if (!dmPost) return {problem:ERROR_APPROVAL_NOT_SENT};

	//The scene break that marks the duel as closed. Only sent now, so that a duel is never closed without an approval post
	if (!isTest)
		await sendDuelBreak(mechChan, dmPost);

	cleanedData.link = dmPost.url;
	const summary = await closeScene(cleanedData, duelData.characters, closing.mode == "archive");

	//The summary, and the scene break with the Start New Duel button
	if (!isTest)
	{
		if (mechChan.isThread)
			await rpChan.send({embeds:[summary]})
		await resetDuelButton(rpChan)
	}
	return {summary};
}

///
/// Close the latest duel in a thread without asking anyone, because the thread was archived. Never throws: what goes wrong is reported in the debug
/// channel. Does nothing while the duel is being closed already, for example by /duel
/// @thread: The duel's mechanics thread
/// → whether a duel was closed
///
async function autoCloseDuel(thread)
{
	if (Mutex.test(thread)) return false;
	Mutex.lock(thread);
	try { return await processAutoClose(thread); }
	catch (error)
	{
		await reportFault(error, {client:thread.client, type:"duel", channel:thread.id, step:"auto-close"});
		return false;
	}
	finally { Mutex.unlock(thread); }
}

///
/// Does the work of autoCloseDuel. A duel that can't be closed this way stays open, and staff are told in the debug channel: one that is still being
/// fought, isn't a 1v1, or has a character who could be one of several players'. If both are at 0 HP, it is a draw. If both are standing, it is closed without a winner, and a DM has to set one with Edit before it can be approved. Nothing is said if there is no duel, or the latest one is closed already
///
async function processAutoClose(thread)
{
	const rpChan = thread.parent;
	//Noted first, because posting in an archived thread opens it
	const wasArchived = thread.archived;
	const leaveOpen = async (code, message) => {
		await postDuelRefusal(thread.client, {channel:thread.id}, {code, message});
		return false;
	};

	//Avrae pins the initiative while a duel is going on
	const pins = (await thread.messages.fetchPins()).items.map(pin => pin.message);
	const active = pins.find(isActiveInitiative);
	if (active) return await leaveOpen("DUEL_ACTIVE", AUTO_ACTIVE(active.url));

	let duelData = await getDuelData(thread);
	if (!duelData) return false;
	//Too little roleplay, or none, doesn't stop it: the DMs see a warning
	const rpData = await MsgUtils.getRoleplayData(rpChan, null);
	duelData = await consolidateData(duelData, rpData);
	if (duelData.unclear.length > 0)
		return await leaveOpen("DUEL_PLAYER", AUTO_UNCLEAR(duelData.unclear.map(({name, candidates}) =>
			`- \`${name.slice(0, 50)}\`: ${candidates.slice(0, 10).map(({user}) => `<@${user}>`).join(", ")}`).join("\n")));
	const combatants = listEveryone(duelData);
	if (verifyParticipants(duelData) !== true)
		return await leaveOpen("DUEL_PARTICIPANTS", AUTO_NOT_1V1(listCombatants(Object.values(duelData.characters), "")));

	duelData.outcome = findWinnerByHP(duelData) ?? getOutcomeWithoutWinner(duelData);
	duelData = calculateExp(duelData);

	const closing = {mode:"archive", by:null, pickedBy:null, isPinned:pins.some(isInitiative)};
	try
	{
		const {summary, changed} = await postFinishedDuel({guild:thread.guild, rpChan, mechChan:thread, duelData, cleanedData:cleanData(duelData),
			combatants, rpData, closing, isTest:false, sendPage:post => thread.send(post)});
		//Only possible if someone runs !xp at this very moment. Any other problem has been reported by then
		if (changed) return await leaveOpen("DUEL_CHANGED", changed);
		return Boolean(summary);
	}
	finally
	{
		//Also if it failed, because something may have been posted by then
		if (wasArchived) await archiveAgain(thread);
	}
}

/// Archive a duel's thread again, after the bot's own posts opened it. Never throws: the duel is closed by then, so a failure is only reported
async function archiveAgain(thread)
{
	try { await thread.setArchived(true); }
	catch (error) { await reportFault(error, {client:thread.client, type:"duel", channel:thread.id, step:"archive"}); }
}

///
/// Send the scene break that marks a duel as closed. If that fails, the duel is still open, so its approval post is deleted again:
/// otherwise the duel could be closed a second time and awarded twice
/// @dmPost: The duel's approval post
///
async function sendDuelBreak(mechChan, dmPost)
{
	try {
		await mechChan.send("``` ```");
	} catch (error) {
		await dmPost.delete();
		throw error;
	}
}

///
/// Generate the transcript and send its pages in order
/// @duelData: The duel, with its events
/// @send: Sends one post and returns the message
/// → the message with the first page, or null if there is no transcript
///
async function sendTranscript(duelData, send)
{
	let first = null;
	for (const page of generateTranscriptFromData(duelData) ?? [])
	{
		const sent = await send({embeds:[page]});
		first = first ?? sent;
	}
	return first;
}

/// Send something that only the person who ran the command can see
function sendPrivately(interaction, post)
{
	return interaction.followUp({...post, flags:MessageFlags.Ephemeral});
}

///
/// End a test: show the person who ran it the transcript and what the duel would have earned. Nothing is posted or logged, so the
/// duel can still be closed for real.
/// @interaction: The command
/// @duelData: The duel, with its events
/// @cleanedData: The finished duel's two sides and how it ended, from cleanData
/// → the command's reply
///
async function showDuelTestResult(interaction, duelData, cleanedData)
{
	const {winner, loser} = cleanedData;
	const [winTitle, lossTitle] = getDuelResultTitles(winner, loser, cleanedData);
	await sendTranscript(duelData, post => sendPrivately(interaction, post));
	const embed = new EmbedBuilder()
		.setTitle("Duel Test")
		.setThumbnail(THUMB.DUEL)
		.setDescription(`This is what the duel would earn, before the daily cap.\n${LAYOUT.SPACER}`)
		.addFields([
			{name:winTitle, value:`${getExpField(winner, true, true)}\n${describeHP(duelData.characters[winner.char])}`},
			{name:lossTitle, value:`${getExpField(loser, true, true)}\n${describeHP(duelData.characters[loser.char])}`}
		])
		.setFooter({text:"Nothing was posted or logged. The duel can still be closed officially."});
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[embed]};
}

///
/// Offer to abort a duel that can't be closed. For /duel, its players, whoever ran the command and staff can answer, as for the winner
/// question. From the message menu, only the moderator who ran it
/// @rpChan, @mechChan: The duel's two channels
/// @problem: Why it can't be closed, in plain words
/// → the command's reply if the duel was aborted, or null if it is still open
///
async function offerDuelAbort({interaction, rpChan, mechChan, duelData}, problem)
{
	//A character's user is 0 if they never had a turn and aren't on record
	const players = Object.values(duelData.characters).map(char => char.user).filter(Boolean);
	const user = await askAbort(interaction, [...players, interaction.user.id], problem);
	return user ? await abortDuel({rpChan, mechChan, isTest:false, user}) : null;
}

///
/// End a duel without a winner: no transcript, no exp and no approval post. Only posts the scene breaks, so that the next
/// /duel doesn't find this duel again and a new one can be started.
/// @rpChan, @mechChan: The duel's two channels
/// @isTest: True if nothing should be posted in them, so that the duel stays open
/// @user: Id of whoever aborted it
/// → the command's reply
///
async function abortDuel({rpChan, mechChan, isTest, user})
{
	if (!isTest)
	{
		await mechChan.send("``` ```");
		await resetDuelButton(rpChan);
	}
	const text = isTest ? "This was a test: nothing was posted, and the duel is still open."
						: `Ended without a winner by <@${user}>.\nNo exp is awarded.`;
	const embed = new EmbedBuilder()
		.setTitle("Duel Aborted")
		.setThumbnail(THUMB.DUEL)
		.setDescription(`${text}\n${LAYOUT.SPACER}`);
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[embed]};
}

///
/// The reply when a question was answered with a cancel, the winner question wasn't answered properly, or a level changed meanwhile
/// @reason: What happened, in plain words
///
function buildDuelCanceledReply(reason)
{
	const embed = new EmbedBuilder()
		.setTitle("Duel Canceled")
		.setThumbnail(THUMB.DUEL)
		.setDescription(`${reason}\n${LAYOUT.SPACER}`)
		.setFooter({text:"Nothing was logged. Run the command again to close this duel."});
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[embed]};
}

///
/// The reply when a duel can't be awarded. It isn't closed, so it can be tried again
/// @problem: Why, in plain words
///
function buildDuelNotClosedReply(problem)
{
	const embed = new EmbedBuilder()
		.setTitle("Duel Not Closed")
		.setThumbnail(THUMB.DUEL)
		.setDescription(`${problem}\n\nPlease tell a DM on Duty. The bot's debug channel has the details.\n${LAYOUT.SPACER}`)
		.setFooter({text:"No exp was awarded, and the duel is still open. Once this is fixed, run the command again."});
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[embed]};
}

///
///
///
async function resetDuelButton(rpChan)
{
	// //Resolve the RP/Mech pair into actual channels
	// var channelPair = ChanUtils.getDuelChannelPair(channel)	
	// if (!channelPair) return Mutex.unlock(channel, ERROR_WRONG_CHANNEL)
	
	// const guild = channel.guild
	// const rpChan = guild.channels.resolve(channelPair.RP);
	// const mechChan = guild.channels.resolve(channelPair.MECHANICS);
	
	let button = []
		button = Prompt.createButtonRow([
			{style:ButtonStyle.Secondary, emoji:"⚔️", label:"Start New Duel",
			 custom_id:"duel.startDuel"}
		])
		button = [button]
	await rpChan.send({content:"``` ```",components:button});
}


///
/// Consolidate the RP, duel, and level data into the duel data
/// → the same duel, with unclear: [{ name, candidates }], everyone who could be the character of several players (findDuelCharacter in players.js).
///   They don't count as characters, unless settleUnclear finds out who plays them
///
async function consolidateData(duelData, rpData)
{
	duelData.players = duelData.players || {};	
	duelData.unclear = [];
	var chars = duelData.characters;
	var charNames = Object.keys(chars)
	await Utils.asyncArrayForEach(charNames, async (name)=>
	{			
		//Identify the levels of the characters
		const {record, candidates} = await findDuelCharacter(chars[name], rpData);
		if (candidates.length > 0)
			duelData.unclear.push({name, candidates});
		//Without a level on record, they don't count as a character
		if (record)
			addCharacter(duelData, name, record, rpData);
	});
	return duelData;
}

///
/// Note in the duel data whose character someone is, with their level and how much the player wrote
/// @record: Their level record: { user, level }
///
function addCharacter(duelData, name, {user, level}, rpData)
{
	Object.assign(duelData.characters[name], {user, level, pc:true});
	//Organize the participants by player rather than character
	const {posts, length} = rpData?.[user] || {posts:0, length:0};
	duelData.players[user] = duelData.players[user] || {chars:[], rp:{posts, length}};
	duelData.players[user].chars.push(name);
}

///
/// Ask whose character each unclear name is, one after the other, and note the answers in the duel data
/// @interaction: The command, for asking
/// @duelData, @rpData: The duel, from consolidateData, and its roleplay
/// → null, or why there is no answer, as text. The duel then stays open
///
async function settleUnclear(interaction, duelData, rpData)
{
	for (const {name, candidates} of duelData.unclear)
	{
		//Whoever ran the command may answer too
		const users = [...Object.keys(duelData.players), interaction.user.id];
		const {user, canceled} = await askDuelPlayer(interaction, users, name, candidates);
		if (canceled) return canceled;
		//Nobody's, so a companion or a monster: they are left out like any other
		if (user)
			addCharacter(duelData, name, candidates.find(record => record.user == user), rpData);
	}
	return null;
}

///
/// Check that this was a 1v1: exactly 2 characters with a known level, each with their own player. A combatant only counts as a
/// character if consolidateData found its level, so the usual reason for a refusal is a name that isn't in the level database.
/// Also removes everyone else (companions, summons and monsters) from the duel
/// → true, or the refusal as text
///
function verifyParticipants(duelData)
{
	const players = Object.keys(duelData.players);
	const playerCount = players.length;
	const characters = Object.keys(duelData.characters);
	const pcs = characters.filter(char => duelData.characters[char].pc);
	const pcCount = pcs.length;

	if (characters.length == 0)
		return "**No combatants found**\nNo names could be read from the initiative post.";
	if ((playerCount != 2)||(pcCount != 2))
	{	//Too few usually means that a character never got registered
		return `${ERROR_PARTICIPANTS}\n${listCombatants(Object.values(duelData.characters))}${CONTACT_DM_HELP}`;
	}

	//Once we've verified the PCs, we can throw away the companions and shit
	characters.map(char => {
		if (!duelData.characters[char].pc) delete duelData.characters[char];
	})

	players.map(user => {
		duelData.players[user].char = duelData.players[user].chars[0]
		delete duelData.players[user].chars
	});

	return true;
}

///
/// List who was in the initiative, for a refusal: first the characters with a known level, then everyone without one
/// @chars: The duel's characters, from consolidateData
/// @help: What a player can do about those without a level. Left out of a post for staff
///
function listCombatants(chars, help = ERROR_SETUP)
{
	//Only the first 10 of each, because a message has limited room
	const toList = (chars) => chars.slice(0, 10).map(toLine).join("\n")
							+ (chars.length > 10 ? `\n- and ${chars.length - 10} more` : "");
	//The player is only known if the character had a turn
	const toLine = ({name, level, user}) =>
		`- \`${name.slice(0, 50)}\`${level ? ` (${level})` : ""} · ${user ? `<@${user}>` : "player unknown: never had a turn"}`;
	const known = chars.filter(char => char.pc);
	const unknown = chars.filter(char => !char.pc);

	let list = `**Found (${known.length}):**\n${toList(known) || "- nobody"}`;
	if (unknown.length > 0)
		list += `\n**No level on record (${unknown.length}):**\n${toList(unknown)}${help}`;
	return list;
}

///
/// Verify that both participants put in sufficient effort in their roleplay
/// → true, or the refusal as text: what each player is still missing
///
function verifyRoleplay(duelData)
{
	const plural = (count, word) => `${count} more ${word}${count == 1 ? "" : "s"}`;
	//Check for RP from all participants
	const errors = [];
	Object.keys(duelData.players).forEach( uid =>
	{
		const {posts, length} = duelData.players[uid].rp;
		const missing = [];
		if (length < MIN_CHARS) missing.push(plural(MIN_CHARS - length, "character"));
		if (posts < MIN_POSTS) missing.push(plural(MIN_POSTS - posts, "post"));
		if (missing.length > 0)
			errors.push(`- <@${uid}> needs ${missing.join(" and ")}. ||*${length} chars | ${posts} post(s)*||`);
	});

	if (errors.length > 0)
		return `**Not enough roleplay**\n${errors.join("\n")}\nAdd roleplay and run the command again.`
	return true
}

///
/// Determine the winner from the HP left, or ask if that doesn't settle it
/// @duelData: The duel, with the characters in it
/// @interaction: The command, for asking
///
async function determineWinner(duelData, interaction)
{
	//If we can't figure out the winner, prompt the player to select them
	return findWinnerByHP(duelData) ?? await promptWinner(duelData, interaction);
}

///
/// Find the winner by the HP left: the only character still standing
/// @duelData: The duel, with the characters in it
/// → { winner, loser }, or null if both or neither are standing
///
function findWinnerByHP(duelData)
{
	let outcome = {winner:0,loser:0};
	const chars = Object.keys(duelData.characters)
						.filter(c=>duelData.characters[c].pc)	
	chars.forEach( char => 
	{
		const charData = duelData.characters[char];
		//Figure out the winner / loser based on HP remaining
		if ((charData.hp > 0)&&(0 == outcome.winner))
			outcome.winner = {uid:charData.user, char:char};
		else if ((charData.hp <= 0)&&(0 == outcome.loser))
			outcome.loser = {uid:charData.user, char:char};
		else
			outcome = {winner: -1, loser: -1};
	})

	if ((outcome.winner <= 0)||(outcome.loser <= 0))
		return null;
	return outcome;
}


///
/// The outcome of a duel without a winner: a draw, or one whose winner nobody can be asked about. The two characters take the places of the winner and
/// the loser, in the order of the initiative, which is also their order in the award
/// → { winner, loser, draw, isUndecided }. It is a draw if both are at 0 HP, and otherwise undecided
///
function getOutcomeWithoutWinner(duelData)
{
	const chars = Object.entries(duelData.characters);
	const [winner, loser] = chars.map(([char, {user}]) => ({uid:user, char}));
	const draw = chars.every(([, {hp}]) => hp <= 0);
	return {winner, loser, draw, isUndecided:!draw};
}

///
/// If we couldn't find the winner automatically, ask with a menu. If both are at 0 HP, it also offers a draw
/// @duelData, @interaction: as for determineWinner
/// → { winner, loser, pickedBy }, with the id of whoever picked the winner, the same with draw: true for a draw, { aborted } with the id of whoever ended the duel, or the reason as text if nobody was picked
///
async function promptWinner(duelData, interaction)
{
	const players = Object.keys(duelData.players);
	const chars = Object.keys(duelData.characters)
						.filter(c=>duelData.characters[c].pc)

	//Whoever ran the command may answer too
	const users = [...players, interaction.user.id];
	const options = chars.map(char => ({...duelData.characters[char], char}));
	const {index, draw, by, aborted, canceled} = await askWinner(interaction, users, options);
	if (canceled)
		return canceled;
	if (aborted)
		return {aborted};
	if (draw)
		return {...getOutcomeWithoutWinner(duelData), pickedBy:by};

	const winName = chars[index];
	const lossName = chars[1-index];
	let outcome = {
		winner:{uid: duelData.characters[winName].user, char:winName },
		loser:{uid: duelData.characters[lossName].user, char:lossName },
		pickedBy:by
	};

	return outcome;
}

///
/// Work out both sides' exp before the daily cap (awards/rules/exp.js), for the posts. The award is worked out by the same rule.
/// While it is undecided, nobody gets any. Also notes when the duel was closed
/// @duelData: The duel, with its outcome. Each side's character gets xp: { xp, cap }
/// → the same duel
///
function calculateExp(duelData)
{
	const winner = duelData.characters[duelData.outcome.winner.char];
	const loser  = duelData.characters[duelData.outcome.loser.char];
	const exp    = duelData.outcome.isUndecided ? {winner:{xp:0}, loser:{xp:0}} : calcDuelExp(winner.level, loser.level, duelData.outcome.draw);

	winner.xp = { xp:exp.winner.xp, cap:CAP.DUEL.EXP[winner.level] };
	loser.xp  = { xp:exp.loser.xp,  cap:CAP.DUEL.EXP[loser.level] };
	duelData.logDate = Utils.getDate().getTime();
	return duelData;
}

///
/// Cleanup the data into a small manageable chunk
///
function cleanData(duelData)
{
	var cleanData = {};
	//Winner
	var uid    = duelData.outcome.winner.uid;
	var player = duelData.players[uid]
	var name   = duelData.outcome.winner.char;	//player.char;
	var char   = duelData.characters[name];
	cleanData["winner"] = {
		uid: uid,
		char: name,
		level: char.level,
		rp: player.rp,
		xp: char.xp
	};

	//loser
	uid    = duelData.outcome.loser.uid;
	player = duelData.players[uid];
	name   = duelData.outcome.loser.char;	//player.char;
	char   = duelData.characters[name];
	cleanData["loser"] = {
		uid: uid,
		char: name,
		level: char.level,
		rp: player.rp,
		xp: char.xp
	};

	cleanData.draw = duelData.outcome.draw === true;
	cleanData.isUndecided = duelData.outcome.isUndecided === true;
	cleanData.logDate = duelData.logDate;
	duelData = cleanData;
	return duelData;
}

///
/// Pause and wait for confirmation from the player(s) before continuing
/// @interaction: The command. If its reply is private, only the person who ran it is asked
/// @duelData: The finished duel, with a winner and a loser
/// @characters: The duel's characters by name, for their HP, which isn't in duelData
/// @leftOut: The names of everyone in the initiative who was left out, because they have no level on record
///
async function awaitConfirmation(interaction, duelData, characters, leftOut)
{	
	const winner = duelData.winner
	const loser = duelData.loser	
	const players = [winner.uid,loser.uid];
	const inst = REFRESH_INSTRUCTIONS;
	const title = "Confirmation";
	const desc = [CONFIRM_INSTRUCTIONS, REFRESH_INSTRUCTIONS, WRONG_WINNER_INSTRUCTIONS, LAYOUT.SPACER].join('\n');
	const footer = CONFIRM_FOOTER;
	const [winTitle, lossTitle] = getDuelResultTitles(winner, loser, duelData);

	//Who was left out, with what to do about it. Only the first 10, because a field has limited room
	const leftOutFields = [];
	if (leftOut.length > 0)
	{
		const names = leftOut.slice(0, 10).map(name => `\`${name.slice(0, 50)}\``).join(", ");
		const more = leftOut.length > 10 ? ` and ${leftOut.length - 10} more` : "";
		leftOutFields.push({name:`${config.emoji.warn} Left out: no level on record`,
			value:`${names}${more}\n${LEFT_OUT_HELP} If one of them is your character, press 👎, run \`!setup\` and try again.`});
	}

	//The players and their HP, with a 👍 beside those who have approved
	const getFields = (approved=[]) =>
	{
		const describe = ({uid, char}) => describePlayer(characters[char]) + (approved.includes(uid) ? " 👍" : "");
		return [{name:winTitle, value:describe(winner)},
				{name:lossTitle, value:describe(loser)},
				...leftOutFields];
	};

	const embed = new EmbedBuilder();
	  	embed.setTitle(title);
	  	embed.setThumbnail(THUMB.DUEL);
	  	embed.setDescription(desc);
		embed.setFields(getFields());
		embed.setFooter({text:footer});
	const { message, users } = await postQuestion(interaction, players, embed);
	const buttons = [
		{style:ButtonStyle.Success, emoji:"👍", label:'Approve', custom_id:"👍"},
		{style:ButtonStyle.Danger, emoji:"👎", label:'Decline', custom_id:"👎"}
	]
	//Runs after a player's 👍, while the other player is still to answer
	const showApproved = (approved) => ({embeds:[embed.setFields(getFields(approved))]});
	const react = await Prompt.promptUserButton(interaction.channel, message, users, buttons, "👍", "👎",
												false, Prompt.Time.Std, showApproved);
	await message.delete();
	if (react.react == "👎")
	{
		return {error:`Declined by ${react.user}.\n\nIf your level was wrong:\n${inst}\n\nIf the winner or HP was wrong, please tell a DM on Duty.`,
				user:react.user.id};
	}
	return true;
}

///
/// Send the finished duel to the DM channel for approval, with its buttons, the award file, and the warnings in it (awards/issues.js)
/// @duelData: The finished duel, with a winner and a loser
/// @characters: The duel's characters by name, for their HP
/// @award: The award, from createDuelAward (awards/types/duel/award.js)
/// @isTest: True if it is only sent for approval, and nothing was closed. The post then says so
/// → the sent message, or null if it couldn't be sent
///
async function sendApprovalMessage(duelData, guild, characters, award, isTest)
{
	const winner   = duelData.winner;
	const loser    = duelData.loser;
	const sides    = buildDuelResultFields({...characters[winner.char], ...winner}, {...characters[loser.char], ...loser}, duelData);
	//Missing if nobody wrote anything
	const rpLink   = duelData.links.rp ? `[Roleplay](${duelData.links.rp})` : "No roleplay"
	const duelLink = duelData.links.duel
	const { rounds } = award.meta;
	//Missing for a duel that was only sent for approval
	const transcript = duelData.transcript ? `\n[Transcript](${duelData.transcript})` : ""
	var dmEmbed = new EmbedBuilder() 
		.setTitle(DUELTITLE)
		.setThumbnail(THUMB.DUEL)
		.setDescription(LAYOUT.SPACER)
		.addFields([
			...sides,
			{name: "Links", value:`${rpLink}\n[Duel](${duelLink}) · ${rounds} ${rounds === 1 ? "round" : "rounds"}${transcript}`}
		]);
	setDuelApprovalFooter(dmEmbed, award.loggedAt);

	const dmChan = guild.channels.resolve(dmPingChannel);
	//DEV breaks the ping on purpose, so that testing never pings anyone
	const ping = DEBUG ? "~" : "@";
	const post = {content:`${isTest ? "📨 Approval only, nothing was closed · " : ""}<${ping}&${config.role.Helper}>`,embeds:[placeIssues(dmEmbed, award)],
				  components:getApprovalButtons(award)}
	//Loaded here, because approval.js loads this file
	const { sendDuelApprovalPost } = require(`./awards/approval.js`);
	return await sendDuelApprovalPost(dmChan, post, {client:guild.client, channel:duelData.channel, award});
}

///
/// The approval post's first two fields: who won and who lost, with their exp, RP and HP. Also used when a DM changes the winner
/// (awards/edit.js)
/// @winner, @loser: { uid, char, level, xp: { xp, cap }, rp: { posts, length }, hp, maxHp }
/// @result: How it ended, as for getDuelResultTitles
///
function buildDuelResultFields(winner, loser, result)
{
	const describe = (side) => `${getExpField(side, true, true)}\n${describeHP(side)}`;
	const [win, loss] = getDuelResultTitles(winner, loser, result);
	return [{name: win, value:describe(winner)}, {name: loss, value:describe(loser)}];
}

///
/// The names of the winner's and the loser's fields: in the players' confirmation and summary, on the approval post and the exp log post, for a test and in
/// Calcs
/// @draw: Whether it was a draw, from closing or from a DM (awards/edit.js)
/// @isUndecided: Whether nobody knows who won yet. Only possible for a duel that closed by itself
/// → [winner's, loser's]
///
function getDuelResultTitles(winner, loser, {draw = false, isUndecided = false} = {})
{
	const title = (result, side) => `${result}: ${side.char} (Level ${side.level})`;
	const both = draw ? "⚖️ Draw" : isUndecided ? "❔ Undecided" : null;
	return [title(both ?? "👑 Win", winner), title(both ?? "💀 Loss", loser)];
}

///
/// Set the footer of an approval post: what the buttons do, while it waits for a DM, and when the duel was closed. That is the embed's
/// timestamp, which Discord puts behind the footer's text, in each reader's own time zone.
/// Also used by Undo and Reopen, which put a post back as it was (awards/undo.js)
/// @embed: The post's embed. It is changed
/// @closedAt: When the duel was closed (ms, the real time)
/// @isDecided: Whether a DM has decided. The buttons are then no longer explained
///
function setDuelApprovalFooter(embed, closedAt, isDecided = false)
{
	const help = isDecided ? "" : "✅ Approve | ❌ Reject (no exp)\n";
	embed.setFooter({text:`${help}Closed`}).setTimestamp(closedAt);
}

///
/// Build the Duel Complete summary, for the RP channel and the command's reply
/// @duelData: The finished duel, with a winner, a loser and the link to the approval post
/// @characters: The duel's characters by name, for their HP
/// @isAuto: Whether it closed by itself, because its thread was archived. The footer then says so
/// → the embed
///
async function closeScene(duelData, characters, isAuto = false)
{
	const date     = new Date(duelData.logDate);
	const fullDate = Utils.formatDate(date, "DD MMMM YYYY [ hh:mmpm ]")
	const win 	   = describePlayer(characters[duelData.winner.char])
	const loss 	   = describePlayer(characters[duelData.loser.char])
	const [winTitle, lossTitle] = getDuelResultTitles(duelData.winner, duelData.loser, duelData);
	const playerEmbed = new EmbedBuilder()
		.setTitle(DUELTITLE)
		.setThumbnail(THUMB.DUEL)
		.setDescription(`***Please wait** for a [@Helper](${duelData.link}) to verify this before you add your exp.\nIf anything looks incorrect, please notify a <@&${config.role.Helper}> immediately*\n${LAYOUT.SPACER}`)
		.addFields([
			{name:winTitle, value:win},
			{name:lossTitle, value:loss},
			{name:`Awards`, value:`Awards will be posted in <#${config.chan.xpLog}> once the duel has been reviewed by the DM staff.`}			
		]);
	playerEmbed.setFooter({text:"Logged at (Server Time): " + fullDate + (isAuto ? "\nDuel auto-closed" : "")});

	return playerEmbed;
}

///
/// The player's ping and exp line for a post
/// @ownLine: Puts the "- Gain" part on a line of its own under the ping (used by the exp reward post)
///
function getExpField(record, includeXP = true, includeRP = false, ownLine = false)
{
	const uid    = record.uid;
	const name   = record.char;
	const level  = record.level;
	const xp     = record.xp;
	const gain   = xp.total ? "Gain: " : "";
	var ret = `<@${uid}>`;

	if (includeXP)
	{
		if (ownLine)
			ret += `\n`;
		ret += `- ${gain}\`${xp.xp}\`xp `;
		if (xp.total)
			ret += `[Cap: ||\`${xp.total}\` / \`${xp.cap}\`||]`
		else
			ret += `[of \`${xp.cap}\` cap]`
	}
	else
	{
		//ret += "`Pending DM approval`"
	}

	if (includeRP && record.rp)
		ret += `\nRP: \`${record.rp.posts}\` Posts, \`${record.rp.length}\` Chars`;	
	return ret;
}

///
/// The buttons of an approval post that is waiting for a DM: Approve, Reject (awards/approval.js), Edit (awards/edit.js) and Note
/// (awards/notes.js), and below them Calcs and Inspect (awards/types/duel/details.js). Also used by Undo and Reopen (awards/undo.js), and after an edit (awards/edit.js).
/// Approve is greyed out if nobody would get anything, for example because the loser is below Level 3, a DM set both to 0, or nobody has won yet. Reject still works
/// @award: The award, for what its characters would get
/// → the rows. DEV has one more, for testing, which the live bot never has
///
function getApprovalButtons(award)
{
	const rows = [Prompt.createButtonRow([
		{style:ButtonStyle.Success, emoji:"✅", label:"Approve", custom_id:"duel.approve", disabled:!hasDuelRewards(award)},
		{style:ButtonStyle.Danger, emoji:"❌", label:"Reject", custom_id:"duel.decline"},
		EDIT.BUTTON,
		NOTE.BUTTON
	]), DUEL_DETAILS_ROW]
	//DEV only, on a row of their own (awards/approval.js):
	//  Day Back  moves the duel's close time back a day, to try a late approval without waiting for the reset (backdateDuel)
	//  Break     breaks on purpose, to try the error report (breakDuel)
	if (DEBUG)
	{
		rows.push(Prompt.createButtonRow([
			{style:ButtonStyle.Secondary, emoji:"⏪", label:"Day Back (DEV)", custom_id:"duel.backdate"},
			{style:ButtonStyle.Secondary, emoji:"💥", label:"Break (DEV)", custom_id:"duel.break"}
		]))
	}
	return rows
}

///
/// Carry out a DM's decision on a duel: apply the daily cap, then post the exp log and mark the approval post as decided.
/// awards/approval.js calls this, with the parts that need the award file
/// @duelLogMessage: The DM approval post
/// @user: The DM whose decision it is. Only the id is used
/// @subCommand: The button: duel.approve or duel.decline
/// @duelData: The duel, from the award file: { winner, loser, draw, isUndecided, logDate, closedAt, channel, id }
/// @countDuelAgainstCap: The function in awards/approval.js. It gets the winner and the loser, and gives back both after the daily cap: [winner, loser]
/// @saveDecision: Makes the approval post's last edit, with the decision saved in its file. It gets (view, duelData, logPost): view is
///             the post's new text, { embeds, components }, and logPost is null if none was sent
/// @progress: For carrying on with a decision cut off by a restart:
///             log            the exp log post sent before, which is used instead of sending another, or null
///             silent         true for a rejection that sends no exp log post
///             saveLogPost    records the exp log post once it is sent: saveLogPost({ log: { channel, id } })
///             finishLogEmbed adds the DMs' note to a new exp log post, and says if the duel was changed by hand: finishLogEmbed(embed)
///                            (awards/notes.js, awards/edit.js)
///
async function approveDuel(duelLogMessage, user, subCommand, duelData, countDuelAgainstCap, saveDecision, progress)
{
	//A rejected duel gives nobody exp
	if (subCommand == "duel.decline")
	{
		duelData.winner.xp.xp = 0;
		duelData.loser.xp.xp = 0;
	}

	[duelData.winner, duelData.loser] = await countDuelAgainstCap(duelData.winner, duelData.loser);
	duelData.subCommand = subCommand;
	await postApprovedExp(duelLogMessage, duelData, user, saveDecision, progress);
}

///
/// How a DM's decision is shown: its emoji, which is also the bot's reaction on the initiative post, and its words.
/// Also used by Undo and Reopen, to take that reaction off again (awards/undo.js)
/// @subCommand: The button
/// → { emoji, reply }
///
function getDuelDecisionLabel(subCommand)
{
	switch(subCommand)
	{
		case "duel.approve":  return {emoji:"✅", reply:"Duel Approved"};
		case "duel.decline":  return {emoji:"❌", reply:"Duel Rejected"};
	}
	return {emoji:undefined, reply:undefined};
}

///
/// Post the approved exp to the log channel, and mark the approval post as decided
/// @saveDecision, @progress: as for approveDuel
///
async function postApprovedExp(message, duelData, user, saveDecision, progress)
{
	const date      = new Date(duelData.logDate);
	const shortDate = Utils.formatDate(date, "DD MMM YYYY");
	const rejected  = duelData.subCommand == "duel.decline";
	const win       = getExpField(duelData.winner, true, false, true)
	const loss      = getExpField(duelData.loser, true, false, true)

	const {emoji, reply} = getDuelDecisionLabel(duelData.subCommand);
	const [winTitle, lossTitle] = getDuelResultTitles(duelData.winner, duelData.loser, duelData);

	// /////
	// const unbClient = new unbapi.Client(process.env.UBTOKEN);
	// const bonus = channel?.isThread ? 500 : 250;
	// await unbClient.editUserBalance(guild.id, duelData.winner.uid, { cash: bonus })
	// await unbClient.editUserBalance(guild.id, duelData.loser.uid, { cash: bonus })
	// /////
	
	let logEmbed = new EmbedBuilder().setTitle(`${DUELXPTITLE} - ${shortDate}`)
		.setThumbnail(THUMB.DUEL)
		.setDescription(`${emoji} ${reply}\n${LAYOUT.SPACER}`)
		.addFields([
			{name:winTitle, value: win},
			{name:lossTitle, value: loss},
		]);

	//Tells the players where and how to log their rewards, and when the day's cap resets, which is the same for both. A rejected duel has none to
	//log, and uses none of the cap
	if (!rejected)
		logEmbed.addFields([buildLogRewardsField(duelData.winner.xp.reset)]);

	//The DMs' note above "Log Your Rewards" (or last without it), and a line if a DM changed the duel (awards/notes.js, awards/edit.js)
	logEmbed = progress.finishLogEmbed(logEmbed);

	var pingChan = message.guild.channels.resolve(config.chan.xpLog);
	if (DEBUG)
		pingChan = message.channel;

	//DEV breaks the pings on purpose, so that testing never pings anyone
	const ping = DEBUG ? "~" : "@";
	//Only players who got exp are pinged, so a rejection pings nobody. Gold will count too, once duels give it
	const pings = [duelData.winner, duelData.loser].filter(side => side.xp.xp > 0).map(side => `<${ping}${side.uid}>`).join(" ")
	//An exp log post sent before a restart is used again, so the players aren't pinged twice. A silent rejection sends none
	let msg = progress.log;
	if (!msg && !progress.silent)
	{
		msg = await pingChan.send({content:pings,embeds:[logEmbed]})
		await progress.saveLogPost({ log: { channel: msg.channelId, id: msg.id } });
	}

	let embed = EmbedBuilder.from(message.embeds[0].toJSON());
	//When it was decided, in each reader's own time zone. Below it who did, and a link to the exp log post if there is one
	const decided = `<t:${Math.floor(Date.now() / 1000)}:f>\n<@${user.id}>`
	const link = msg ? `${decided} [Link](${msg.url})` : decided
	embed.addFields([{name:`${emoji} ${reply}`, value:link}]);
	setDuelApprovalFooter(embed, duelData.closedAt, true);
	//The decision is saved in this same edit, and the post gets its new buttons (saveDuelDecisionToPost in awards/approval.js)
	await saveDecision({embeds:[embed], components:[]}, duelData, msg);

	//Add a react to the original initiative post when decided by a DM. The decision is saved by now, so this never throws
	await addReaction(message.client, {channel:duelData.channel, id:duelData.id}, emoji);
}

module.exports = {
	processDuel,
	autoCloseDuel,
	approveDuel,			// For awards/approval.js
	setDuelApprovalFooter,	// For Undo and Reopen in awards/undo.js, which put the approval post back as it was
	getApprovalButtons,		// The same, and for awards/edit.js
	getDuelDecisionLabel,	// For Undo and Reopen
	buildDuelResultFields,	// For awards/edit.js, which writes the winner and the loser again
	getDuelResultTitles,	// For Calcs in awards/types/duel/details.js
	resetDuelButton
}