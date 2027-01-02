const { EmbedBuilder, ButtonStyle, MessageFlags, RESTJSONErrorCodes } = require('discord.js')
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
const { COMMAND_CANCELED, LAYOUT, LEVEL, STATUS, TEXT_LIMIT, THUMB } = require(`../utilities/awards/constants.js`)
const { processData, consolidateData, assignExperience } = require(`../utilities/awards/participants/roleplay.js`)
//Called through the file, so that tests can answer the question
const Questions = require(`../utilities/awards/closingPrompts.js`)
const { buildLogRewardsField } = require(`../utilities/awards/posts.js`)
const { reportFault } = require(`../utilities/awards/report.js`)
const { hasAwardFile, readAwardForChange } = require(`../utilities/awards/awardFile.js`)
const { CLICK_REPLY } = require(`../utilities/awards/replies.js`)
const { createSceneAward, attachAwardFiles } = require(`../utilities/awards/types/scene/award.js`)
const { chooseForEntry } = require(`../utilities/awards/types/scene/assignExp.js`)
const { promisesRpp } = require(`../utilities/awards/types/scene/logPost.js`)

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);

const ERROR_NORP_CHANNEL = "Cannot process scenes in this channel. (Not an RP channel)"
const ERROR_DUEL_CHANNEL = "Cannot process scenes in this channel.\nRun `/duel` in the mechanics thread."
const ERROR_SCENE_LOCKED = "Already processing this scene. Please be patient."
const ERROR_CMD_CANCELED = COMMAND_CANCELED
const ERROR_NO_ROLEPLAY = "No roleplay to award. Either no post in this scene is long enough, or this isn't an RP channel."
//Its reason is in the debug channel already, so it isn't reported again (reportCloseFault)
const ERROR_NO_AWARD = "The scene's award couldn't be made, so the scene stays open."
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

const SCENEURL = "https://discord.com/channels/";

const Debug = config.DEV;

const PING_PREFIX = Debug ? '~' : '@'
const dmPingChannel = Debug ? config.debug.dmPing : config.chan.dmPing;
const xpLogChannel  = Debug ? config.debug.xpLog : config.chan.xpLog;

const { NPC, SKIP } = LEVEL;

const dmRoles = [ config.role.Staff, config.role.Moderator ];

///
/// How much goes on one of the DMs' approval posts. A longer scene gets another post
///   CHARACTERS   the most characters. Discord allows 25 fields, and Edit can add some later, by splitting a character
///   NOTE_ROOM    letters to keep free for a DM's note (awards/notes.js): the text, and who wrote it and when
///   ISSUE_ROOM   letters to keep free for the warnings and notes about the scene (awards/issues.js)
///
const APPROVAL_POST = { CHARACTERS: 12, NOTE_ROOM: TEXT_LIMIT.NOTE + 100, ISSUE_ROOM: 1000 };

///
/// Close a scene without asking anyone, once its thread is archived. The DMs get it to approve, and the thread gets a summary and
/// a scene break. Channels that belong to a player are skipped, unless it is forced. If the scene's award can't be made or the DMs' post can't be
/// sent, the scene stays open.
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
		await reportCloseFault(error, { client:message.client, channel:channel.id, post:message.url, step:"auto-close" });
		throw error;
	}
	finally
	{
		//Also if it failed, because something may have been posted by then
		if (wasArchived) await archiveAgain(message);
		Mutex.unlock(channel);
	}
}

/// Report why a scene couldn't be closed, unless the debug channel has the reason already: createSceneAward in awards/types/scene/award.js reports
/// its own. @details: As for reportFault, without the type
async function reportCloseFault(error, details)
{
	if (error?.message === ERROR_NO_AWARD) return;
	await reportFault(error, { ...details, type:"scene" });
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
	//Only threads are archived, and they are never paired
	const sources = [{ channel, start:data.start }];
	const closing = { mode:"archive", by:null, isTruncated:data.truncated };
	data = await processData(null, data)
	//Everyone wrote too little to be counted, so the DMs would get a post without any characters
	if (!data.length) throw new Error(ERROR_NO_ROLEPLAY);

	//The players' summary gets its own copy, with each character's names merged. It is made before the DMs' post, because making
	//that post changes the list it is given: merging names leaves gaps in it
	let pcData = JSON.parse(JSON.stringify(data));
	pcData = assignExperience(consolidateData(pcData));

	//Sort the DM's data
	keys = { "user":SortOrder.ASC, "char":SortOrder.ASC, "level":SortOrder.DESC };
	data.sort((a,b)=>{ return Utils.priorityCompare(a, b, keys) })
	// console.log(util.inspect(rpData, false, null, true /* enable colors */))

	let endTime = performance.now()
	//If this fails, nothing is posted in the thread, so the scene stays open
	const posts = await sendDMApprovalMessage(message, sources, data, closing, SCENE_COMMAND_TIME(startTime, endTime) + "\nScene auto-closed");

	try
	{
		//Tell the players, one post at a time, so that the scene break comes last
		await Utils.asyncArrayForEach(generateAutoCloseEmbed(pcData), async embed => { await channel.send({embeds:[embed]}) })
	}
	finally
	{
		//Even if the summary fails, the scene gets its break. Without one, the same RP could be awarded again
		await sendSceneBreaks(message.client, [channel], posts)
	}
}

