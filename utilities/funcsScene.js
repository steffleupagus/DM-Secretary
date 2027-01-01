const { EmbedBuilder, ButtonStyle, MessageFlags, MessageMentions, RESTJSONErrorCodes, TextInputStyle } = require('discord.js')
const { SortOrder } = require(`../utilities/enums.js`)
const ChannelMeta = require(`../database/chanMetaSchema.js`)
const ChanUtils = require(`../utilities/channelUtils.js`)
const ExpUtils = require(`../utilities/expUtils.js`)
const MsgUtils = require(`../utilities/messageUtils.js`)
const Prompt = require(`../utilities/promptUtils.js`)
const Embed = require(`../utilities/EmbedPaginator.js`)
const Mutex = require(`../utilities/mutexUtils.js`)
const Utils = require(`../utilities/utilFuncs.js`)
const util = require('util')
const { COMMAND_CANCELED, LAYOUT, LEVEL, TEXT_LIMIT, ROLEPLAY, THUMB } = require(`../utilities/awards/constants.js`)
const { processData, processCharData, consolidateData, assignExperience } = require(`../utilities/awards/participants/roleplay.js`)
//Called through the file, so that tests can answer the question
const Questions = require(`../utilities/awards/closingPrompts.js`)
const { buildLogRewardsField } = require(`../utilities/awards/posts.js`)
const { reportFault } = require(`../utilities/awards/report.js`)
const { hasAwardFile, readAwardForChange } = require(`../utilities/awards/awardFile.js`)
const { CLICK_REPLY } = require(`../utilities/awards/replies.js`)
//Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require(`../utilities/awards/statusRecordDB.js`)
const unbapi = require("unb-api")
const unbClient = new unbapi.Client(process.env.UBTOKEN)

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);

const NPC_RPP_AMOUNT = ROLEPLAY.RPP_MULT

const ERROR_NORP_CHANNEL = "Cannot process scenes in this channel. (Not an RP channel)"
const ERROR_DUEL_CHANNEL = "Cannot process scenes in this channel.\nRun `/duel` in the mechanics thread."
const ERROR_SCENE_LOCKED = "Already processing this scene. Please be patient."
const ERROR_CMD_CANCELED = COMMAND_CANCELED
const ERROR_NO_ROLEPLAY = "No roleplay to award. Either no post in this scene is long enough, or this isn't an RP channel."
const ERROR_NPC_CUT_OFF = "The last attempt to assign an NPC here was cut off, so its exp or RPP may have been given already.\nPlease ask a DM to check it and give what is missing by hand."
//What the command can answer without anything being broken. Any other error is reported in the debug channel
const UNREPORTED_ERRORS = [ERROR_NORP_CHANNEL, ERROR_DUEL_CHANNEL, ERROR_SCENE_LOCKED, ERROR_CMD_CANCELED]
const SCENE_BREAK_CLOSER = "``` ```"
const SCENE_COMMAND_TIME = (start, end, prefix='') => `${prefix}${Math.floor(end-start) / 1000} seconds.`

const STEP_MESSAGE_DATA  = "Gathering scene data. Please be patient."
const STEP_COLLECT_DATA  = "Gathering player & character data."
const STEP_PROCESS_DATA  = "Processing scene data. Please be patient."
const STEP_CONFIRM_DATA  = "Awaiting player confirmation."

const SCENE_EMBED_TITLE  = `${config.emoji.xp} Scene Complete`;
const SCENE_EMBED_TITLE_AUTO  = `${config.emoji.xp} Scene Auto-Closed`;
const SCENE_EMBED_DESC   = `***Please wait** for the DM staff to confirm this scene before you add your exp.\nAwards will be posted in <#${config.chan.xpLog}> once verified.*\n${LAYOUT.SPACER}`
const SCENE_EMBED_FOOTER = "If any of this information looks incorrect, inform a `@DM On Duty`."
const CONFIRM_INSTRUCTIONS = `React with 👍 if this looks correct.\n__If your level looks wrong__: \n• React with 👎 to cancel`
const REFRESH_INSTRUCTIONS = `• Go to <#${config.chan.xpLog}> and run \`!xp\`\n• Come back and do the \`scene\` command again.`
const CONFIRM_FOOTER = `👍 confirm / 👎 cancel.\nWill auto-confirm after 30 seconds.`

//const JSONURL = "https://onlinejsontools.com/url-decode-json?input=";
const OLDJSONURL = "https://d.jsonx.repl.co?x="
const JSONURL = "http://tinyurl.com/tjson?input="
const SCENEURL = "https://discord.com/channels/";

const Debug = config.DEV;

const PING_PREFIX = Debug ? '~' : '@'
const dmPingChannel = Debug ? config.debug.dmPing : config.chan.dmPing;
const xpLogChannel  = Debug ? config.debug.xpLog : config.chan.xpLog;

const { NPC, SKIP } = LEVEL;

const dmRoles = [ config.role.Staff, config.role.Moderator ];

///
/// Close a scene without asking anyone, once its thread is archived. The DMs get it to approve, and the thread gets a summary and
/// a scene break. Channels that belong to a player are skipped, unless it is forced. If the DMs' post can't be sent, the scene stays open.
/// If it fails, the scene debug channel gets the error and a link to the message, and the error is passed on.
/// Nothing happens if the scene is being closed already, such as by /scene while someone archives the thread: it would be awarded twice
/// @message: Any message in the scene's channel
/// @force: Only for the DEV menu command. Closes the scene that the message is in, instead of the channel's latest one, and also
///   works in a channel that belongs to a player
///
async function autoCloseScene(message, force = false)
{
	const channel = message.channel;
	if (Mutex.test(channel)) return;
	//Noted first, because posting in an archived thread opens it
	const wasArchived = channel.isThread() && channel.archived;

	Mutex.lock(channel);
	try { await processAutoClose(message, force); }
	catch (error)
	{
		await reportFault(error, { client:message.client, type:"scene", channel:channel.id, post:message.url, step:"auto-close" });
		throw error;
	}
	finally
	{
		//Also if it failed, because something may have been posted by then
		if (wasArchived) await archiveAgain(message);
		Mutex.unlock(channel);
	}
}

/// Archive a scene's thread again, after the bot's own posts opened it. Never throws: the scene is closed by then, so a failure is only reported
/// @message: A message in the thread
async function archiveAgain({ channel, client, url })
{
	try { await channel.setArchived(true); }
	catch (error) { await reportFault(error, { client, type:"scene", channel:channel.id, post:url, step:"archive" }); }
}

/// Does the work of autoCloseScene, which reports what goes wrong here
async function processAutoClose(message, force)
{
	const channel = message.channel;
	const channelId = channel.isThread() ? channel.parent.id : channel.id;
	const chanMeta = await ChannelMeta.findOne({channelId:channelId})
	if (!force && chanMeta?.userOwner && chanMeta?.userOwner?.length > 0)
	{
		console.log("Auto Close Skipped")
		return;
	}
	
//	if (!Debug) return
	let startTime = performance.now()
	var data
	data = await MsgUtils.getRoleplayData(channel, force ? message : null);
	//Nothing is posted, so the channel stays as it is
	if (!data?.start) throw new Error(ERROR_NO_ROLEPLAY);
	const start = data.start
	const closing = { mode:"archive", by:null, isTruncated:data.truncated };
	data = await processData(null, data)
	//Everyone wrote too little to be counted, so the DMs would get a post without any characters
	if (!data.length) throw new Error(ERROR_NO_ROLEPLAY);

	//The players' summary gets its own copy, with each character's names merged. It is made before the DMs' post, because making
	//that post changes the list it is given: merging names leaves gaps in it
	let pcData = JSON.parse(JSON.stringify(data));
	pcData = assignExperience(consolidateData(pcData));
	//And so does the comparison at the end
	const characters = JSON.parse(JSON.stringify(data));

	//Sort the DM's data
	keys = { "user":SortOrder.ASC, "char":SortOrder.ASC, "level":SortOrder.DESC };
	data.sort((a,b)=>{ return Utils.priorityCompare(a, b, keys) })
	// console.log(util.inspect(rpData, false, null, true /* enable colors */))

	let endTime = performance.now()
	//If this fails, nothing is posted in the thread, so the scene stays open
	const posts = await sendDMApprovalMessage(message, start, data, closing, SCENE_COMMAND_TIME(startTime, endTime) + "\nScene auto-closed");

	try
	{
		//Tell the players, one post at a time, so that the scene break comes last
		const embeds = generatePlayerConfirmEmbed(pcData)
		await Utils.asyncArrayForEach(embeds, async embed => {
			embed.setTitle(SCENE_EMBED_TITLE_AUTO);
			embed.setFooter({text: "This scene has been automatically closed\n" + SCENE_EMBED_FOOTER })
			await channel.send({embeds:[embed]})
		})
	}
	finally
	{
		//Even if the summary fails, the scene gets its break. Without one, the same RP could be awarded again
		await sendSceneBreak(message.client, channel, posts)
	}

	//The scene is closed by now, so this can't stop it
	await runShadowIfEnabled(message.client, { channel: channel.id, start, live: pcData, characters });
}

