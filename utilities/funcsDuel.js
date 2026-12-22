const { EmbedBuilder, ButtonStyle, MessageFlags } = require('discord.js')

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const Utils = require(`./utilFuncs.js`)
const Prompt = require(`./promptUtils.js`);
const MsgUtils = require(`./messageUtils.js`);
const ChanUtils = require(`./channelUtils.js`);
const LevelUtils = require(`./levelUtils.js`);
const ExpUtils = require(`./expUtils.js`);

const Mutex = require(`./mutexUtils.js`);
const Embed = require(`./EmbedPaginator.js`)
const { EDIT, LAYOUT, NOTE, STAGE, THUMB } = require(`./awards/constants.js`);
const { showProgress, describeHP, describePlayer, ask, askWinner, askOfficial } = require(`./awards/prompts.js`);
const { addReaction } = require(`./awards/posts.js`);

const DEBUG = config.DEV;
const DELETE_ON_UNDO = true
const MIN_CHARS = DEBUG ? 0 : 750;
const MIN_POSTS = DEBUG ? 0 : 3;
const DUELTITLE = `${config.emoji.xp} Duel Complete`;
const DUELXPTITLE = `${config.emoji.xp} Duel`
const JSONURL = "http://tinyurl.com/tjson?input=";

/// Error Messages
const ERROR_WRONG_CHANNEL = "Cannot process duels in this channel."
const ERROR_RP_CHANNEL = "*Please run this in the Mechanics channel*"
const ERROR_ACTIVE_DUEL = "**Duel Active**\nPlease end the duel with `!i end` before running this command.\n*If there is still a pinned message after ending, please inform a DM on Duty.*"
const ERROR_PROCESS_DUEL = "Already processing this duel"
const ERROR_NO_MECH = "**No duel found**\n*Run this command in the associated Mechanics channel.*"
const ERROR_NO_DUEL = "**No duel found**\nThe most recent duel may have already been processed.\n*If this is in error, please inform a DM on Duty.*"
const ERROR_NO_RP = "**No roleplay found**\nThere is no RP found for the current duel.\n*If you need help, please ask a DM on Duty.*"
const ERROR_PARTICIPANTS = "**Not a 1v1 duel**\nA duel needs exactly 2 characters with a known level, each with their own player."
const ERROR_DM = "\n*If this is in error, please contact a DM on Duty.*"
const LEFT_OUT_HELP = "Fine for companions, summons and monsters."
const ERROR_SETUP = `\n${LEFT_OUT_HELP} If one of them is your character, run \`!setup\` and try again.`

const CONFIRM_INSTRUCTIONS = `React with 👍 if this looks correct.\n__If your level looks wrong__: \n• React with 👎 to cancel`
const REFRESH_INSTRUCTIONS = `• Go to <#704307298407022622> and run \`!xp\`\n• Come back and do the \`duel\` command again.`
const WRONG_WINNER_INSTRUCTIONS = `__If the winner or HP looks wrong__: \n• React with 👎 and tell a DM on Duty`
const NOT_OFFICIAL = "Nobody chose how to close it in time."
const CONFIRM_FOOTER = `👍 confirm (both players) / 👎 cancel (one player).\nWill auto-confirm after 30 seconds.`
/// 

/// REGEX
const PLAYER_MATCH = /.* \(Round ([0-9]+)\).*: (.*) \(<@([0-9]+)>\).*/gim;
//const CHAR_MATCH = /(?:[0-9]+:| +-) (.*) <([0-9]+)\/[0-9]+ HP>.*/gim;
const CHAR_MATCH = /(?:[0-9]+:| +-) (.*) <([0-9]+)\/([0-9]+) HP(?:, [0-9]+ temp)?>.*/gim;
const ROUND_MATCH = /.*\(round ([0-9]+)\)/i;
const INIT_REGEX = /Initiative [0-9]+ \(round [0-9]+\)/i;
const INIT_MATCH = /\-*COMBAT ENDED\-*/i;
const GROUP_REGEX = /.* (?:was )?added to (?:combat with initiative [0-9]+ as part of )?group .*\./gim;

const Debug = config.DEV;
const dmPingChannel = Debug ? config.debug.dmPing : config.chan.dmPing;

///
/// Process the most recent duel in the channel where the command was run
/// @interaction: The command. Questions go through it, so they are as private as its reply
/// @message: Optionally, the message on which the menu command was run
/// @onClosed: Optionally, called with the finished duel data once it has been sent to the DMs (shadow mode)
///
async function processDuel(interaction, message, onClosed=null)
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

	//Check pinned messages and early exit if there's an active init
	const pins = await mechChan.messages.fetchPins()
	if (pins.items.length > 0) throw new Error(ERROR_ACTIVE_DUEL);
	//Mutex to prevent the same duel from being processed twice
	Mutex.lock(mechChan, ERROR_PROCESS_DUEL);

	//Locking is outside the try: if someone else holds the lock, it isn't ours to release
	try {
		return await processLockedDuel({interaction, rpChan, mechChan, message, onClosed});
	} finally {
		//However it ended, including a crash, so that the duel can be tried again without restarting the bot
		Mutex.unlock(mechChan);
	}
}