///
/// Make the award for a scene that is being closed (awards/types/scene/award.js). The buttons on the approval post work from it, so without one the
/// scene isn't closed. Throws if it can't be made
/// @interaction: The command that is closing the scene, or a message in its channel
/// @sources: The channels the scene was in, and the links to its first message in each: [{ channel, start }]. More than one if they are paired
/// @rpData: The characters, not merged yet. Only copies of it are used, so it stays as it is
/// @closing: How the scene was closed, as for findSceneIssues in types/scene/award.js: { mode, by, isTruncated, isPairMissing }
/// Returns: the award
///
async function makeSceneAward(interaction, sources, rpData, closing)
{
	const copy = () => JSON.parse(JSON.stringify(rpData));
	//What the approval post will say, which the award must agree with
	const shown = assignExperience(consolidateData(copy()));
	const ids = sources.map(({ channel, start }) => ({ channel: channel.id, start }));
	const award = await createSceneAward(interaction.client, interaction.guild, { sources: ids, live: shown, characters: copy() }, closing);
	if (!award) throw new Error(ERROR_NO_AWARD);
	return award;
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
		await reportCloseFault(error, { client:interaction.client, channel:interaction.channel.id, post:known.end, step:"close" });
		return buildSceneReply("Scene Not Closed", "Something went wrong.\n\nPlease tell a DM on Duty. The bot's debug channel has the details.",
						 "No exp was awarded, and the scene is still open. Once this is fixed, run the command again.");
	}
}

/// Checks the channel, and keeps it locked while the scene is closed, with the channel it is paired with. For the rest, see processScene
async function lockAndProcessScene(interaction, message, known)
{
	//Check to make sure it's an Exp eligible scene or early out.
	const channel = interaction.channel
	const validChannel = await CheckValidChannel(channel);
	if (!validChannel && !Debug) return SCENE_BREAK_CLOSER;

	const pair = await findPartner(interaction.client, channel);

	//Lock the channels so additional attempts to end this scene will fail, in either one. Both are checked before either is locked, and outside the try:
	//another command's lock isn't ours to release
	const channels = [channel, pair.partner].filter(Boolean);
	if (channels.some(one => Mutex.test(one))) throw new Error(ERROR_SCENE_LOCKED);
	channels.forEach(one => Mutex.lock(one));
	try { return await processLockedScene(interaction, message, known, pair); }
	finally { channels.forEach(one => Mutex.unlock(one)); }
}

///
/// Find the channel that shares its scenes with a channel (pairChannels in the config). If there is one but it can't be used, the scene is closed
/// without it: the DMs get a warning, and the debug channel the reason
/// Returns: { partner, isMissing }: that channel or null, and whether there is one that can't be used
///
async function findPartner(client, channel)
{
	try
	{
		const [partner = null] = await ChanUtils.getPairedRPChannel(channel);
		if (partner)
		{
			if (!await CheckValidChannel(partner) && !Debug) throw new Error(`Scenes in the paired channel ${partner} don't award exp`);
			//Only to see whether its messages can be read
			await partner.messages.fetch({limit:1});
		}
		return { partner, isMissing:false };
	}
	catch (error)
	{
		await reportCloseFault(error, { client, channel:channel.id, step:"paired channel" });
		return { partner:null, isMissing:true };
	}
}