///
/// Shadow mode: compare a closed scene with what the new award code makes of it (utilities/awards/types/scene/shadow.js). It saves and
/// pays nothing. Never throws.
/// config.FEATURES.AWARDS.SCENE turns it on and off. Restart after changing it:
///   "on"       no comparison here: the approval post gets an award file instead (createAwardIfEnabled)
///   "shadow"   post the comparison in the scene debug channel
///   "off"      nothing
/// @client: The Discord client
/// @scene: The closed scene, see shadowScene
///
async function runShadowIfEnabled(client, scene)
{
	try
	{
		if (config.FEATURES.AWARDS.SCENE !== "shadow") return;
		//Loaded here rather than at the top of the file, so that a problem in the new code can't stop /scene from loading
		const { shadowScene } = require(`../utilities/awards/types/scene/shadow.js`);
		await shadowScene(client, scene);
	}
	catch (error) { console.error("Scene shadow mode failed:", error); }
}

///
/// Make the award file's data for a scene that is being closed (utilities/awards/types/scene/award.js), if
/// config.FEATURES.AWARDS.SCENE is "on". Never throws.
/// @interaction: The command that is closing the scene, or a message in its channel
/// @start: The link to the scene's first message
/// @rpData: The characters, not merged yet. Only copies of it are used, so it stays as it is
/// @closing: How the scene was closed, as for findSceneIssues in types/scene/award.js: { mode, by, isTruncated }
/// Returns: the award, or null if there is none. The approval post then goes out without a file
///
async function createAwardIfEnabled(interaction, start, rpData, closing)
{
	try
	{
		if (config.FEATURES.AWARDS.SCENE !== "on") return null;
		//Loaded here for the same reason as in runShadowIfEnabled
		const { createSceneAward } = require(`../utilities/awards/types/scene/award.js`);
		const copy = () => JSON.parse(JSON.stringify(rpData));
		const live = assignExperience(consolidateData(copy()));
		return await createSceneAward(interaction.client, interaction.guild, { channel: interaction.channel.id, start, live, characters: copy() }, closing);
	}
	catch (error)
	{
		console.error("Scene award failed:", error);
		return null;
	}
}


///
/// Close a scene for /scene or the message menu's "Conclude Duel/Scene". If it fails, the scene stays open, and the scene debug channel
/// gets the error with links to the channel and to the scene's last message. A refusal, such as a wrong channel, isn't reported
/// @interaction: The command, already answered. Its questions are as private as that answer
/// @message: Optionally, the message on which the menu command was run
/// Returns: true if the scene was closed, or else what to answer: a text, or a whole reply with an embed. Throws a refusal
///
async function processScene(interaction, message)
{
	//What is known about the scene, for the report. processLockedScene fills in the link to its last message
	const known = { end:message?.url ?? null };
	try { return await lockAndProcessScene(interaction, message, known); }
	catch (error)
	{
		if (UNREPORTED_ERRORS.includes(error?.message)) throw error;
		await reportFault(error, { client:interaction.client, type:"scene", channel:interaction.channel.id, post:known.end, step:"close" });
		return buildSceneReply("Scene Not Closed", "Something went wrong.\n\nPlease tell a DM on Duty. The bot's debug channel has the details.",
						 "No exp was awarded, and the scene is still open. Once this is fixed, run the command again.");
	}
}

/// Checks the channel, and keeps it locked while the scene is closed. For the rest, see processScene
async function lockAndProcessScene(interaction, message, known)
{
	//Check to make sure it's an Exp eligible scene or early out.
	const channel = interaction.channel
	const validChannel = await CheckValidChannel(channel);
	if (!validChannel && !Debug) return SCENE_BREAK_CLOSER;

	//Lock the channel so additional attempts to end this scene will fail. Outside the try: another command's lock isn't ours to release
	Mutex.lock(channel, ERROR_SCENE_LOCKED);
	let result;
	try { result = await processLockedScene(interaction, message, known); }
	finally { Mutex.unlock(channel); }

	//The scene is closed and unlocked by now, so this can't stop it
	if (result.closed) await runShadowIfEnabled(interaction.client, result.closed);
	return result.reply;
}

///
/// The rest of processScene, once the channel is locked
/// @known: Gets the link to the scene's last message, as end
/// Returns: { reply, closed }: what processScene gives back, and the closed scene for runShadowIfEnabled. A scene that stays open has no closed
///
async function processLockedScene(interaction, message, known)
{
	const startTime = performance.now()
	const channel = interaction.channel
	//A test posts nothing in the channel, so the same scene can be closed again. In DEV, /scene with the "private" option is always one.
	//From the message menu, the staff member is asked at the end
	let isTest = Debug && interaction.ephemeral === true && !message;
	//Send Approval still sends the DMs their post, so that approving can be tried. Only offered in DEV
	let withApproval = false;

	//Fetch the roleplay data from the specified channel / scene.
	//If no message specified, it will search for the moost recent scene break
	//If message is specified, it will search for scene break book ends in both directions.
	await updateStatus(interaction, STEP_MESSAGE_DATA)
	let rpData = await MsgUtils.getRoleplayData(channel, message);
	const start = rpData?.start;
	if (!start) return { reply:buildNoRoleplayReply() };
	known.end = rpData.end ?? known.end;
	//For the warnings on the DMs' post. Noted here, because reading the characters uses up the roleplay
	const closing = { mode:message ? "menu" : "command", by:interaction.user.id, isTruncated:rpData.truncated };

	//Take gathered stats & put them into a list of individual characters
	await updateStatus(interaction, STEP_COLLECT_DATA)
	rpData = await processData(interaction, rpData);
	if (null == rpData) throw new Error(ERROR_CMD_CANCELED);
	//Everyone wrote too little to be counted
	if (!rpData.length) return { reply:buildNoRoleplayReply() };

	// Consolidate the data & combine into a single record
	// Assign experience - This will just be a multiplier based on the RP associated with each character
	// so we can identify those who didn't RP enough to earn any
	await updateStatus(interaction, STEP_PROCESS_DATA)
	const pcData = assignExperience(consolidateData(JSON.parse(JSON.stringify(rpData))));

	//All processing is complete. Now we need to wait for the players to confirm their levels
	const endTime = performance.now()
	await updateStatus(interaction, STEP_CONFIRM_DATA)
	const confirm = await awaitConfirmation(interaction, pcData);
	if (confirm !== true) throw new Error(ERROR_CMD_CANCELED);

	//From the message menu, the staff member decides last whether this is for real. Nothing has been posted yet
	if (message)
	{
		const choice = await Questions.askCloseType(interaction, "scene");
		if (!choice)
			return { reply:buildSceneReply("Scene Canceled", "Nobody chose whether to close it for real.", "Nothing was posted. Run the command again to close this scene.") };
		isTest = choice != "official";
		withApproval = choice == "approval";
	}
	if (isTest && !withApproval) return { reply:showSceneTestResult(pcData) };

	//Once confirmed, send this to the DM ping channel
	//The comparison at the end gets its own copy, because making the DMs' post changes the list
	const characters = JSON.parse(JSON.stringify(rpData));
	const keys = { "user":SortOrder.ASC, "char":SortOrder.ASC, "level":SortOrder.DESC };
	rpData.sort((a,b)=>{ return Utils.priorityCompare(a, b, keys) })
	const posts = await sendDMApprovalMessage(interaction, start, rpData, closing, SCENE_COMMAND_TIME(startTime, endTime), isTest);
	if (isTest)
		return { reply:buildSceneReply("Scene Test", `The DMs got the approval post: ${buildApprovalPostLinks(posts)}`, "Nothing was posted in the channel. The scene can still be closed officially.") };

	//From the message menu, only the staff member sees the break. They may be closing an earlier scene while another one is going on
	if (message)
		await interaction.followUp({content:SCENE_BREAK_CLOSER, flags:MessageFlags.Ephemeral}).catch(console.error);
	else
		await sendSceneBreak(interaction.client, channel, posts);

	return { reply:true, closed:{ channel:channel.id, start, live:pcData, characters } };
}

