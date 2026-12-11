const { EmbedBuilder, ButtonStyle, MessageMentions, TextInputStyle } = require('discord.js')
const { SortOrder } = require(`../utilities/enums.js`)
const ChannelMeta = require(`../database/chanMetaSchema.js`)
const ChanUtils = require(`../utilities/channelUtils.js`)
const CharUtils = require(`../utilities/charUtils.js`)
const MsgUtils = require(`../utilities/messageUtils.js`)
const Prompt = require(`../utilities/promptUtils.js`)
const Embed = require(`../utilities/EmbedPaginator.js`)
const Mutex = require(`../utilities/mutexUtils.js`)
const Utils = require(`../utilities/utilFuncs.js`)

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);

const Debug = config.DEV;

// Same values as funcsScene.js / funcsTable.js
const NPC = 0;
const SKIP = -1;
const MATCH_THRESHOLD = 0.9
const MIN_RP_THRESHOLD = 100
const ERROR_CMD_CANCELED = "Command cancelled."



///
/// Take the gathered stats and put them all into a list of individual characters
/// @rpData: The raw stats gathered from parsing the scene
/// @interaction: May be null? TBD
/// @thread: The channel of the table RP to process
/// Returns: array of character objects containing: char, user, level, & earned exp
///
async function processRoleplayData(rpData, interaction = null, thread = null) {
	console.log("\nPre-processed RP data:\n", rpData)

	const  allData = rpData[0].char;
	delete rpData[0]
	delete rpData.tupperMap
	// Loop through all the data
	//  - those with user IDs (users & identified Tuppers)
	//  - those without uIds (unidentified tupper proxies)
	// End Goal: identify USER, CHAR, & LEVEL of every scene participant
	let expData = [];
	for (const char in allData)
	{
		let user = allData[char].uId ?? null;
		let tup  = allData[char].t || false

		//If we have a uId associated with it, clean up some extraneous data
		let charRPData = user ? rpData[user].char[char] : allData[char]
			charRPData = {
				name:char,
				char:null,
				user:user,
				level:SKIP,
				t:tup,
				rp:{ length: charRPData.length, posts: charRPData.posts },
				daily:Object.keys(charRPData.dates),
				...charRPData		
			}

		if (user) 
		{
			delete rpData[user].char[char];
			if (0 == Object.keys(rpData[user].char).length)
				delete rpData[user]
		}
		if (charRPData.length < MIN_RP_THRESHOLD) continue;
		charRPData = await processCharData(charRPData, interaction, thread);
		expData.push(charRPData)
	}

	console.log("\nPost-process Data:\n",expData)

	return expData
}

async function processCharData(charRPData, interaction = null, thread = null, forcePrompt = false, npcAssign = false) {
	//If necessary, prompt the players to identify the user who played an unknown character
	if (interaction && !charRPData.user)
		charRPData.user = await assignUnknownUser(interaction, charRPData.name)	

	//Find a match for this character based on the user
	if (charRPData.user)
	{
		const charDBData = await CharUtils.findClosestMatch(charRPData.name, charRPData.user, forcePrompt);
		charRPData.match =  charDBData?.match;
		charRPData.matches = charDBData?.matches;

		if (charRPData.sameUser)
		{
console.log(`\n\n\nI DON'T REMEMBER WHAT .sameUser IS FOR: ${charRPData.sameUser}\n\n\n`)
			charRPData.matches = charRPData.matches ?? [];
			charRPData.sameUser.forEach(x => 
			{
				if (!charRPData?.matches?.find(y => y.name == x.name))
					charRPData.matches.push({...x, rating:0})
			})
			delete charRPData.sameUser;
		}

console.log(`\nChar RP Data: ${charRPData.name}\n`, charRPData)

		const matchRating = charRPData.match?.rating || 0;
		if (matchRating < MATCH_THRESHOLD || forcePrompt)
		{
			const numChars = charRPData.matches?.length || 0;
			if (numChars > 0)
			{
				try {
					console.log(`\n\n\nASSIGN UNKNOWN PC: ${charRPData.name}\n\n\n`)
					charRPData.match = await assignUnknownCharacter(charRPData, interaction, npcAssign) 	
				}
				catch (err) { throw err; }
			}
			else
			{
				charRPData.match = "npc"
				charRPData.rpp = 1
			}

			if (charRPData.match == "npc")
				charRPData.match = { name:charRPData.name, level:NPC }
			else if (!charRPData.match)
				charRPData.match = { name:charRPData.name, level:SKIP }
		}

		//Apply the matched character to the data
		if (charRPData.match)
		{
			charRPData.char  = charRPData.match.name
			charRPData.level = charRPData.match.level
		}
	}
	else
	{
		charRPData.user = "Unknown";
	}	

	if (!charRPData.char) charRPData = { char:charRPData.name,level:SKIP,...charRPData }
	// {
	// 	charRPData.char = charRPData.name;
	// 	charRPData.level = SKIP;
	// }

	//Cleanup
	['chan','dates','posts','length','match','matches','t'].forEach( k => delete charRPData[k] );

	return charRPData
}