///
/// The rest of processScene, once the channel is locked
/// @known: Gets the link to the scene's last message, as end
/// @pair: From findPartner. Whoever closes the scene may not know what went on in the partner, so that one is closed like an archived thread: nobody is
///   asked or told about it here, and it gets its own summary and scene break. Only the DMs see both, as one scene. A partner without any roleplay is
///   left alone
/// Returns: what processScene gives back
///
async function processLockedScene(interaction, message, known, { partner, isMissing })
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
	let rpData = partner ? await MsgUtils.getPairedRoleplayData(channel, partner, message)
						 : await MsgUtils.getRoleplayData(channel, message);
	if (!rpData?.start) return buildNoRoleplayReply();
	const sources = rpData.sources ?? [{ channel, start:rpData.start }];
	//Everywhere the scene is closed. The command's own channel comes first
	const channels = sources.map(source => source.channel);
	known.end = rpData.end ?? known.end;
	//For the warnings on the DMs' post. Noted here, because reading the characters uses up the roleplay
	const closing = { mode:message ? "menu" : "command", by:interaction.user.id, isTruncated:rpData.truncated, isPairMissing:isMissing };

	//Take gathered stats & put them into a list of individual characters
	await updateStatus(interaction, STEP_COLLECT_DATA)
	rpData = await processData(interaction, rpData, partner && channel.id);
	if (null == rpData) throw new Error(ERROR_CMD_CANCELED);
	//Nobody wrote enough in this channel to be counted. Then the partner isn't closed either, because nobody here would know that it was
	const ownData = partner ? findCharactersIn(channel, rpData) : rpData;
	if (!ownData.length) return buildNoRoleplayReply();

	// Consolidate the data & combine into a single record
	// Assign experience - This will just be a multiplier based on the RP associated with each character
	// so we can identify those who didn't RP enough to earn any
	await updateStatus(interaction, STEP_PROCESS_DATA)
	const pcData = assignExperience(consolidateData(JSON.parse(JSON.stringify(rpData))));

	//All processing is complete. Now we need to wait for the players to confirm their levels
	const endTime = performance.now()
	await updateStatus(interaction, STEP_CONFIRM_DATA)
	const confirm = await awaitConfirmation(interaction, pcData, channels);
	if (confirm !== true) throw new Error(ERROR_CMD_CANCELED);

	//From the message menu, the staff member decides last whether this is for real. Nothing has been posted yet
	if (message)
	{
		const choice = await Questions.askCloseType(interaction, "scene");
		if (!choice)
			return buildSceneReply("Scene Canceled", "Nobody chose whether to close it for real.", "Nothing was posted. Run the command again to close this scene.");
		isTest = choice != "official";
		withApproval = choice == "approval";
	}
	if (isTest && !withApproval) return showSceneTestResult(pcData, channels);

	//Once confirmed, send this to the DM ping channel
	const keys = { "user":SortOrder.ASC, "char":SortOrder.ASC, "level":SortOrder.DESC };
	rpData.sort((a,b)=>{ return Utils.priorityCompare(a, b, keys) })
	const posts = await sendDMApprovalMessage(interaction, sources, rpData, closing, SCENE_COMMAND_TIME(startTime, endTime), isTest);
	if (isTest)
		return buildSceneReply("Scene Test", `The DMs got the approval post: ${buildApprovalPostLinks(posts)}`, "Nothing was posted in the channel. The scene can still be closed officially.");

	//From the message menu, only the staff member sees the break. They may be closing an earlier scene while another one is going on
	if (message)
		await interaction.followUp({content:SCENE_BREAK_CLOSER, flags:MessageFlags.Ephemeral}).catch(console.error);
	else
		await sendSceneBreaks(interaction.client, channels, posts, (one) => generateAutoCloseEmbed(findCharactersIn(one, pcData)));

	return true;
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
/// @channels: The scene's channels. They are only named if there are several
/// Returns: the command's reply
///
function showSceneTestResult(characters, channels)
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
	const from = channels.length > 1 ? `\nFrom ${channels.join(" and ")}.` : "";
	const text = `This is what the scene would earn, before the daily cap.${from}\n\n${lines.join("\n")}`.slice(0, 4000);
	return buildSceneReply("Scene Test", text, "Nothing was posted or logged. The scene can still be closed officially.");
}