/// Links to a scene's approval posts. A long scene has more than one, so then they are numbered
function buildApprovalPostLinks(posts)
{
	return posts.map(({ url }, i) => `[${posts.length > 1 ? `Part ${i + 1}` : "Open it"}](${url})`).join(" · ");
}

/// The command's reply if there is nothing to award. It is no scene break, because nothing was closed
function buildNoRoleplayReply()
{
	return buildSceneReply("No Scene To Close", "There is no roleplay to award since the last scene break.",
						   "If a scene is missing, ask a DM on Duty. Staff can still close an earlier one.");
}

/// A command's whole reply as one embed. The empty content and components clear what was there before
function buildSceneReply(title, text, footer)
{
	const embed = new EmbedBuilder().setTitle(title)
									.setThumbnail(THUMB.SCENE)
									.setDescription(`${text}\n${LAYOUT.SPACER}`)
									.setFooter({text:footer});
	return { content:"", embeds:[embed], components:[] };
}

///
/// End a test: say what everyone in the scene would have earned. Nothing is posted or logged
/// @characters: The merged characters, with their multiplier (assignExperience). They aren't changed
/// Returns: the command's reply
///
function showSceneTestResult(characters)
{
	const lines = characters.map(({ char, user, level, xp, rpp }) =>
	{
		const earns = level > 0 ? `\`${ExpUtils.calculateRoleplayExp(level, xp)}\`xp`
					: level == SKIP ? "nothing"
					: rpp ? `${config.emoji.rpp} \`${rpp}\``
					: "`NPC (Pending)`";
		return `**${char}** (${level > 0 ? level : level == SKIP ? "Skip" : "NPC"}) <@${user}> - ${earns}`;
	});
	//Discord allows 4096 characters
	const text = `This is what the scene would earn, before the daily cap.\n\n${lines.join("\n")}`.slice(0, 4000);
	return buildSceneReply("Scene Test", text, "Nothing was posted or logged. The scene can still be closed officially.");
}

///
/// Send the scene break that marks a scene as closed. If that fails, the scene is still open, so its approval posts are deleted again.
/// Otherwise it could be closed a second time and awarded twice. The error is passed on
/// @client: The Discord client, for a report
/// @posts: The scene's approval posts
///
async function sendSceneBreak(client, channel, posts)
{
	try { await channel.send(SCENE_BREAK_CLOSER); }
	catch (error)
	{
		await deleteSceneApprovalPosts(client, posts);
		throw error;
	}
}


async function updateStatus(interaction, content)
{
	await interaction.editReply({content:content, components:[]});
}

///
/// Make a character's field in the exp log post. This also pays an NPC's RPP, and uses up the old daily cap (ExpUtils.updateDailyExp),
/// unless that was done already. A scene with an award file brings the exp as data.capped: { xp, total, cap } (countSceneAgainstCap in
/// awards/types/scene/approval.js, countNPCAgainstCap in assignExp.js there), and data.isRppPaid if its RPP was paid (giveSceneRewards and payNPCRpp).
/// With an NPC's exp, data.before is the exp the character already had from this scene
/// @data: The character, as retrieveData gives it, with the multiplier in xp. It is changed
/// Returns: the field, { name, value }
///
async function generatePlayerXPField(interaction, data, idx)
{
	let level = data.level
	if (level == NPC) level = "NPC"
	data.rp.days = data?.rp?.days || data.daily?.length || "?";
	data.rpp = data.rpp ?? 0;
	data.xpMod = data.xpMod ?? data.xp;
	data.xp = data.level > 0 ? ExpUtils.calculateRoleplayExp(level, data.xp) : 0
	data.xpMod = data.level > 0 ? ExpUtils.calculateRoleplayExp(level, data.xpMod) : 0;


	console.log("Data: ",data)
	
	
	if (data.capped || (data.level && data.xpMod > 0))
	{		
		//Apply daily exp cap
		if (data.capped)
		{
			data.xpMod = data.capped.xp;
			data.xp = (data.before ?? 0) + data.capped.xp;
			data.xpData = data.capped;
		}
		else
		{
			const cmd = `scene${config.DEV ? "dev" : ""}`						
			const cap = 3 * ExpUtils.getRPExpCap(level);
			let xpData = {char:data.char,uid:data.user,xp:{xp:data.xpMod,cap},logDate:data.date}
				xpData = await ExpUtils.updateDailyExp(xpData, cmd, data.date);
			if (!xpData)
				throw "Something went very wrong..."
			//xpData is an object: {xp (final xp after cap applied), cap, total (cumulative daily total)}
			
			if (xpData.xp.xp < data.xpMod)
			{
				data.xp  = data.xp - data.xpMod + xpData.xp.xp;
				data.xpMod = xpData.xp.xp
			}			
			data.xpData = xpData.xp;
			console.log("\n\n\n", data, xpData)
		}
    
		const modification = `${data.char} (${data.level}) XP: +${data.xpData.xp} (${data.xpData.total} total)`
		console.log(modification)
		if (Debug)
			await interaction.followUp({content:modification, flags:MessageFlags.Ephemeral});
	}
	else if (data.rpp > 0)
	{
		if (!Debug && !data.isRppPaid)
		{
  			//Automatically apply the amount to the user					
			await unbClient.editUserBalance(interaction.guild.id, data.user, { cash: data.rpp })
							.catch(console.error);
		}
		const modification = `${data.char} (${data.level}) RPP: +${data.rpp}`
		console.log(modification)
		if (Debug)			
			await interaction.followUp({content:modification, flags:MessageFlags.Ephemeral});
	}
	else
		console.log(`== No modification for: ${data.char} (${data.level})`)
	
	let name   = `${data.char} (${level})`
	let value  = ""
	let footer = null
	if (data.name != data.char)
	{
		data.name = data.name.split("\u200B").join("`,`")
		value += `*RP as \`${data.name}\`*\n`
	}

	value += `<@${data.user}> - `;
	if ((data.level == NPC)&&(!data.rpp))
		value += `\`NPC (Pending)\`\n`
	else if (data.level == NPC && (data.rpp > 0 || data.rppMod))
		value += `${config.emoji.rpp} \`${data.rpp}\`\n`		
	else if (data.xp >= 0)
	{
		//if (!data?.xpData?.xp) data.xpData = {xp:0} 
		value += `\nGain: \`${data.xp}\`xp `
		//if (data.xpData.xp > 0)
		if (data.xp > 0)
			value += `[Cap: ||\`${data.xpData.total}\` / \`${data.xpData.cap}\`||]`
	}
	else
		value += `\`Error...\`\n`
	return {name,value}
}