///
/// Collect user IDs for unknown tupper messages - SHOULD be unnecessary in most cases
/// (Copied from funcsScene.js; the copies are merged during the approval pipeline cleanup.)
/// @interaction: The interaction passed down from the handler
/// @name: the name of the character / tupper we're inquiring about
///
async function assignUnknownUser(interaction, name)
{
	let channel = interaction.channel
	let guild = interaction.guild

	let embed = new EmbedBuilder()
		embed.setTitle("Who played `" + name + "`?");
		embed.setDescription("Couldn't automatically match a character in the scene to the player.\n**@ping** the person who played `"+name+"`\n`s` to `skip` this character\n`c` to `cancel` the command entirely");

	let message = await interaction.editReply({embeds:[embed], ephemeral: interaction.ephemeral});
	let response = await Prompt.promptUserPing(channel, message, null)

	let authorId = null
	if (response)
	{
		if (("cancel").includes(response))
			throw new Error(ERROR_CMD_CANCELED);
		if (("skip").includes(response))
			return authorId;
		authorId = response.match(/[0-9]+/g)[0];

		//Verify the author ID
		var member = guild.members.resolve(authorId);
		if (member) return authorId;
		console.error(`User ID ${authorId} is not a member of the server`)
	}
	else console.error(`assignUnknownUser NO RESPONSE`)
	return authorId;
}

///
/// Build the embed listing the options for the user to select from
/// (Copied from funcsScene.js; the copies are merged during the approval pipeline cleanup.)
///
function constructLevelQuery(charRPData, showPctMatch=true, npcAssign=false)
{
	let title  = "Couldn't find an exact match for `"+charRPData.name+"`";
	let desc   = "";
	if (charRPData.char)
	{
		title  = `Updating Character: \`${charRPData.char}\``;
		desc   = `*RP as \`${charRPData.name}\`*\n\n`
	}
	let footer = "Select the character from the drop down.\n";
	if (charRPData.char)
		footer += "❌ Cancel update.\n"
	else
		footer += "❌ Cancel to stop processing the scene.\n"
	footer += "☑️ Default will be chosen if no selection is made in 30 seconds."

	charRPData.matches.forEach(function(match,idx)
	{
		var line = ` • \`${match.name}\` (Level ${match.level})`;
		const pct = match.rating ? ` - ${Math.round(match.rating * 100) || 0}% Match` : null
		if (showPctMatch && pct) line += pct
		desc += line + "\n";
	});
	if (npcAssign)
		desc += ` • \`NPC\` Earn bonus ${config.emoji.rpp} RPP instead of ${config.emoji.xp} Exp\n`
	else
	{
		desc += ` • \`NPC\` (No level)\n`
		desc += ` • \`Skip\` - Exclude character from Scene awards\n`
	}
	desc += "*If a character is missing from the list, they may not have been `!setup`.*\n"

	let defaultOption = "Will `skip` this character."
	if (charRPData.match)
	 	defaultOption = `Will choose the highest % match (\`${charRPData.match.name}\`)`;
	else if (charRPData.matches?.length == 1)
		defaultOption = `Will choose the only registered PC (\`${charRPData.matches?.[0]?.name}\`)`;
	else if (charRPData.t)
		defaultOption = "Will treat this character as an `NPC`.";
	defaultOption = {name:"`☑️` Default",value:defaultOption}

	var embed = new EmbedBuilder();
	embed.setTitle(title);
	embed.setDescription(desc);
	embed.addFields([defaultOption]);
	embed.setFooter({text:footer});
	return embed;
}