///
/// Send the scene break that marks a scene as closed, in each of its channels. If one fails, the scene is still open, so everything that was sent for it is
/// deleted again, with its approval posts. Otherwise it could be closed a second time and awarded twice. The error is passed on
/// @client: The Discord client, for a report
/// @channels: The scene's channels, first the one where it is being closed
/// @posts: The scene's approval posts
/// @makeSummary: Gives the embeds for the players in one of the other channels. The first channel has its own already
///
async function sendSceneBreaks(client, channels, posts, makeSummary = () => [])
{
	const sent = [];
	try
	{
		for (const partner of channels.slice(1))
		{
			for (const embed of makeSummary(partner))
				sent.push(await partner.send({embeds:[embed]}));
		}
		for (const channel of channels)
			sent.push(await channel.send(SCENE_BREAK_CLOSER));
	}
	catch (error)
	{
		await deleteScenePosts(client, [...sent, ...posts]);
		throw error;
	}
}


async function updateStatus(interaction, content)
{
	await interaction.editReply({content:content, components:[]});
}

module.exports = {
	processScene,
	autoCloseScene,
	handleNPC,
	sendPlayerAwardLog,			//For utilities/awards/types/scene/approval.js
	buildSceneCharacterFields	//For utilities/awards/types/scene/edit.js
}


///
/// Send a decided scene's exp log post, for a rejection too, which awards nothing. It gives nothing itself: that is done by then
/// (awards/types/scene/approval.js). It says approved or rejected by which button was clicked
/// @interaction: The click on Approve or Reject, already answered
/// @users: The players in the scene. An approval pings them
/// @fields: Optionally, the characters. For an approval, finishLogEmbed adds them
/// @hasChoice: Whether anyone's player can choose who gets the exp. The post then has the Assign XP button
/// @footer: The text at the bottom, or null. Assign XP needs the approval post's id there
/// @finishLogEmbed: Makes the last changes to the embed and returns it, such as adding the award's note
/// Returns: the sent message
///
async function sendPlayerAwardLog(interaction, { users, fields = [], hasChoice = false, footer = null }, finishLogEmbed)
{
	const reject = "scene.decline" == interaction.customId;
	const xpChan = await interaction.guild.channels.resolve(xpLogChannel);
	if (!xpChan) throw new Error("The exp log channel wasn't found");

	const npcButtonRow = [];
	if (hasChoice)
		npcButtonRow.push( Prompt.createButtonRow([{style:ButtonStyle.Secondary, emoji:"👥", label:"Assign XP", custom_id:"scene.npc"}]) )
	const pings = reject ? "" : `<${PING_PREFIX}${[...new Set(users)].join("> <"+PING_PREFIX)}>`;

	const start = interaction.message.embeds[0].fields.find( x => x.name === "Scene" || x.name === "Start");
	const embed = new EmbedBuilder().setTitle(SCENE_EMBED_TITLE)
									.setDescription(`${reject ? "❌ Scene Rejected" : "✅ Scene Approved"}\n${LAYOUT.SPACER}`)
									.setThumbnail(THUMB.SCENE)
									.addFields([...fields, start]);
	if (footer)
		embed.setFooter({text:footer});
	//Where and how to log the exp, as on a duel. A rejected scene has none to log. finishLogEmbed adds when the cap resets
	if (!reject)
		embed.addFields([buildLogRewardsField()]);
	return await xpChan.send({content:pings, embeds:[finishLogEmbed(embed)], components:npcButtonRow});
}

///
/// Let a player choose what happens to the exp of their NPC or Level 20. Staff and Moderators can do it for anyone.
/// A fault is reported in the debug channel, and the post is always unlocked again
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
/// Does the work of handleNPC: find the scene's approval post, whose award file has who can choose, and let chooseForEntry do the rest
/// (awards/types/scene/assignExp.js). For a scene from before choices were saved in the file, the button has expired, and nothing is given
///
async function assignNPC(interaction)
{
	const reply = async (text) => { await interaction.editReply({embeds:[new EmbedBuilder().setDescription(text)]}); };
	const { POST_DELETED, POST_DELETED_RPP_LATER, UNDONE } = CLICK_REPLY.SCENE_CHOICE, { BUTTONS_EXPIRED } = CLICK_REPLY.COMMON;

	//The exp log post has the approval post's id in its footer
	const xpEmbed = interaction.message.embeds[0];
	const dmMsgId = xpEmbed.footer?.text.split('|')[0];
	if (!dmMsgId) return await reply(BUTTONS_EXPIRED);
	const dmChan = await interaction.guild.channels.resolve(dmPingChannel);
	const dmPost = await dmChan?.messages?.fetch(dmMsgId).catch(error =>
	{
		if (error?.code === RESTJSONErrorCodes.UnknownMessage) return null;
		throw error;
	});
	//The bot still pays the RPP if the exp log post says so. Then nobody should give it by hand
	if (!dmPost) return await reply(promisesRpp(xpEmbed) ? POST_DELETED_RPP_LATER : POST_DELETED);

	//Approving marks everyone who has a choice (reassign), but only saves that after this exp log post is sent. So while the file still says that the
	//scene is waiting, the approval isn't finished, and the player can try again later
	const award = hasAwardFile(dmPost) ? await readAwardForChange(dmPost) : null;
	if (!award?.participants.some(p => p.reassign !== undefined)) return await reply(award?.status === STATUS.PENDING ? UNDONE : BUTTONS_EXPIRED);
	await chooseForEntry(interaction, dmPost, award, Utils.hasAnyRole(interaction.member, dmRoles));
}