///
///
///
async function generateXPEmbed(interaction, start, rpData, comment = "", footer = "")
{
	rpData = consolidateData(rpData);

	const reject = "scene.decline" == interaction.customId;
	const title = SCENE_EMBED_TITLE
	const desc = [reject ? "❌ Scene Rejected" : "✅ Scene Approved", comment, LAYOUT.SPACER].filter(Boolean).join("\n")
	
	let embed = new EmbedBuilder();
		embed.setTitle(title);
		embed.setDescription(desc);
		embed.setThumbnail(THUMB.SCENE);

	//rpData.forEach( (data, idx) => 
	await Utils.asyncArrayForEach(rpData, async (data,idx) =>
	{
		let level = data.level
		if (level <= SKIP || (data.xp <= 0 && data.rpp <= 0)) return; // level = "Skip"
		
		data.rp.days = data.rp.days || data.daily?.length || "?";
		data.rpp = reject ? 0 : (data.rpp || 0);
		data.xp = reject ? 0 : (data.xp || 0);
		data.date = interaction.message.createdTimestamp;
		const field = await generatePlayerXPField(interaction, data, idx);
		embed.addFields([field]);
	});

	embed.addFields([start]);
	if (footer)
		embed.setFooter({text:footer})		
	
	return embed;
}





module.exports = {
	processScene,
	autoCloseScene,
	handleApprove,
	handleEdit,
	handleNPC,
	handleReject,
	handleUndo,
	sendPlayerAwardLog,			//For utilities/awards/types/scene/approval.js
	askCharacterReassignment,	//For the tests
	buildSceneCharacterFields	//For utilities/awards/types/scene/edit.js
}




///
///	Extract data links into raw JSON data from a DM embed
/// Valid arguments:
/// 	retrieveData(interaction))
/// 	retrieveData(interaction.message))
/// 	retrieveData(interaction.message.embeds[0]))
/// 	retrieveData(interaction.message.embeds[0].fields))
/// 
function retrieveData(source)
{
	const sanitize = /([\:\/\.\?])/g
	const url = JSONURL.replace(sanitize,"\\$1") + "\(.*\)\\)"
	const regex = new RegExp(url)

	const oldUrl = OLDJSONURL.replace(sanitize,"\\$1") + "\(.*\)\\)"
	const oldRegex = new RegExp(oldUrl)

	const data  = []

	const message = source?.message || source;
	const embed  = message?.embeds?.[0] || message;
	const fields = embed?.fields || embed;
	if (!Array.isArray(fields)) return data;

	fields.forEach(field =>
	{
		let match = regex.exec(field.value || "");
		if (match)
		{
			match = match[1]
			match = decodeURIComponent(match)
			match = JSON.parse(match)
			data.push(match)
		}
		else
		{
			match = oldRegex.exec(field.value || "");
			if (match)
			{
				match = match[1]
				match = decodeURIComponent(match)
				match = JSON.parse(match)
				data.push(match)
			}
		}
	});
	return data;
}

///
/// Undo the accept/reject
///
async function handleUndo(interaction)
{
	const mutexId = interaction.message.id;
	Mutex.lock(mutexId, ERROR_SCENE_LOCKED);
	
	const embed  = interaction?.message?.embeds?.[0];
	const field  = {name:"Approval",value:`*Pending*`,inline:true};
	const update = EmbedBuilder.from(embed)
							   .setTitle(SCENE_EMBED_TITLE)
							   .spliceFields(-1, 1, field)	
	
	let link = (embed.fields.pop()).value.split("/");
	let msg  = link.pop().replace(")","");
	let chan = interaction.guild.channels.resolve(link.pop());
	try {
		msg = await chan?.messages?.fetch(msg) || null;
	} catch(e){ msg = null; }

	// if (msg)
	// 	await handleUndoExp(interaction, msg);
	
	if (chan && msg && msg.author.id == process.env.clientid)
		await msg.delete()

	const oldComponents = interaction.message.components[0];
	oldComponents.components.map( x => { x.data.disabled = false; return x });	
	await interaction.update({embeds:[update], components:[oldComponents]})	

	return Mutex.unlock(mutexId);
}

async function handleUndoExp(interaction, message)
{
	const cmd = `scene${config.DEV ? "dev" : ""}`							
	const xpEmbed = message?.embeds[0];
	xpEmbed.fields.pop()

	await Utils.asyncArrayForEach(xpEmbed.fields, async (field) =>
	{
		let data = {}
		if (!field.value.includes("Pending"))
		{
			const mention = new RegExp(MessageMentions.UsersPattern,"gim")
			const exp     = new RegExp("Gain: `([0-9]+)`xp","gim")	
			const cap     = new RegExp("Cap:.*\/ `([0-9]+)`","gim")
			try{
				data.char = field.name.replace(/ \([0-9]+\)$/gi,"")
				data.user = mention.exec(field.value)[1];
				data.xp   = {xp: -1 * parseInt(exp.exec(field.value)[1]),
							 cap:     parseInt(cap.exec(field.value)[1]) };
				data.date = interaction.message.createdTimestamp;
				data = await ExpUtils.updateDailyExp(data, cmd, data.date)
			}
			catch (e)
			{
				console.error(e); 
				console.error(field);
				data = null 
			}			
		}		
		console.log(data)
	});
}


///
/// Send a decided scene's exp log post, for a rejection too, which awards nothing. For an approval of a post without an award file,
/// this also pays the RPP of NPCs and uses up the old daily cap (see generatePlayerXPField), so it must run only once for each approval.
/// It says approved or rejected by which button was clicked
/// @interaction: The click on Approve or Reject, already answered
/// @data: The characters, as retrieveData gives them. They are changed. With an award file, hasChoice says whose exp the player still assigns
/// @footer: The text at the bottom, or null. Assign XP needs the approval post's id there
/// @finishLogEmbed: Optionally, makes the last changes to the embed and returns it, such as adding the award's note
/// Returns: the sent message
///
async function sendPlayerAwardLog(interaction, data, footer, finishLogEmbed = (embed) => embed)
{
	const reject = "scene.decline" == interaction.customId;
	//Found first: without the channel, nothing is paid here
	const xpChan = await interaction.guild.channels.resolve(xpLogChannel);
	if (!xpChan) throw new Error("The exp log channel wasn't found");

	//Looked for before the embed is made, because that changes the data
	const npcButtonRow = [];
	if (!reject && data.find(x => x.hasChoice || unassignedNPC(x)))
		npcButtonRow.push( Prompt.createButtonRow([{style:ButtonStyle.Secondary, emoji:"👥", label:"Assign XP", custom_id:"scene.npc"}]) )
	const players = [...new Set(data.map(x => x.user))];
	const pings = reject ? "" : `<${PING_PREFIX}${players.join("> <"+PING_PREFIX)}>`;

	const start = interaction.message.embeds[0].fields.find( x => x.name === "Scene" || x.name === "Start");
	const embed = await generateXPEmbed(interaction, start, data, null, footer);
	//Where and how to log the exp, as on a duel. A rejected scene has none to log. With an award file, finishLogEmbed adds when the cap resets
	if (!reject)
		embed.addFields([buildLogRewardsField()]);
	return await xpChan.send({content:pings, embeds:[finishLogEmbed(embed)], components:npcButtonRow});
}