function getCharacterPromptButtons(skippable = false)
{
	let buttons = [
				{style:ButtonStyle.Primary,   emoji:"☑️", label:"Default", custom_id:"default"},
				{style:ButtonStyle.Secondary, emoji:"👥", label:"NPC", custom_id:"npc"},			
				{style:ButtonStyle.Secondary, emoji:"⏭️", label:"Skip", custom_id:"skip"},
				{style:ButtonStyle.Secondary, emoji:"❌", label:"Cancel", custom_id:"cancel"},	
			  ];
	if (skippable) buttons.splice(2,1);
	return buttons;
}

///
/// Prompt the user to select one of their characters
/// @interaction (required interaction)
/// @charRPData (required object)
///
async function assignUnknownCharacter(charRPData, interaction = null, npcAssign = false)
{
	let showPctMatch = true;
	let response = null
	let charData = {}

	if (interaction)
	{
		//Get the character list
		let charList = []
		charRPData.matches.forEach(option => 
		{
			const value = option.name
			const label = `${value} (Level: ${option.level})`
			const match = (showPctMatch && option.rating) ? `(${Math.round(option.rating * 100) || 0}% Match)` : null
			charList.push(Prompt.createSelectOption(label, match, value))
			charData[value] = option
		})
		
		//Create the character selection & button row
		const selectId = interaction.id + charRPData.name
		const charSelect = Prompt.createSelectRow(selectId, charList, 1, 1, 'Select Character...');
		const buttons = Prompt.createButtonRow(getCharacterPromptButtons(npcAssign));
		const embed = constructLevelQuery(charRPData, showPctMatch, npcAssign)
		const pings = interaction.user.id != charRPData.user ? `<@${charRPData.user}>` : ""
		
		//Post the emebed and collect responses	
		const time = (Debug && interaction.isContextMenuCommand()) ? Prompt.Time.Debug : Prompt.Time.Std
		let prompt = await interaction.editReply({	content:`${interaction.user}${pings}`,			//.followUp(
													embeds:[embed], components:[charSelect,buttons], 
													ephemeral: interaction.ephemeral	});
		response   = await Prompt.collectAllInteractions(prompt, {}, null, time)
								  .catch(async error => {
									  		embed.setDescription(error)
											await prompt.edit({embeds:[embed], components: []});
										});

		response = (Array.isArray(response)) ? response[0] : response;
		if (("cancel").includes(response))	throw new Error(ERROR_CMD_CANCELED);
		if (("default").includes(response)) response = null;
		// if (!Debug) await prompt.delete();
	}

	if (!response)
	{
		if (charRPData.match) 						return charRPData.match;
		else if (charRPData.matches?.length == 1)	return charRPData.matches[0]
		response = charRPData.t ? 'npc' : 'skip'
	}

	if (("skip").includes(response)) 	return null;
	if (("npc").includes(response))		return response
	if (("cancel").includes(response))
		throw new Error(ERROR_CMD_CANCELED);

	return charData[response] || null		
}

module.exports = 
{
	processRoleplayData,
	processCharData
}