///
/// The fields that show the characters on an approval post: who played whom, what they earn, and how much they wrote. Also used by Edit
/// @rpData: The characters, as processData gives them, or getSceneFromAward in awards/types/scene/award.js. The list is changed
/// Returns: a list of { name, value }, one for each character
///
function buildSceneCharacterFields(rpData)
{
	return assignExperience(consolidateData(rpData)).map(({ name, char, user, level, rp, xp, rpp }) =>
	{
		if (xp <= 0 || level <= SKIP) level = "Skip"
		else if (level == NPC) level = "NPC"

		const playedAs = name != char ? `*RP as \`${name.split("\u200B").join("`,`")}\`*\n` : "";
		const earns = rpp >= 0 ? `${config.emoji.rpp}\`${rpp}\` RPP` : `\`${xp}x\` Cap`;
		return { name:`${char} (${level})`, value:`${playedAs}<@${user}>: ${earns}\n**Days:** \`${rp.days}\` | **Posts:** \`${rp.posts}\` | **Length:** \`${rp.length}\`` };
	});
}

///
/// Build the DMs' approval post: a field for each character, then where the scene is and that it is waiting
/// @sources: As for makeSceneAward. The post links to each
/// @rpData: The characters. The list is changed
/// @footer: More text for the bottom: how long closing took, and that the scene closed by itself, if it did. When it was closed comes behind
///   it, from the embed's timestamp (sendDMApprovalMessage)
/// Returns: the embeds, as an EmbedPaginator. A long scene has more than one, each with the last two fields and the footer
///
function generateDMEmbed(sources, rpData, footer)
{
	const start = [sources[0].channel.name, ...sources.map(({ channel, start }) => `${channel} [Start](${start})`)].join("\n");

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

	//Kept free for what closeEmbed adds, for a DM's note, and for the warnings
	const reservedLength = 2 * (embed.calcFieldLength("Scene",start,true) + embed.calcFieldLength("X Approved",start,true) + footer.length)
						 + APPROVAL_POST.NOTE_ROOM + APPROVAL_POST.ISSUE_ROOM;

	const closeEmbed = (embed) => {
		embed.addField("Scene",start,true);
		embed.addField("Approval","*Pending*",true)
		embed.setFooter({text:footer})
		embed.close_field();
		embed.close_footer();		
	}

	openEmbed(embed)
	let numOnPost = 0;
	for (const { name, value } of buildSceneCharacterFields(rpData))
	{
		//Start another post if this one is full
		const length = embed.length() + reservedLength + embed.calcFieldLength(name,value);
		if (numOnPost >= APPROVAL_POST.CHARACTERS || (numOnPost > 0 && length >= embed.MAX.EMBED))
		{
			closeEmbed(embed)
			embed.close_embed();
			openEmbed(embed)
			numOnPost = 0;
		}
		embed.addField(name, value);
		++numOnPost;
	}
	closeEmbed(embed)
	
	return embed;
}