///
/// The rest of processDuel, once the mechanics channel is locked. The caller releases the lock.
/// @interaction, @message, @onClosed: as for processDuel
/// @rpChan, @mechChan: The duel's two channels
///
async function processLockedDuel({interaction, rpChan, mechChan, message, onClosed})
{
	const guild = interaction.guild
	//A test posts nothing in the duel's channels, so the same duel can be closed again. In DEV, /duel with the "private"
	//option is always one. From the message menu, the moderator is asked at the end
	let isTest = config.DEV && interaction.ephemeral === true && !message;
	//A test with approval still sends the DMs their post, so that approving can be tried. Only offered in DEV
	let withApproval = false;

	await showProgress(interaction, STAGE.GATHER);
	//Get the raw duel & RP data and throw an error if we don't have any
	const rpData = await MsgUtils.getRoleplayData(rpChan, message);	
	let duelData = await getDuelData(mechChan, message);
	if (!duelData) return Mutex.unlock(mechChan, ERROR_NO_DUEL);
	if (!rpData) return Mutex.unlock(mechChan, ERROR_NO_RP); 
	
/*/ ^^^ Gathering all necessary data                    \*\
|*| <<< TODO: Branch off here for informational output  |*|
\*\ vvv Proccessing data for approval                   /*/

	//Consolidate the RP and Duel data
	duelData = await consolidateData(duelData, rpData);
	//Noted now, because verifyParticipants removes them
	const leftOut = Object.values(duelData.characters).filter(char => !char.pc).map(char => char.name);
	
	//Verify that there were exactly two participants
	const participants = await verifyParticipants(duelData);	
	if (null == message && participants !== true) 
		return Mutex.unlock(mechChan, participants);
	//Even a mod can't force a duel without a winner and a loser to award
	const missing = describeMissingPCs(duelData);
	if (missing)
		return Mutex.unlock(mechChan, missing);
	
	//Verify that both participants put in sufficient effort in their roleplay
	//Override / ignore this if the duel is being force-validated by a mod.
	const rpValid = await verifyRoleplay(duelData);
	if (null == message && rpValid !== true)
		return Mutex.unlock(mechChan, rpValid);

	//Determine the winner of the duel
	const outcome = await determineWinner(duelData, interaction);
	if (outcome.aborted)
	{
		const choice = message ? await askOfficial(interaction) : null;
		if (message && !choice) return getCancelReply(NOT_OFFICIAL);
		return await abortDuel({rpChan, mechChan, isTest: isTest || choice == "test", user:outcome.aborted});
	}
	if (!outcome.winner || !outcome.loser)
		return getCancelReply(outcome);
	duelData.outcome = outcome
	duelData = calculateExp(duelData);

/*/                                                    \*\ 
|*| ^^^ Processed all necessary data                   |*|
|*| <<< TODO: Branch off here for informational output |*|
\*\                                                    /*/

	const cleanedData = cleanData(duelData);
	const confirm = await awaitConfirmation(interaction, cleanedData, duelData.characters, leftOut);
	if (confirm !== true)
		return getCancelReply(confirm.error);

	//From the message menu, the moderator decides last whether this is for real. Nothing has been posted yet
	if (message)
	{
		const choice = await askOfficial(interaction);
		if (!choice) return getCancelReply(NOT_OFFICIAL);
		isTest = choice != "official";
		withApproval = choice == "testApproval";
	}
	if (isTest && !withApproval) return await showTestResult(interaction, duelData, cleanedData);
	await showProgress(interaction, STAGE.CLOSE);

	cleanedData.channel = mechChan.id
	cleanedData.id = duelData.startId
	cleanedData.links = {
		rp:rpData.start,
		duel:duelData.start
	}

	//A test only shows the transcript to the person who ran it, so the DMs' post has no link to it
	const transcriptLink = await sendTranscript(duelData, post => isTest ? sendPrivately(interaction, post) : mechChan.send(post));
	if (!isTest)
	{
		cleanedData.transcript = transcriptLink?.url
		//The scene break that marks the duel as closed
		mechChan.send("``` ```");
	}
	//What the new code can't read from the duel itself, for the award file
	const details = {
		rp:{[cleanedData.winner.uid]:cleanedData.winner.rp, [cleanedData.loser.uid]:cleanedData.loser.rp},
		roleplay:{channel:rpChan.id, start:rpData.startId},
		transcript:isTest ? null : transcriptLink?.id ?? null
	}
	const dmEmbed = await sendApprovalMessage(cleanedData, guild, duelData.characters, details, isTest);
	await attachButtons(dmEmbed);

	cleanedData.link = dmEmbed.url;
	const playerEmbed = await closeScene(cleanedData, duelData.characters);

	//The summary, and the scene break with the Start New Duel button
	if (!isTest)
	{
		if (mechChan.isThread)
			await rpChan.send({embeds:[playerEmbed]})
		await resetDuelButton(rpChan)
	}

	onClosed?.(cleanedData);
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[playerEmbed]}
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
/// End a test: show the person who ran it the transcript and what the duel would have earned. Nothing is posted, logged or
/// compared, so the duel can still be closed for real.
/// @interaction: The command
/// @duelData: The duel, with its events
/// @winner, @loser: The finished duel's two sides
/// → the command's reply
///
async function showTestResult(interaction, duelData, {winner, loser})
{
	await sendTranscript(duelData, post => sendPrivately(interaction, post));
	const embed = new EmbedBuilder()
		.setTitle("Duel Test")
		.setThumbnail(THUMB.DUEL)
		.setDescription(`This is what the duel would earn, before the daily cap.\n${LAYOUT.SPACER}`)
		.addFields([
			{name:`👑 Win: ${winner.char} (Level ${winner.level})`, value:`${getExpField(winner, true, true)}\n${describeHP(duelData.characters[winner.char])}`},
			{name:`💀 Loss: ${loser.char} (Level ${loser.level})`, value:`${getExpField(loser, true, true)}\n${describeHP(duelData.characters[loser.char])}`}
		])
		.setFooter({text:"Nothing was posted or logged. The duel can still be closed officially."});
	//The empty content clears what showProgress wrote
	return {content:"", embeds:[embed]};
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
/// The reply when a question was answered with a cancel, or the winner question wasn't answered properly
/// @reason: What happened, in plain words
///
function getCancelReply(reason)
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
/// Get the duel data
///
async function getDuelData(mechChan, message=null)
{
	let duel = null;
	if (message)
	{
		if (parseInitiative(message))
			duel = await MsgUtils.findNextBreak(mechChan, message)
		else
			duel = await MsgUtils.findFenceposts(mechChan, message, 5000)
	}
	else
	{
		duel = await MsgUtils.findLastBreak(mechChan, 1000);
	}
	if (!duel) return null;

	var duelData = parseDuel(duel.messages);
	if (duelData)
	{
		const start = duel.messages[0];
		duelData.startId = start.id;
		duelData.start = start.url;
	}
	return duelData;
}

//
// Parse the initiative message to create duel data from it
//
function parseInitiative(message)
{
	var duelData = {	
						guild:message.channel.guild.id,
						channel:message.channel.id,
						rounds:0,
						characters:{},
						players:{},
						events:[]
				   };

	if (!INIT_MATCH.test(message.content)) return null;

	//Get the duration (in rounds)
	if (!ROUND_MATCH.test(message.content)) return null;
	duelData.rounds = message.content.match(ROUND_MATCH)[1];

	//Parse for character names & generate the char data for the duel
	var matches = [...message.content.matchAll(CHAR_MATCH)];
	matches.forEach(match=>{
		var name = match[1].replace(/\"/g,'');
		var hp   = match[2];
		var maxHp = match[3];
		duelData.characters[name] = { name: name, hp: hp, maxHp: maxHp, user: 0};
	});

	return duelData;
}

//
// Parse all provided messages for duel events
//
function parseDuel(messages)
{
	//Start with the Initiative
	var duelData = parseInitiative(messages[0]);
	if (!duelData) return null;

	let round = '0';
	duelData.events = [];	
	//Parse each message for relevant data
	for (let message of messages)
	{
		//We only care about Avrae messages, skip everything else
		if (message.author.id != config.bots.avrae) continue;

		let event = {round:round, msg:message.url};

		//If it's an embed, it's an Avrae response to an action. Save it.
		if ((message.embeds.length > 0)&&(message.embeds[0].title))
		{	
			var embed = message.embeds[0];
			event.event = embed?.title;
			event.result = embed?.footer?.text.replaceAll('\n',' | ');
		}
		//If it's not an embed, try to see if it's a Next Turn message
		else if (message.content)
		{				
			//Use it to track the round, and map the UID to the character
			var match = [...message.content.matchAll(PLAYER_MATCH)];
			if (match.length > 0)
			{	
 					 round = match[0][1];
				const name = match[0][2];
				const id   = match[0][3];
				if (duelData.characters.hasOwnProperty(name))
					duelData.characters[name].user = id;
			}
			//Save everything else as an event (no result)
			event.event = message.content;
		}
		else
		{
			event.event = "*Unknown event*";
			continue
		}
		
		//Skip known irrelevant messages & massage the data a little
		if ((INIT_REGEX.test(event.event))||
			(GROUP_REGEX.test(event.event))||
			(event.event.includes("removed from all groups"))||						
			(event.event.includes("Everyone roll for initiative"))||
			(event.event.includes("Current initiative"))||
			(event.event.includes("takes a Long Rest!"))||
			(event.event.includes("Cannot cast spell!"))||
			(event.event.includes("Level Summary for"))||
			(event.event.includes("needs help with"))||
			(event.event.includes("Selection timed out or was cancelled.")))
			continue;

		const AddInitRegex = /with initiative 1d20 .*/i;
		event.event = event.event.replace(AddInitRegex, "...");

		duelData.events.push(event);
		if (event.event == "Combat ended.") break;
	};
	return duelData;
}

///
/// Consolidate the RP, duel, and level data into the duel data
///
async function consolidateData(duelData, rpData)
{
	duelData.players = duelData.players || {};	
	var chars = duelData.characters;
	var charNames = Object.keys(chars)
	await Utils.asyncArrayForEach(charNames, async (name)=>
	{			
		//Identify the levels of the characters
		const char = chars[name];
		const query = {name:char.name, user:char.user};
		const charData = await LevelUtils.getLevelData(query);

		//If the database doesn't have any level, bail
		if (!charData||!charData.user||!charData.level)
			return null;
		
		duelData.characters[name].user = charData.user;
		duelData.characters[name].level = charData.level;
		var user = charData.user;

		//Organize the participants by player rather than character
		duelData.players[user] = duelData.players[user] || {chars:[],rp:{}};
		duelData.players[user].chars.push(name);
		duelData.characters[name].pc = true;
	});

	//Bring in the RP data	
	var players = Object.keys(duelData.players);
	players.forEach( user => 
	{
		const record = rpData?.[user] || {posts:0, length:0};
		duelData.players[user].rp = {posts:record.posts, length:record.length};
	});
	return duelData;
}

///
/// Check for number of player/PC participants (should be exactly 2)
///
function verifyParticipants(duelData)
{
	const players = Object.keys(duelData.players);
	const playerCount = players.length;
	const characters = Object.keys(duelData.characters);
	const pcs = characters.filter(char => duelData.characters[char].pc);
	const pcCount = pcs.length;

	if ((playerCount != 2)||(pcCount != 2))
	{	//Too few usually means that a character never got registered
		return `${ERROR_PARTICIPANTS}\n${listCombatants(Object.values(duelData.characters))}${ERROR_DM}`;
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
///
function listCombatants(chars)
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
		list += `\n**No level on record (${unknown.length}):**\n${toList(unknown)}${ERROR_SETUP}`;
	return list;
}

///
/// Explain why there aren't two player characters to award, or return null if there are.
/// A combatant only counts as one if consolidateData found its level, so the usual reason is a name that isn't in the
/// level database. Companions and monsters are listed too, because nothing tells them apart from an unknown character.
///
function describeMissingPCs(duelData)
{
	const chars = Object.values(duelData.characters);
	if (chars.filter(char => char.pc).length >= 2) return null;
	if (chars.length == 0)
		return "**No combatants found**\nNo names could be read from the initiative post.";

	return `${ERROR_PARTICIPANTS}\n${listCombatants(chars)}${ERROR_DM}`;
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

	//If we can't figure out the winner, prompt the player to select them
	if ((outcome.winner <= 0)||(outcome.loser <= 0))
	{
		outcome = await promptWinner(duelData, interaction)
	};

	return outcome;
}


///
/// If we couldn't find the winner automatically, ask with a menu
/// @duelData, @interaction: as for determineWinner
/// → { winner, loser }, { aborted } with the id of whoever ended the duel, or the reason as text if nobody was picked
///
async function promptWinner(duelData, interaction)
{
	const players = Object.keys(duelData.players);
	const chars = Object.keys(duelData.characters)
						.filter(c=>duelData.characters[c].pc)

	//Whoever ran the command may answer too
	const users = [...players, interaction.user.id];
	const options = chars.map(char => ({...duelData.characters[char], char}));
	const {index, aborted, canceled} = await askWinner(interaction, users, options);
	if (canceled)
		return canceled;
	if (aborted)
		return {aborted};

	const winName = chars[index];
	const lossName = chars[1-index];
	let outcome = {
		winner:{uid: duelData.characters[winName].user, char:winName },
		loser:{uid: duelData.characters[lossName].user, char:lossName }
	};

	return outcome;
}

///
/// Prompt user to type their response
/// Not used: the menu in awards/prompts.js asks this instead. Goes with the rest of the old code in Duel 13
/// @interaction: The command
/// @embed: The question, without its footer
/// @players: Ids of the people who may answer, if the question is public
///
async function promptWinnerInput(interaction, embed, players)
{
	embed.setFooter({text: "Type the number or `c` to cancel."});
	const { message, users } = await ask(interaction, players, embed);
	console.log("Authorized responders: ", users);
	let response = await Prompt.promptUserInputOption(interaction.channel, message, users)
	await message.delete();
	if (null === response)
		return "Nobody picked a winner in time.";
	//The prompt accepts these words as well as numbers. There is no winner to skip, so skipping cancels too
	if (["c","cancel","s","skip"].includes((''+response).toLowerCase()))
		return "Winner selection was canceled.";
	if (typeof response !== 'number')
		response = parseInt((''+response).replace(/\D/g,''));
	--response;	//Offset by 1 since we showed 1-based instead of 0-based
	return response;
}

///
/// Calculate the exp split between the two players based on the loser's level
///
function calculateExp(duelData)
{
	const winuid  = duelData.outcome.winner.uid;
	const winName = duelData.outcome.winner.char;	//players[winuid].char;
	const winner  = duelData.characters[winName];
	const winCap  = ExpUtils.getDuelExpCap(winner.level);

	const losuid  = duelData.outcome.loser.uid;
	const lossName= duelData.outcome.loser.char;	//players[losuid].char;
	const loser   = duelData.characters[lossName];
	const lossCap = ExpUtils.getDuelExpCap(loser.level);

	const exp = ExpUtils.getDuelExp(loser.level);

	const date = Utils.getDate();
	duelData.logDate = date.getTime();

	const winRaw = exp[0];
	const winExp = Math.min(winRaw, winCap);

	const lossRaw = exp[1];
	const lossExp = Math.min(lossRaw, lossCap);

	duelData.characters[winName].xp = { xp:winExp,	 cap:winCap	 }
	duelData.characters[lossName].xp = { xp:lossExp, cap:lossCap }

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

	cleanData.command = "duel";
	cleanData.logDate = duelData.logDate;
	duelData = cleanData;
	return duelData;
}

///
/// Pause and wait for confirmation from the player(s) before continuing
/// @interaction: The command. If its reply is private, only the person who ran it is asked
/// @duelData: The finished duel, with a winner and a loser
/// @characters: The duel's characters by name, for their HP. It isn't in duelData, because that goes in the approval post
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
	const win = `${winner.char} (Level ${winner.level})`;
	const loss = `${loser.char} (Level ${loser.level})`;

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
		return [{name:`👑 Win: ${win}`, value:describe(winner)},
				{name:`💀 Loss: ${loss}`, value:describe(loser)},
				...leftOutFields];
	};

	const embed = new EmbedBuilder();
	  	embed.setTitle(title);
	  	embed.setThumbnail(THUMB.DUEL);
	  	embed.setDescription(desc);
		embed.setFields(getFields());
		embed.setFooter({text:footer});
	const { message, users } = await ask(interaction, players, embed);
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
/// Send the finished duel to the DM channel for approval
/// @duelData: The finished duel, with a winner and a loser. Goes along in the post's Data link
/// @characters: The duel's characters by name, for their HP. Only shown, not kept in the link, which has limited room
/// @details: For the award file, see postApproval
/// @isTest: True if the duel stays open (a test with approval). The post then says so
/// → the sent message
///
async function sendApprovalMessage(duelData, guild, characters, details, isTest)
{
	const winner   = duelData.winner;
	const loser    = duelData.loser;
	const sides    = sideFields({...characters[winner.char], ...winner}, {...characters[loser.char], ...loser});
	const rpLink   = duelData.links.rp
	const duelLink = duelData.links.duel
	let transcript = duelData.transcript
	transcript = transcript ? `[Transcript](${transcript})` : "None"
	
	delete duelData.links
	delete duelData.winner.rp
	delete duelData.loser.rp
	delete duelData.transcript
	const encoded = encodeURIComponent(JSON.stringify(duelData));
	var dmEmbed = new EmbedBuilder() 
		.setTitle(DUELTITLE)
		.setThumbnail(THUMB.DUEL)
		.setDescription(LAYOUT.SPACER)
		.addFields([
			...sides,
			{name: "Start Links", value:`[Roleplay](${rpLink})\n[Duel](${duelLink})`, inline: true},
			{name: "Transcript", value: transcript, inline: true},
			{name: "Data",value:"[Data]("+(JSONURL+encoded)+")",inline: true}
		])
		.setFooter({text:approvalFooter(duelData.logDate)});

	const dmChan = guild.channels.resolve(dmPingChannel);
	//DEV breaks the ping on purpose, so that testing never pings anyone
	const ping = DEBUG ? "~" : "@";
	const post = {content:`${isTest ? "🧪 Test close, the duel is still open · " : ""}<${ping}&${config.role.Helper}>`,embeds:[dmEmbed]}
	return await postApproval(dmChan, post, guild.client, duelData, details);
}

///
/// The approval post's first two fields: who won and who lost, with their exp, RP and HP. Also used when a DM changes the winner
/// (awards/edit.js)
/// @winner, @loser: { uid, char, level, xp: { xp, cap }, rp: { posts, length }, hp, maxHp }
/// @draw: Whether a DM made it a draw. Both are then shown as that
///
function sideFields(winner, loser, draw = false)
{
	const describe = (side) => `${getExpField(side, true, true)}\n${describeHP(side)}`;
	const [win, loss] = sideTitles(winner, loser, draw);
	return [{name: win, value:describe(winner)}, {name: loss, value:describe(loser)}];
}

///
/// The names of the winner's and the loser's fields, on the approval post and the exp log post
/// @draw: Whether a DM made it a draw (awards/edit.js)
/// → [winner's, loser's]
///
function sideTitles(winner, loser, draw = false)
{
	const title = (result, side) => `${result}: ${side.char} (Level ${side.level})`;
	return [title(draw ? "⚖️ Draw" : "👑 Win", winner), title(draw ? "⚖️ Draw" : "💀 Loss", loser)];
}

///
/// The footer of an approval post that is waiting for a DM: when the duel was closed, and what the buttons do.
/// Also used by Undo and Reopen, which put a post back as it was (awards/undo.js)
/// @logDate: When the duel was closed, on the server clock
/// @withFile: For a post with an award file, which has no 👑 ⏸️ 💀 🔀 buttons (getApprovalButtons)
///
function approvalFooter(logDate, withFile = false)
{
	const fullDate = Utils.formatDate(new Date(logDate), "DD MMMM YYYY [ hh:mmpm ]")
	const footer = `Logged at (server time): ${fullDate}\n✅ Approve | ❌ Reject (no exp)`
	return withFile ? footer : `${footer}\n👑 Winner exp only | ⏸️ 50% to each | 💀 Loser exp only`
}

///
/// Send the approval post, with the award file on it if config.FEATURES.AWARDS.DUEL is "on". Without the setting, or if the
/// file can't be made, the post is sent as it is.
/// @duelData: The finished duel
/// @details: What the new code can't read from the duel itself: { rp, roleplay, transcript }
/// → the sent message
///
async function postApproval(dmChan, post, client, duelData, details)
{
	if (config.FEATURES.AWARDS.DUEL === "on")
	{
		try {
			//Loaded here, so that a problem in the new code can't stop the bot from closing duels
			const { sendWithAward } = require(`./awards/approval.js`);
			const sent = await sendWithAward(dmChan, post, {client, closed:duelData, details});
			if (sent) return sent;
		} catch (error) {
			console.error("Award file failed:", error);
		}
	}
	return await dmChan.send(post);
}


///
/// Build the Duel Complete summary, for the RP channel and the command's reply
/// @duelData: The finished duel, with a winner, a loser and the link to the approval post
/// @characters: The duel's characters by name, for their HP
/// → the embed
///
async function closeScene(duelData, characters)
{
	const date     = new Date(duelData.logDate);
	const fullDate = Utils.formatDate(date, "DD MMMM YYYY [ hh:mmpm ]")
	const win 	   = describePlayer(characters[duelData.winner.char])
	const loss 	   = describePlayer(characters[duelData.loser.char])
	const playerEmbed = new EmbedBuilder()
		.setTitle(DUELTITLE)
		.setThumbnail(THUMB.DUEL)
		.setDescription(`***Please wait** for a [@Helper](${duelData.link}) to verify this before you add your exp.\nIf anything looks incorrect, please notify a <@&${config.role.Helper}> immediately*\n${LAYOUT.SPACER}`)
		.addFields([
			{name:`👑 Win: ${duelData.winner.char} (Level ${duelData.winner.level})`, value:win},
			{name:`💀 Loss: ${duelData.loser.char} (Level ${duelData.loser.level})`, value:loss},
			{name:`Awards`, value:`Awards will be posted in <#${config.chan.xpLog}> once the duel has been reviewed by the DM staff.`}			
		]);
	playerEmbed.setFooter({text:"Logged at (Server Time): " + fullDate});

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
/// Attach the buttons to the DM 
///
async function attachButtons(embed)
{
	//A post with an award file gets other buttons. Loaded here, so that a problem in the new code can't stop the post's buttons
	let withFile = false;
	try {
		withFile = require(`./awards/store.js`).hasAward(embed);
	} catch (error) {
		console.error("Could not check for an award file:", error);
	}
	const rows = getApprovalButtons(withFile);
	await embed.edit({ components:rows })
}

///
/// The buttons of an approval post that is waiting for a DM. Also used by Undo and Reopen (awards/undo.js)
/// @withFile: For a post with an award file. It has the Edit and Note buttons (awards/edit.js, awards/notes.js) instead of the
///            👑 ⏸️ 💀 🔀 row, as Edit can make all of those changes. In DEV it also has a last row of buttons for testing
/// → the rows. The live bot never has the DEV row
///
function getApprovalButtons(withFile = false)
{
	const buttons = [
		{style:ButtonStyle.Success, emoji:"✅", label:"Approve", custom_id:"duel.approve"},
		{style:ButtonStyle.Danger, emoji:"❌", label:"Reject", custom_id:"duel.decline"},
//		{style:ButtonStyle.Secondary, emoji:"📜", label:"Transcript", custom_id:"duel.transcript"}
	]
	if (withFile)
		buttons.push(EDIT.BUTTON, NOTE.BUTTON)
	const rows = [Prompt.createButtonRow(buttons)]
	if (!withFile)
	{
		rows.push(Prompt.createButtonRow([
			{style:ButtonStyle.Secondary, emoji:"👑", custom_id:"duel.winOnly"},
			{style:ButtonStyle.Primary, emoji:"⏸️", custom_id:"duel.draw"},
			{style:ButtonStyle.Secondary, emoji:"💀", custom_id:"duel.lossOnly"},
			{style:ButtonStyle.Primary, emoji:"🔀", custom_id:"duel.reverse"}
		]))
	}
	//DEV only, on a row of their own. Both need the award file (awards/approval.js):
	//  Day Back  moves the duel's close time back a day, to try a late approval without waiting for the reset (backdateDuel)
	//  Break     breaks on purpose, to try the error report (breakDuel)
	if (DEBUG && withFile)
	{
		rows.push(Prompt.createButtonRow([
			{style:ButtonStyle.Secondary, emoji:"⏪", label:"Day Back (DEV)", custom_id:"duel.backdate"},
			{style:ButtonStyle.Secondary, emoji:"💥", label:"Break (DEV)", custom_id:"duel.break"}
		]))
	}
	return rows
}

///
///  
///
function retrieveDuelData(duelLogMessage)
{
	const fields = duelLogMessage?.embeds?.[0]?.fields
	const dataField = fields?.find(field => field.name == "Data");
	
	let data = dataField.value;
	//let data = fields?.[fields.length-1]?.value
	if (data)
	{
		data = data.replace("[Data]("+JSONURL,"");	//Strip the URL leaving just data
		data = data.substring(0, data.length - 1);	//Strip the trailing )
		data = decodeURIComponent(data);			//Decode the data into json string
		data = JSON.parse(data);					//Parse it into an object
	}
	return data;
}

///
///
///
function getWinLossRatio(subCommand)
{
	let winRatio=1
	let lossRatio=1
	switch(subCommand)
	{
		case "duel.approve":  winRatio = 1.0, lossRatio = 1.0; break;
		case "duel.reverse":  winRatio = 1.0, lossRatio = 1.0; break;			
		case "duel.winOnly":  winRatio = 1.0, lossRatio = 0.0; break;
		case "duel.lossOnly": winRatio = 0.0, lossRatio = 1.0; break;
		case "duel.draw":     winRatio = 0.5, lossRatio = 0.5; break;
		case "duel.decline":  winRatio = 0.0, lossRatio = 0.0; break;
	}
	return [winRatio, lossRatio]
}

///
/// Approve or reject a duel from its DM approval post: apply the daily cap, ask for a reason if the amounts change, then post
/// the exp log and mark the approval post as decided
/// @duelLogMessage: The DM approval post
/// @user: The DM whose decision it is. Only the id is used
/// @subCommand: The button: duel.approve, duel.decline, duel.winOnly, duel.lossOnly, duel.draw or duel.reverse. Posts with an award
///             file only have the first two
/// @duelData: The duel. Read from the post's Data link if not given. Posts with an award file pass it from the file
///             (utilities/awards/approval.js)
/// @capSides: Posts with an award file pass this, to use the new cap record instead of dailyExp. It gets the winner and the
///             loser after the button, and gives back both after the cap: [winner, loser]
/// @finish: Posts with an award file pass this, to make the approval post's last edit themselves, with the decision saved in
///             its file. It gets (view, duelData, logPost): view is the post's new text, { embeds, components }
/// @progress: Posts with an award file pass this, so that an approval cut off by a restart can carry on (awards/approval.js):
///             log     the exp log post sent before, which is used instead of sending another, or null
///             reason  the reason that post shows as "DM Comment", or null for none. Nothing is asked in the channel
///             silent  true for a rejection that sends no exp log post
///             note    saves the exp log post once it is sent: note({ log: { channel, id }, reason })
///             showNote  adds the DMs' note to a new exp log post, and says if the duel was changed by hand: showNote(embed)
///                       (awards/notes.js, awards/edit.js)
/// → { duelData, logPost }: the duel with the exp after the cap and the reason, and the exp log post (null if none was sent).
///   null if the cap failed
///
async function approveDuel(duelLogMessage, user, subCommand, duelData = retrieveDuelData(duelLogMessage), capSides = null, finish = null,
	progress = null)
{
	const channel = duelLogMessage.channel;
	const date = duelData.logDate;
	const cmd = duelData.command;
	const [winRatio, lossRatio] = getWinLossRatio(subCommand)
	
	//Update the exp being awarded by the ratio
	if ((winRatio == 0.5)||(lossRatio == 0.5))
	{
		const exp = ExpUtils.getDuelExpCap(duelData.loser.level)
		duelData.loser.xp.xp = exp;
		duelData.winner.xp.xp = exp;
	}
	duelData.winner.xp.xp *= winRatio;
	duelData.loser.xp.xp *= lossRatio;

	if (subCommand == "duel.reverse")
	{
		[duelData.loser.xp.xp, duelData.winner.xp.xp] = [duelData.winner.xp.xp, duelData.loser.xp.xp];
		[duelData.winner,duelData.loser]=[duelData.loser,duelData.winner]
	}
	
	//Update the daily total: in the new cap record if one was given, otherwise in dailyExp
	const [winner, loser] = capSides
		? await capSides(duelData.winner, duelData.loser)
		: [await ExpUtils.updateDailyExp(duelData.winner, cmd, date), await ExpUtils.updateDailyExp(duelData.loser, cmd, date)];
	if (winner == null || loser == null)
		return null;
	duelData.winner = winner;
	duelData.loser  = loser;
	duelData.subCommand = subCommand;
	duelData.winner.ratio = winRatio;
	duelData.loser.ratio = lossRatio;
	duelData.comment = null;
	
	//A post with an award file never asks in the channel: Edit and Reject have already asked privately (awards/edit.js, awards/ask.js)
	if (progress)
		duelData.comment = progress.reason;
	else if (winRatio < 1 || lossRatio < 1 || (subCommand == "duel.reverse"))
	{
		const prompt = await channel.send("Please provide a reason for the decision:")
		duelData.comment = await Prompt.promptUserInput(channel, prompt, [user.id])
		await prompt.delete();
	}
	
	const logPost = await postApprovedExp(duelLogMessage, duelData, user, finish, progress);
	return { duelData, logPost };
}

///
/// How a DM's decision is shown: its emoji, which is also the bot's reaction on the initiative post, and its words.
/// Also used by Undo and Reopen, to take that reaction off again (awards/undo.js)
/// @subCommand: The button
/// → { emoji, reply }
///
function decisionLabel(subCommand)
{
	switch(subCommand)
	{
		case "duel.approve":  return {emoji:"✅", reply:"Duel Approved"};
		case "duel.winOnly":  return {emoji:"👑", reply:"Duel Semi-Approved"};
		case "duel.lossOnly": return {emoji:"💀", reply:"Duel Semi-Approved"};
		case "duel.reverse":  return {emoji:"🔀", reply:"Duel Reversed"};
		case "duel.draw":     return {emoji:"⚖️", reply:"Draw Declared"};
		case "duel.decline":  return {emoji:"❌", reply:"Duel Rejected"};
	}
	return {emoji:undefined, reply:undefined};
}

///
/// Post the approved exp to the log channel, and mark the approval post as decided
/// @finish: Makes the approval post's edit instead, if given (see approveDuel)
/// @progress: Reuses an exp log post sent before a restart, and notes a new one, if given. Sends none for a silent rejection
///             (see approveDuel)
/// → the exp log post, or null if none was sent
///
async function postApprovedExp(message, duelData, user, finish = null, progress = null)
{
	const date      = new Date(duelData.logDate);
	const veriDate  = Utils.formatDate(Utils.getDate(), "DD MMMM YYYY [ hh:mmpm ]")
	const shortDate = Utils.formatDate(date, "DD MMM YYYY");
	const fullDate  = Utils.formatDate(date, "DD MMMM YYYY [ hh:mmpm ]")
	const winRatio  = duelData.winner.ratio;
	const lossRatio = duelData.loser.ratio;
	
	//How much one of the four old buttons reduced a side's exp. A rejection gives none, so there is nothing to explain
	const rejected  = duelData.subCommand == "duel.decline";
	const reduced   = (ratio) => (rejected || ratio==1)?"":`\n*Exp reduced to ${ratio * 100}% pre-cap*`
	const win       = getExpField(duelData.winner, true, false, true)
	const winNote   = reduced(winRatio)
	const loss      = getExpField(duelData.loser, true, false, true)
	const lossNote  = reduced(lossRatio)

	const {emoji, reply} = decisionLabel(duelData.subCommand);
	const [winTitle, lossTitle] = sideTitles(duelData.winner, duelData.loser, duelData.draw);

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
			{name:winTitle, value: win + winNote},
			{name:lossTitle, value: loss + lossNote},
		]);

	//Only shown when the DM gave a reason
	if (duelData.comment)
		logEmbed.addFields([{name:"DM Comment", value:duelData.comment}]);

	//Tells the players where and how to log their rewards. A field, not the footer, so the channel link and the command's formatting show.
	//A rejected duel has none to log
	if (!rejected)
		logEmbed.addFields([{name:"Log Your Rewards", value:`Log it in <#${config.chan.xpSpam}> using \`!xp <amt>\``}]);

	//When the day's cap resets. The same for both players, so it is shown once. Only the new cap record gives it.
	//A duel approved after its day ended was counted on that day, so its reset is in the past: it says "Reset", with a line under it saying why
	const { reset } = duelData.winner.xp;
	if (reset)
	{
		const late = reset * 1000 <= Date.now();
		let value = `${late ? 'Reset' : 'Resets'} <t:${reset}:f> (<t:${reset}:R>)`;
		if (late)
			value += `\n*Approved after reset. Counted against the closing day's cap.*`;
		logEmbed.addFields([{name:"Daily Cap", value}]);
	}

	//The DMs' note above "Log Your Rewards" (or last without it), and a line if a DM changed the duel, for posts with an award file
	//(awards/notes.js, awards/edit.js)
	logEmbed = progress?.showNote?.(logEmbed) ?? logEmbed;

	var pingChan = message.guild.channels.resolve(config.chan.xpLog);
	if (DEBUG)
		pingChan = message.channel;

	//DEV breaks the pings on purpose, so that testing never pings anyone
	const ping = DEBUG ? "~" : "@";
	//Only players who got exp are pinged, so a rejection pings nobody. Gold will count too, once duels give it
	const pings = [duelData.winner, duelData.loser].filter(side => side.xp.xp > 0).map(side => `<${ping}${side.uid}>`).join(" ")
	//An exp log post sent before a restart is used again, so the players aren't pinged twice. A silent rejection sends none
	let msg = progress?.log ?? null;
	if (!msg && !progress?.silent)
	{
		msg = await pingChan.send({content:pings,embeds:[logEmbed]})
		await progress?.note({ log: { channel: msg.channelId, id: msg.id }, reason: duelData.comment });
	}

	let embed = EmbedBuilder.from(message.embeds[0].toJSON());
	//Without an exp log post, the field only says who decided
	let link = msg ? `<@${user.id}> [Link](${msg.url})` : `<@${user.id}>`
	
	embed.addFields([{name:`${emoji} ${reply}`, value:link}]);
	embed.setFooter({text:`Logged at (server time): ${fullDate}\nVerified at: ${veriDate} by ${user.id}`})
	const row = Prompt.createButtonRow([
//			{style:ButtonStyle.Primary, emoji:"↩️", label:"Undo", custom_id:"duel.undo"},	
		{style:ButtonStyle.Secondary, emoji:"📜", label:"Transcript", custom_id:"duel.transcript"}
	])
	//Posts with an award file save the decision in this same edit, and choose their own buttons (awards/approval.js)
	const view = {embeds:[embed], components:[]};
	if (finish)
		await finish(view, duelData, msg);
	else
		await message.edit(view);

	//Add a react to the original initiative post when decided by a DM. The decision is saved by now, so this never throws
	await addReaction(message.client, {channel:duelData.channel, id:duelData.id}, emoji);
	return msg;
}

async function undoApproval(logMessage, client)
{
	let embed = logMessage.embeds[0];
	let removed = embed.fields.pop();
		removed = removed.value.split("/");
	let message = removed.pop().replace(")","");
	let channel = removed.pop();
		channel = await logMessage.guild.channels.resolve(channel);
	if (channel)
	{
		try {
			message = await channel.messages.fetch(message);
		} catch (error) {
			message = null;
		}
		if (DELETE_ON_UNDO && message && message.author.id == client.user.id)
			message.delete();
	}
	const rows = getApprovalButtons()
	logMessage.edit({embeds:[embed], components:rows});
}

///
/// Using the parsed event data, generate a transcript
///
async function generateTranscriptFromLog(duelLogMessage)
{
	const data = retrieveDuelData(duelLogMessage);
	const guild = duelLogMessage.guild;
	const mechChan = guild?.channels?.resolve(data.channel);
	const message = await mechChan?.messages?.fetch(data.id);
	return await generateTranscript(mechChan, message)
}	

async function generateTranscript(channel, message)
{	
	//Get the raw duel data and throw an error if we don't have any
	const duelData = await getDuelData(channel, message);
	if (!duelData || !duelData.events)
	{
		const embed = new EmbedBuilder().setTitle("Error: No Duel Data Found")
					.setThumbnail(THUMB.DUEL)
					.setDescription(`Must be done in a mechanics channel\n${LAYOUT.SPACER}`)
		return [embed]	
	}
	return generateTranscriptFromData(duelData)
}

function generateTranscriptFromData(duelData)
{
	if (!duelData.events) return null;
	
	//Options given here go on every page
	let embed = new Embed({thumbnail:{url:THUMB.DUEL}})
		embed.setTitle("Duel Transcript")
	//Only the first page gets the spacer. The paginator counts what is set here against Discord's size limit, but not the
	//options above, so a spacer among them could push a full page over the limit
		embed.setDescription(LAYOUT.SPACER)
	for (let round=0; round <= duelData.rounds; ++round)
	{
		let events = duelData.events.filter(event => (event.round == round));
		if (events.length > 0)
		{
			embed.addField(`Round ${round}`, "")
			events.forEach(event => 
			{
				let field = `[[jump](${event.msg})] \`${event.event}\``
				if (event.result)
					field += `\n • *${event.result}*`
				embed.extendField(field, `Round ${round} cont.`)
			})
			embed.closeField();
		}
	}

	return embed.embeds();
}

module.exports = {
	processDuel,
	getDuelData,			// For awards/types/duel/read.js
	approveDuel,
	undoApproval,
	approvalFooter,			// For Undo and Reopen in awards/undo.js, which put the approval post back as it was
	getApprovalButtons,		// The same
	decisionLabel,			// The same
	sideFields,				// For awards/edit.js, which writes the winner and the loser again
	resetDuelButton,
	generateTranscript,
	generateTranscriptFromLog
}