///
/// Let DMs approve a scene. Only for a post without an award file, as are handleReject and handleUndo. One with a file is handled by
/// utilities/awards/types/scene/approval.js
///
async function handleApprove(interaction)
{
	const mutexId = interaction.message.id;
	Mutex.lock(mutexId, ERROR_SCENE_LOCKED);

	await interaction.deferUpdate();
	const embed = interaction?.message?.embeds?.[0];
	const data  = retrieveData(embed)

	const newField = {name:"✅ Scene Approved",value:`${interaction.user}`};
	const message = await sendPlayerAwardLog(interaction, data, interaction.message.id);
	newField.value += ` [Link](${message.url})`

	const update = EmbedBuilder.from(embed)
							   .spliceFields(-1, 1, newField)
	
	const oldComponents = interaction.message.components[0];
	const disabledComp = oldComponents.components.map( x => {
		x.data.disabled = true 
		return x
	});	
	const undo = Prompt.createButtonRow([{style:ButtonStyle.Primary, emoji:"↩️", label:"Undo", custom_id:"scene.undo"}])	
	await interaction.editReply({content:"", embeds:[update], components:[oldComponents,undo]})

	return Mutex.unlock(mutexId);
}

///
/// The text under a character in Edit's menu: the names they were played as, when those differ from the character's own, as on the approval
/// post. Otherwise empty, which shows none. Discord allows 100 letters
/// @entry: The character, as retrieveData gives it. Merged entries have several names, with an invisible separator between them
///
function describeRpNames({ name, char })
{
	if (name == char) return "";
	const text = `RP as ${name.split("\u200B").join(", ")}`
	return text.length > 100 ? `${text.slice(0, 99)}…` : text;
}

///
/// Ask a DM which character to change, and who it should be: another of the player's characters, an NPC, or skipped. Changes nothing
/// @interaction: The click on Edit, already answered
/// @data: The characters, as retrieveData gives them
/// @canReset: Whether the character at a place in the list gets a Reset button. Nothing uses this any more, and Scene 10 removes it
/// Returns: { data, from, to, level, index }: a copy of the characters with that one changed but not merged yet, its name before and after, its
///   level now, and its place in the list. { from, index, isReset } if the DM clicked Reset. null if the DM cancelled or didn't answer
///
async function askCharacterReassignment(interaction, data, canReset = () => false)
{
	const copy = () => JSON.parse(JSON.stringify(data));
	const changed = copy();
	try
	{
		//Shown from a copy of its own, because generating the embed changes the data
		const [preview] = generateDMEmbed(null, null, copy(), "").embeds();
		await interaction.editReply({embeds:[preview]})

		const options = data.map( x => Prompt.createSelectOption(x.char, describeRpNames(x), x.char) )
		const cancel = Prompt.createSelectOption("❌ Cancel", "", "null")
		const selectId = interaction.id + interaction.customId
		const select = Prompt.createSelectRow(selectId, [...options, cancel], 1, 1, 'Select Record to Edit...');

		const prompt = await interaction.editReply({components:[select]});
		let from = await Prompt.collectAllInteractions(prompt, {}, null).catch(async error => console.error(error))
			from = (Array.isArray(from)) ? from[0] : from;
		if (!from || from == "null") return null;

		//The player's other characters in the scene can be chosen too
		const index = changed.findIndex(x => x.char === from);
		const entry = changed[index];
		entry.sameUser = changed.filter(x => x.user === entry.user && x.char != entry.char)
								.map(x => { return {name:x.char,level:x.level} })
		const answer = await processCharData(interaction, entry, true, false, { canReset:canReset(index) });
		if (answer === "reset") return { from, index, isReset:true };
		changed[index] = answer;
		return { data:changed, from, to:answer.char, level:answer.level, index };
	}
	catch (error)
	{
		if (error?.message === COMMAND_CANCELED) return null;
		throw error;
	}
	finally
	{
		//Take the menu away, so that it can't be used again
		await interaction.editReply({content:"", components:[]}).catch(console.error);
	}
}

/// The fields that show the characters on an approval post. @data: The characters, as retrieveData gives them. They are changed
function buildSceneCharacterFields(data)
{
	return generateDMEmbed(null, null, data, "").embeds().flatMap(embed => embed.data.fields ?? []);
}

///
/// Let DMs forcibly update any record prior to approving it. Only for a post without an award file. One with a file is handled by
/// utilities/awards/types/scene/edit.js
///
async function handleEdit(interaction)
{
	const { message } = interaction;
	Mutex.lock(message.id, ERROR_SCENE_LOCKED);
	try
	{
		await interaction.deferReply();
		const embed = message.embeds[0];
		const change = await askCharacterReassignment(interaction, retrieveData(embed));
		if (!change)
		{
			await interaction.editReply({content:"Cancelled Edit", embeds:[], components:[]})
			return;
		}

		const update = EmbedBuilder.from(embed).setFields([...buildSceneCharacterFields(change.data), ...embed.fields.slice(-2)]);
		await message.edit({embeds:[update]})

		const edit = change.from != change.to ? `${change.from} => ${change.to}` : change.to
		const response = new EmbedBuilder().setTitle("Edit Complete")
										   .setDescription(`${edit} [Updated](${message.url})`)
										   .setFooter({text:`${interaction.member.displayName}`})
		await interaction.editReply({content:"",embeds:[response], components:[]})
	}
	catch (error)
	{
		await reportFault(error, { client:interaction.client, type:"scene", channel:interaction.channel.id, post:message.url, step:"edit" });
		await interaction.editReply({content:"Something went wrong, and the debug channel has the details.", embeds:[], components:[]})
	}
	//Nothing is paid here, so another click can always try again
	finally { Mutex.unlock(message.id); }
}

///
/// Let DMs reject a scene
///
async function handleReject(interaction)
{
	const mutexId = interaction.message.id;
	Mutex.lock(mutexId, ERROR_SCENE_LOCKED);
	
	await interaction.deferUpdate();
	const embed = interaction?.message?.embeds?.[0];
	const data  = retrieveData(embed)

	const options = [
		{label:"Explain",description:"Provide a reason for the rejection (will prompt)", value:"explain"},
		{label:"None",   description:"Reject the scene without providing a reason.", value:"none"},
		{label:"Silent", description:"Silently reject the scene without posting to Loot Log.", value:"silent"},
		{label:"❌ Cancel",value: "cancel"}
	]
	
	let promptModal = async function(selectInteraction, args)
	{
		//Show the prompt and wait for input
		const input = Prompt.createTextInputRow("reason", "Explanation", "Why was this scene rejected?", 
												TextInputStyle.Paragraph, 0, 1000)
		const output = await Prompt.promptModal(selectInteraction, `Rejection Explanation`, interaction.id, [input]);	
		if (output)
		{
			let result = {}
			await output.deferUpdate()
			output.fields.fields.map(field => { result[field.customId] = field.value; })			
			return result.reason;
		}
		return null
	}
	const callbacks = { "explain": {func:promptModal, args:null}};	

	const oldComponents = interaction.message.components[0];
	oldComponents.components.map( x => { x.data.disabled = true; return x });	
	
	const selectId = interaction.id + interaction.customId
	const select = Prompt.createSelectRow(selectId, options, 1, 1, 'Reason for Rejection');	
	const prompt = await interaction.editReply({components:[oldComponents,select]});
	let response = await Prompt.collectAllInteractions(prompt, callbacks, null, Prompt.Time.Long)	
								.catch(async error => console.error(error))
		response = (Array.isArray(response)) ? response[0] : response;
	
	if (!response || "cancel" == response)
	{
		oldComponents.components.map( x => { x.data.disabled = false; return x });	
		await interaction.editReply({components:[oldComponents]})
		return Mutex.unlock(mutexId);
	}

	const newField = {name:"❌ Scene Rejected",value:`${interaction.user}`};
	const footer = ("none" != response) ? `DM Note: ${response}` : "DM Note: [None]";
	if ("silent" != response)
	{
		const message = await sendPlayerAwardLog(interaction, data, footer);
		newField.value += ` [Link](${message.url})`
	}

	const update = EmbedBuilder.from(embed)
							   .spliceFields(-1, 1, newField)

	const undo = Prompt.createButtonRow([{style:ButtonStyle.Primary, emoji:"↩️", label:"Undo", custom_id:"scene.undo"}])	
	await interaction.editReply({content:"", embeds:[update], components:[oldComponents,undo]})

	return Mutex.unlock(mutexId);
}