///
/// Send a scene to the DMs for approval. A long scene takes more than one post
/// @interaction: The command that is closing the scene, or a message in its channel
/// @sources: As for makeSceneAward. The Travel button leads to the first
/// @rpData: The characters. The list is changed
/// @closing: How the scene was closed, as for makeSceneAward
/// @footer: More text for the bottom
/// @isTest: True if the scene stays open (a test with approval). The post then says so
/// Returns: the sent posts. Throws if the award can't be made or a post can't be sent. None of them is left then
///
async function sendDMApprovalMessage(interaction, sources, rpData, closing, footer="", isTest=false)
{	
	//Made first, because generating the embed changes the list
	const award = await makeSceneAward(interaction, sources, rpData, closing);
	const embed = generateDMEmbed(sources, rpData, footer)
	const dmPingChan = await interaction.guild.channels.resolve(dmPingChannel);
	if (!dmPingChan) throw new Error("The DMs' channel wasn't found");
	const buttonRow = getApprovalButtonRow(interaction)

	//Handle the travel attachment	
	let travel = interaction.client.commands.get(`travel${config.DEV ? "dev" : ""}`)
		travel = await travel?.attach?.dmPing?.(sources[0].channel)
		travel = travel?.components[0]
	if (travel)
		buttonRow.addComponents(travel)

	//Only the first post pings
	const pings = `${isTest ? "🧪 Test close, the scene is still open · " : ""}<@&699439189447671889><${PING_PREFIX}&${config.role.Helper}>`
	//When the scene was closed. Discord shows it behind the footer, in each reader's own time zone
	const posts = embed.embeds().map((page, i) => ({ ...(i === 0 ? { content:pings } : {}), embeds:[page.setTimestamp(award.loggedAt)], components:[buttonRow] }));
	return await sendSceneApprovalPosts(interaction.client, dmPingChan, attachAwardFiles(posts, award).map(({ post }) => post));
}

///
/// Send approval posts in order. If one can't be sent, the others are deleted again, so that the scene can be closed again without
/// anything being awarded twice. The error is passed on
/// @posts: What to send, each with its award file (attachAwardFiles in awards/types/scene/award.js)
/// Returns: the sent posts
///
async function sendSceneApprovalPosts(client, dmChan, posts)
{
	const sent = [];
	try
	{
		for (const post of posts)
			sent.push(await dmChan.send(post));
	}
	catch (error)
	{
		await deleteScenePosts(client, sent);
		throw error;
	}
	return sent;
}

/// Delete what was sent for a scene, because it stays open. A post that can't be deleted is reported, so that a DM can do it by hand
async function deleteScenePosts(client, posts)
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



/// The characters who wrote in a channel. In paired channels, the players only see who was in their own, and nothing about the other channel
function findCharactersIn(channel, characters)
{
	return characters.filter(({ chan }) => chan?.includes(channel.id));
}

/// The players' summary of a scene that closed without asking them, such as an archived thread. @expData: As for generatePlayerConfirmEmbed
/// Returns: a list of embeds. Empty if there is nobody to show
function generateAutoCloseEmbed(expData)
{
	if (!expData.length) return [];
	const footer = "This scene has been automatically closed\n" + SCENE_EMBED_FOOTER;
	return generatePlayerConfirmEmbed(expData).map(embed => embed.setTitle(SCENE_EMBED_TITLE_AUTO).setFooter({text:footer}));
}

/// The players' summary: who took part, without what they earn. @channels: The scene's channels. They are only named if there are several
/// Returns: a list of embeds
function generatePlayerConfirmEmbed(expData, channels = [])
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
	if (channels.length > 1) embed.addField(`Channels`, channels.join('\n'));
		
	let embeds = embed.embeds();
	return embeds
}



///
/// Ask the players whether everything is right before continuing. The first answer counts, from any of them, from whoever ran the command, or
/// from Staff and Moderators. Without an answer in 30 seconds, it goes on. In paired channels, only the players in the command's own channel are shown and
/// asked, and the other one isn't mentioned
/// @interaction: The command. If its reply is private, nobody is asked, and it shows everyone and both channels
/// @expData: The characters, with their exp worked out
/// @channels: The scene's channels, as for generatePlayerConfirmEmbed
/// Returns: true to go on, false if someone cancelled
///
async function awaitConfirmation(interaction, expData, channels)
{	
	//Only whoever ran the command can see a private reply, so there is nobody to confirm it
	const isPrivate = interaction.isContextMenuCommand() || interaction.ephemeral;
	if (channels.length > 1 && !isPrivate)
	{
		expData = findCharactersIn(interaction.channel, expData);
		channels = [];
	}

	const players = [...new Set(expData.map(x => x.user))];
	const pings = players.map(user => `<${PING_PREFIX}${user}>`).join(" ");

	const embeds = generatePlayerConfirmEmbed(expData, channels)
	let   embed  = embeds.shift();
	
	await interaction.editReply({content:pings, embeds:[embed], components:[]})
	Utils.asyncArrayForEach(embeds, async embed => {
		await interaction.followUp({embeds:[embed], ...(interaction.ephemeral && {flags:MessageFlags.Ephemeral})})
	})

	if (isPrivate)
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