function unassignedNPC(data)
{
	const isUnassignedNPC = data.level == NPC && data.xp > 0 && !data.rpp
	return isUnassignedNPC
}

///
/// Find which field of the exp log post belongs to which character. Both have the same order, but the post leaves out who was skipped (generateXPEmbed),
/// so a place in the scene's data can be another place on the post. Names can't be used for this, because an NPC can have posted under another name
/// @data: The characters of the approval post
/// Returns: a list as long as the data, with each character's place on the exp log post, or -1 without one
///
function getLogFieldPlaces(data)
{
	const shown = data.filter(x => x.level > SKIP);
	return data.map(x => shown.indexOf(x));
}

///
/// Let a player choose what happens to the exp of their NPC or Level 20. Staff and Moderators can do it for anyone.
/// A fault is reported in the debug channel, and the post is always unlocked again. assignNPC makes sure nothing is given twice
/// @interaction: The click on Assign XP, on an exp log post
///
async function handleNPC(interaction)
{
	const { message } = interaction;
	const ephemeral = interaction.channel.id == xpLogChannel ? {flags:MessageFlags.Ephemeral} : {};
	await interaction.deferReply(ephemeral);
	Mutex.lock(message.id, ERROR_SCENE_LOCKED);
	try { await assignNPC(interaction); }
	catch (error)
	{
		await reportFault(error, { client:interaction.client, type:"scene", channel:interaction.channel.id, post:message.url, step:"assign" });
		const embed = new EmbedBuilder().setDescription("Something went wrong. The staff can see the details. Please ask a DM for help.")
		await interaction.editReply({content:"", embeds:[embed], components:[]});
	}
	finally { Mutex.unlock(message.id); }
}

///
/// Does the work of handleNPC. If the scene's award file has anyone who is marked for a choice, chooseForEntry does it all (awards/types/scene/assignExp.js).
/// The rest is for older scenes, until Scene 10.
/// If an older scene has an award file, the exp counts against the cap record, on the day the scene was closed (countNPCAgainstCap in assignExp.js),
/// and RPP is paid so that Undo can take it back (payNPCRpp there). Otherwise the live bot's own code gives both.
/// The exp or RPP is given just before the exp log post is changed. So a rewardStatus record (awards/statusRecordDB.js) is kept from before the one
/// until after the other. If it is still there on a click, that was cut off, and it is refused, because nobody knows whether it was given
///
async function assignNPC(interaction)
{
	//Loaded here, as in createAwardIfEnabled
	const { getSceneFromAward } = require(`../utilities/awards/types/scene/award.js`);
	const { chooseForEntry, countNPCAgainstCap, payNPCRpp } = require(`../utilities/awards/types/scene/assignExp.js`);
	const logId = interaction.message.id;
	const status = StatusRecordDB.awardStatusDB();
	if (await status.loadStatus(logId))
	{
		const embed = new EmbedBuilder().setDescription(ERROR_NPC_CUT_OFF)
		await interaction.editReply({embeds:[embed]});
		return;
	}

	const modDM   = Utils.hasAnyRole(interaction.member, dmRoles)
	const dmChan  = await interaction.guild.channels.resolve(dmPingChannel);	

	//Extract the embed data we need from the exp embed and the DM embed
	const xpEmbed = interaction?.message?.embeds?.[0];
	const footer  = xpEmbed?.footer?.text;
	const dmMsgId = footer.split('|')[0] || null;
	const dmEmbed = await dmChan?.messages?.fetch(dmMsgId).catch(error =>
	{
		if (error?.code === RESTJSONErrorCodes.UnknownMessage) return null;
		throw error;
	});
	if (!dmEmbed)
	{
		//The bot still pays the RPP if the exp log post says so. Then nobody should give it by hand
		const { promisesRpp } = require(`../utilities/awards/types/scene/logPost.js`);
		const { POST_DELETED, POST_DELETED_RPP_LATER } = CLICK_REPLY.SCENE_CHOICE;
		const embed = new EmbedBuilder().setDescription(promisesRpp(xpEmbed) ? POST_DELETED_RPP_LATER : POST_DELETED)
		await interaction.editReply({embeds:[embed]});
		return;
	}
	//The award file on the approval post, or the Data links of a post without one
	const withFile = hasAwardFile(dmEmbed);
	const award = withFile ? await readAwardForChange(dmEmbed) : null;
	if (award?.participants.some(p => p.reassign !== undefined))
		return await chooseForEntry(interaction, dmEmbed, award, modDM);
	const xpData  = withFile ? getSceneFromAward(award) : retrieveData(dmEmbed);

	const start   = xpEmbed?.fields?.find( x => x.name === "Scene" || x.name === "Start");
	//Find the NPCs that are still pending on the exp log post, and that this person can edit
	const places  = getLogFieldPlaces(xpData);
	const isPending = (field) => field?.name.includes("(NPC)") && field.value.includes("Pending");
	const data    = xpData.filter( (x,idx) => unassignedNPC(x) && isPending(xpEmbed.fields[places[idx]]) && (modDM ||
										(x.user == interaction.user.id)))
	
	//The place of the chosen NPC in the scene's data. Two players can have an NPC with the same name, so the menu doesn't go by name
	let	 index = xpData.indexOf(data[0])
	//Early out if we have no pending NPCs this user can edit
	if (!data.length)
	{
		const embed = new EmbedBuilder().setDescription(CLICK_REPLY.SCENE_CHOICE.NONE_WAITING)
		await interaction.editReply({embeds:[embed]});
		return;
	}
	//Have them select which one to edit if they have more than one (rare, probably)
	else if (data.length > 1)
	{
		const promptEmbed = await generateXPEmbed(interaction, start, data, "", "");
		await interaction.editReply({embeds:[promptEmbed]})
		const options = data.map( x => Prompt.createSelectOption(x.char, "", String(xpData.indexOf(x))) )
		const cancel = Prompt.createSelectOption("❌ Cancel", "", "null")
		const selectId = interaction.id + interaction.customId
		const select = Prompt.createSelectRow(selectId, [...options, cancel], 1, 1, 'Select which pending NPC to Edit...');
		const prompt = await interaction.editReply({components:[select]});
		let response = await Prompt.collectAllInteractions(prompt, {}, null).catch(async error => console.error(error))
			response = (Array.isArray(response)) ? response[0] : response;
		if (!response || response == "null")
		{			
			await interaction.editReply({content: "...Cancelled Edit", embeds:[], components:[]})
			return;
		}
		index = Number(response);
	}

	//Re-process this NPC and update the xpData with the new information
	let editData = xpData[index]
	const npcName = editData.char;
	try {	editData = await processCharData(interaction, {...editData, t:true}, true, true);	}
	catch(err) { 
		if (err?.message !== COMMAND_CANCELED) throw err;
		await interaction.editReply({content: "Cancelled Edit...", embeds:[], components:[]})
		return;
	}

	let dupes = null;
	if (editData.level == NPC)	//They chose NPC again, award RPP instead of Exp
	{		
		editData = assignExperience([editData])[0];
		editData.rpp = NPC_RPP_AMOUNT * editData.xp;
		editData.rppMod = 1;
		editData.xp = 0;
	}
	else	//They chose a PC to award their RP exp to. 
	{
		//Extract all the records that this character already got exp for: their own, and NPCs given to them earlier. Not this NPC, which may
		//have the same name, nor an entry that was skipped
			dupes = Utils.findAllIndexes(xpEmbed.fields, (field) => field.name.replace(` (${editData.level})`,"") == editData.char)

		let cData = xpData.filter( (x,idx) => idx != index && x.user == editData.user &&
											 ((x.char == editData.char && x.level > 0) || dupes.includes(places[idx])) )
						  .map( x => ({...x, char:editData.char, level:editData.level}) );
			cData = JSON.stringify(cData)
		let before = JSON.parse(cData)
			before = consolidateData(before);
			before = assignExperience(before);
		//Add the new data in and consolidate it		
		let after  = JSON.parse(cData)
			after.push(editData);
			after = consolidateData(after);
			after = assignExperience(after);
		editData = after[0];
		//Only award the difference in xp
		const diff  = Utils.precise(editData.xp - (before?.[0]?.xp || 0) + 0.001, 1)
		editData.xpMod = Math.max(0, diff);
	}

	xpData[index] = {...editData, edit:npcName}

	//Re-generate the xp embed with the updated NPC data
	editData.date = interaction.message.createdTimestamp;
	const markStarted = () => status.startStatus({ awardId:logId, action:"npc", by:interaction.user.id, at:Date.now() });
	if (withFile)
	{
		const { user, char, level, xpMod, rpp } = editData;
		if (level == NPC)
			editData.isRppPaid = await payNPCRpp(dmEmbed, logId, index, rpp, markStarted);
		else
			editData.capped = await countNPCAgainstCap(dmEmbed, logId, npcName, { user, char, level, mult:xpMod }, markStarted);
		if (!editData.isRppPaid && !editData.capped)
		{
			const embed = new EmbedBuilder().setDescription(CLICK_REPLY.SCENE_CHOICE.UNDONE)
			await interaction.editReply({content:"", embeds:[embed], components:[]});
			return;
		}
		//The post says what they already got from this scene, after the cap
		editData.before = Number(xpEmbed.fields[dupes?.[0]]?.value.match(/Gain: `(\d+)`xp/)?.[1] ?? 0);
	}
	else await markStarted();
	const updateField = await generatePlayerXPField(interaction, editData, index);	
	const update = EmbedBuilder.from(xpEmbed)
							   .spliceFields(places[index],1,updateField)
	if (dupes && Array.isArray(dupes) && dupes.length > 0)
	{
		update.spliceFields(dupes[0],1,updateField)
		update.spliceFields(places[index], 1, {name:updateField.name, value:"`Merged with previous`"})
	}

	//The button stays on the post
	await interaction.message.edit({embeds:[update]});
	await status.deleteStatus(logId);

	const edit = npcName != editData.char ? `${npcName} => ${editData.char}` : editData.char
	const response = new EmbedBuilder().setTitle("Edit Complete")
								 .setDescription(`${edit} [Updated](${interaction.message.url})`)
								 .setFooter({text:`${interaction.member.displayName}`})
	
	await interaction.editReply({content:"",embeds:[response], components:[]})
}





///
/// Build the DMs' approval post: a field for each character, then where the scene is and that it is waiting
/// @interaction: The command that is closing the scene, or a message in its channel. null for only the characters' fields
/// @start: The link to the scene's first message
/// @rpData: The characters. The list is changed
/// @footer: More text for the bottom: how long closing took, and that the scene closed by itself, if it did. When it was closed comes behind
///   it, from the embed's timestamp (sendDMApprovalMessage)
/// Returns: the embeds, as an EmbedPaginator. A long scene has more than one, each with the last two fields and the footer
///
function generateDMEmbed(interaction, start, rpData, footer)
{
	rpData = consolidateData(rpData);
	rpData = assignExperience(rpData);
 	start  = `${interaction?.channel.name}\n${interaction?.channel} [Start](${start})`;

	//The last line is what the time goes behind. "Scene auto-closed" is one already
	const isAuto = footer.includes("auto-close");
	footer = `ProcTime: ${footer}${isAuto ? "" : "\nClosed"}`;
	const title = isAuto ? SCENE_EMBED_TITLE_AUTO : SCENE_EMBED_TITLE;
	
	const embed = new Embed();
	const openEmbed = (embed) => 
	{
		embed.setTitle(title);
		embed.setThumbnail(THUMB.SCENE);
		embed.setDescription(LAYOUT.SPACER);
	}

	const reservedLength =	interaction ? 
							embed.calcFieldLength("Scene",start,true) + 
						  	embed.calcFieldLength("X Approved",start,true) + footer.length
							: 0

	//With an award file, a DM can add a note later (awards/notes.js), so keep room for it: the text, and who wrote it and when
	const noteLength = config.FEATURES.AWARDS.SCENE === "on" ? TEXT_LIMIT.NOTE + 100 : 0;

	const closeEmbed = (embed) => {
		if (!interaction) return
		embed.addField("Scene",start,true);
		embed.addField("Approval","*Pending*",true)
		embed.setFooter({text:footer})
		embed.close_field();
		embed.close_footer();		
	}

	openEmbed(embed)
	rpData.forEach( (data, idx) =>
	{
		let level = data.level
		if (data.xp <= 0 || level <= SKIP) level = "Skip"
		else if (level == NPC) level = "NPC"
		data.rp.days = data.rp.days || data.daily?.length || 0;
		
		let title  = `${data.char} (${level})`
		let encode = encodeURIComponent(JSON.stringify(data));
		 	encode = ` | [Data](${JSONURL}${encode})`
		//Hack to make sure the data won't overflow the max size of the embed value
		data.daily = data.daily.slice(0,3);
		let shortEncode = encodeURIComponent(JSON.stringify(data));
			shortEncode = ` | [Data](${JSONURL}${shortEncode})`
	
		let value  = ""
		if (data.name != data.char)
		{
			data.name = data.name.split("\u200B").join("`,`")
			value += `*RP as \`${data.name}\`*\n`
		}
		if (data.rpp >= 0)
			value += `<@${data.user}>: ${config.emoji.rpp}\`${data.rpp}\` RPP\n`
		else //if (data.xp >= 0)
			value += `<@${data.user}>: \`${data.xp}x\` Cap\n`
			
			value += `**Days:** \`${data.rp.days}\` | **Posts:** \`${data.rp.posts}\` | **Length:** \`${data.rp.length}\``

		let fieldLength = (value.length + encode.length)
		if (fieldLength >= embed.MAX.FIELD)
		{
			console.log("Full encode too long. Using short encode")
			value += shortEncode
		}
		else
		{
			console.log("Full encode fits field. Using full encode")
			value += encode
		}
		
		const totalLen = embed.length() + (2 * reservedLength) + noteLength + embed.calcFieldLength(title,value)
		if (totalLen >= embed.MAX.EMBED)
		{
			closeEmbed(embed)
			if (idx < rpData.length)
				embed.close_embed();
			openEmbed(embed)
		}	
		embed.addField(title, value);
	});
	closeEmbed(embed)
	
	return embed;
}

///
/// Send a scene to the DMs for approval. A long scene takes more than one post
/// @interaction: The command that is closing the scene, or a message in its channel
/// @start: The link to the scene's first message
/// @rpData: The characters. The list is changed
/// @closing: How the scene was closed, as for createAwardIfEnabled
/// @footer: More text for the bottom
/// @isTest: True if the scene stays open (a test with approval). The post then says so
/// Returns: the sent posts. Throws if one can't be sent. None of them is left then
///
async function sendDMApprovalMessage(interaction, start, rpData, closing, footer="", isTest=false)
{	
	//Made first, because generating the embed changes the list
	const award = await createAwardIfEnabled(interaction, start, rpData, closing);
	const embed = generateDMEmbed(interaction, start, rpData, footer)
	const dmPingChan = await interaction.guild.channels.resolve(dmPingChannel);
	if (!dmPingChan) throw new Error("The DMs' channel wasn't found");
	const buttonRow = getApprovalButtonRow(interaction)

	//Handle the travel attachment	
	let travel = interaction.client.commands.get(`travel${config.DEV ? "dev" : ""}`)
		travel = await travel?.attach?.dmPing?.(interaction.channel)
		travel = travel?.components[0]
	if (travel)
		buttonRow.addComponents(travel)

	//Only the first post pings
	const pings = `${isTest ? "🧪 Test close, the scene is still open · " : ""}<@&699439189447671889><${PING_PREFIX}&${config.role.Helper}>`
	//When the scene was closed. Discord shows it behind the footer, in each reader's own time zone
	const closedAt = award?.loggedAt ?? Date.now();
	const posts = embed.embeds().map((page, i) => ({ ...(i === 0 ? { content:pings } : {}), embeds:[page.setTimestamp(closedAt)], components:[buttonRow] }));
	return await sendSceneApprovalPosts(dmPingChan, posts, award, { client:interaction.client, channel:interaction.channel.id });
}

///
/// Send approval posts in order. If one can't be sent, the others are deleted again, so that the scene can be closed again without
/// anything being awarded twice. The error is passed on
/// @posts: What to send, one for each embed
/// @award: The award for the whole scene, or null to send the posts without a file
/// @client, @channel: The Discord client, and the id of the scene's channel, for reports
/// Returns: the sent posts
///
async function sendSceneApprovalPosts(dmChan, posts, award, { client, channel })
{
	//Loaded here for the same reason as in runShadowIfEnabled
	const withFiles = award ? require(`../utilities/awards/types/scene/award.js`).attachAwardFiles(posts, award) : [];
	const sent = [];
	try
	{
		for (const [i, post] of posts.entries())
			sent.push(await sendSceneApprovalPost(dmChan, post, withFiles[i], { client, channel }));
	}
	catch (error)
	{
		await deleteSceneApprovalPosts(client, sent);
		throw error;
	}
	return sent;
}

///
/// Send one approval post. If its file is what stops it, that is reported, and the post goes out without
/// @post: The post without a file. It has the Data links instead
/// @withFile: Optionally, { post, award }: the same post with its file, and the award in it (attachAwardFiles in awards/types/scene/award.js)
///
async function sendSceneApprovalPost(dmChan, post, withFile, { client, channel })
{
	if (withFile)
	{
		try { return await dmChan.send(withFile.post); }
		catch (error)
		{
			//For example, the bot isn't allowed to attach files in that channel
			await reportFault(error, { client, type:"scene", channel, step:"send", award:withFile.award });
		}
	}
	return await dmChan.send(post);
}

/// Delete a scene's approval posts, because it stays open. One that can't be deleted is reported, so that a DM can do it by hand
async function deleteSceneApprovalPosts(client, posts)
{
	for (const post of posts)
	{
		await post.delete().catch(error =>
			reportFault(error, { client, type:"scene", channel:post.channelId, post:post.url, step:"delete" }));
	}
}

function getApprovalButtonRow(interaction)
{
	const row = Prompt.createButtonRow([
		{style:ButtonStyle.Success, emoji:"✅", label:"Approve", custom_id:"scene.approve"},
		{style:ButtonStyle.Danger, emoji:"❌", label:"Reject", custom_id:"scene.decline"},	
		{style:ButtonStyle.Secondary, emoji:"✏️", label:"Edit", custom_id:"scene.edit"}
	])
	return row;
}



function generatePlayerConfirmEmbed(expData)
{
	let embed = new Embed();
	embed.setTitle(SCENE_EMBED_TITLE);
	embed.setDescription(SCENE_EMBED_DESC);
	embed.setFooter({text:SCENE_EMBED_FOOTER});

	const data = expData.filter(x=>(x.level > 0 && x.xp > 0));
	const npcs = expData.filter(x=>(x.level == NPC && x.xp > 0)).map(x=>`${x.char} (<@${x.user}>)`).join('\n').trim();
	const skip = expData.filter(x=>(x.level <= SKIP && x.xp > 0)).map(x=>`${x.char} (<@${x.user}>)`).join('\n').trim();
	const norp = expData.filter(x=>(x.xp <= 0)).map(x=>`${x.char} (<@${x.user}>)`).join('\n').trim();

	const inline = data.length > 5;
	data.forEach( char => 
	{
		embed.addField(`${char.char} (${char.level})`, `<@${char.user}>`, inline)
	});	
	if (npcs) embed.addField(`NPCs`, npcs)
	if (skip) embed.addField(`Skipped`, skip)	
	if (norp) embed.addField(`Insufficient RP`, norp);
		
	let embeds = embed.embeds();
	return embeds
}



///
/// Ask the players whether everything is right before continuing. The first answer counts, from any of them, from whoever ran the command, or
/// from Staff and Moderators. Without an answer in 30 seconds, it goes on
/// @interaction: The command. If its reply is private, nobody is asked
/// @expData: The characters, with their exp worked out
/// Returns: true to go on, false if someone cancelled
///
async function awaitConfirmation(interaction, expData)
{	
	const players = [];
	expData.map(x => { if (!players.includes(x.user)) players.push(x.user); })
	const pings = `<${PING_PREFIX}${players.join("> <"+PING_PREFIX)}>`;

	const embeds = generatePlayerConfirmEmbed(expData)
	let   embed  = embeds.shift();
	
	await interaction.editReply({content:pings, embeds:[embed], components:[]})
	Utils.asyncArrayForEach(embeds, async embed => {
		await interaction.followUp({embeds:[embed], ...(interaction.ephemeral && {flags:MessageFlags.Ephemeral})})
	})

	//Only whoever ran the command can see a private reply, so there is nobody to confirm it
	if (interaction.isContextMenuCommand() || interaction.ephemeral)
		return true;

	const inst = REFRESH_INSTRUCTIONS;
	const desc = [CONFIRM_INSTRUCTIONS, REFRESH_INSTRUCTIONS, LAYOUT.SPACER].join('\n');
	const footer = CONFIRM_FOOTER;
	embed = new EmbedBuilder();
	embed.setDescription(desc);
	embed.setFooter({text:footer});	
	embed = await interaction.followUp({content:pings, embeds:[embed]});
	//Whoever ran the command isn't pinged, because they are looking at it
	const confirm = await Prompt.confirmDialog(embed, [...new Set([...players, interaction.user.id])], true);
	embed.delete();

	
	if (!confirm)
	{
		embed = new EmbedBuilder();
		embed.setDescription(`If your level was incorrect:\n${inst}\nIf you need help, please ask a <@&${config.role.Helper}>`);
		interaction.editReply({embeds:[embed],components:[]})
	}
	
	return confirm;
}

///
/// Check the channel to see if it's a valid channel to process exp scenes.
/// @channel: The channel in which the command was executed.
///
async function CheckValidChannel(channel)
{
	//Check to make sure the channel is one that will award scene exp
	if (ChanUtils.isDuelRPChannel(channel))
		throw new Error(ERROR_DUEL_CHANNEL)
	if (!ChanUtils.isRoleplayChannel(channel) && 
		!ChanUtils.isRoleplayThread(channel))
		throw new Error(ERROR_NORP_CHANNEL)
	const expScene = await ChanUtils.isRPExpEligible(channel);	
	return expScene;
}

///
///
///
async function LogDebugResult(message, data, url = null, channel = null, footer = null)
{
	let embed = new Embed();
		embed.setTitle("Scene Data")

	let desc = ''
	if (message.user) desc += `${message.user}\n\n`
	if (url) desc += `[Scene](${url})\n`
	if (channel) desc += `${channel}\n`

	if (desc)
		embed.setDescription(desc)
	if (footer)
		embed.setFooter({text:footer})

	if (data)
	{		
		data?.forEach((charData, idx) =>
		{
			delete charData.t;
			let name = charData.name || charData.char;
			let value = `<@${charData.user}>`+"```json\n" + JSON.stringify(charData, null, 2) + "\n```";
			if (value.length < embed.MAX.FIELD)
			{
				try{	embed.addField(name, value);	}
				catch(error){ console.error(name, value); throw(error) }				
			}
			else
			{
				console.error(value.length + "\n" + value + "\n\n")
				return
			}
		});
	}
	const guild = message.guild;
	const debugChanId = config.debug.scene
	const debugChan = await guild?.channels?.fetch(debugChanId);
	if (debugChan) await embed.send(debugChan, `<@${config.OWNERID}>`);
}
