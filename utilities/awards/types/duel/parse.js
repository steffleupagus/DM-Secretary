///
/// Reads a finished duel out of a mechanics channel: the Avrae initiative post, and what happened in each round.
/// Moved from funcsDuel.js (stage D1a), which still uses it for the old approval flow; only `hpMax` was added. Values keep
/// the shape that flow expects: `rounds`, `round`, `hp` and `hpMax` are strings, and `characters` is keyed by name.
///
const { EmbedBuilder } = require('discord.js')

const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const MsgUtils = require(`../../../messageUtils.js`);
const Embed = require(`../../../EmbedPaginator.js`)

/// What Avrae's messages look like
// "Initiative 17 (round 1): Alder (<@id>)", posted when a turn starts: round, character, player
const PLAYER_MATCH = /.* \(Round ([0-9]+)\).*: (.*) \(<@([0-9]+)>\).*/gim;
// "17: Alder <47/55 HP, 5 temp>", or "- Wolf <11/11 HP>" inside a group: name, current HP, max HP
const CHAR_MATCH = /(?:[0-9]+:| +-) (.*) <([0-9]+)\/([0-9]+) HP(?:, [0-9]+ temp)?>.*/gim;
// The round shown at the top of the initiative post
const ROUND_MATCH = /.*\(round ([0-9]+)\)/i;
// Any turn message. These set the round and the player, and are left out of the events
const INIT_REGEX = /Initiative [0-9]+ \(round [0-9]+\)/i;
// Avrae adds this to the initiative post when combat ends
const INIT_MATCH = /\-*COMBAT ENDED\-*/i;
// "Wolf was added to combat with initiative 17 as part of group Pack."
// With the g flag, test() remembers where it stopped, so the second of two such messages in a row can be missed and end up
// in the transcript. Kept as it was, because this move changes no behaviour.
const GROUP_REGEX = /.* (?:was )?added to (?:combat with initiative [0-9]+ as part of )?group .*\./gim;

///
/// Find a duel and parse it, or null if there is none.
/// @mechChan: The mechanics channel to search
/// @message: Optionally, the initiative post or any message within the duel. Without it, the most recent duel is used
///
async function getDuelData(mechChan, message=null)
{
	let duel = null;
	if (message)
	{
		// The initiative post comes first, so only what follows it is needed. Anywhere else, search both ways
		if (parseInitiative(message))
			duel = await MsgUtils.findNextBreak(mechChan, message)
		else
			duel = await MsgUtils.findFenceposts(mechChan, message, 5000)
	}
	else
	{
		// A processed duel is followed by the bot's own scene break, which is found first and doesn't parse as an initiative
		duel = await MsgUtils.findLastBreak(mechChan, 1000);
	}
	if (!duel) return null;

	var duelData = parseDuel(duel.messages);
	if (duelData)
	{
		// The initiative post identifies the duel, and is where its link goes
		const start = duel.messages[0];
		duelData.startId = start.id;
		duelData.start = start.url;
	}
	return duelData;
}

///
/// Start the duel data from the initiative post: rounds, and each combatant's name, remaining HP and max HP.
/// Returns null if the message isn't one, or its combat hasn't ended.
///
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

	//Parse for character names & generate the char data for the duel. The post doesn't say who plays them, so user starts at 0
	var matches = [...message.content.matchAll(CHAR_MATCH)];
	matches.forEach(match=>{
		var name = match[1].replace(/\"/g,'');
		var hp   = match[2];
		duelData.characters[name] = { name: name, hp: hp, hpMax: match[3], user: 0};
	});

	return duelData;
}

///
/// Parse all provided messages (oldest first, starting with the initiative post) for duel events.
/// Returns null if the first one isn't an ended initiative.
///
function parseDuel(messages)
{
	//Start with the Initiative
	var duelData = parseInitiative(messages[0]);
	if (!duelData) return null;

	//Anything before the first turn counts as round 0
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

		//Leave the dice out of "X was added to combat with initiative 1d20 ..."
		const AddInitRegex = /with initiative 1d20 .*/i;
		event.event = event.event.replace(AddInitRegex, "...");

		duelData.events.push(event);
		if (event.event == "Combat ended.") break;
	};
	return duelData;
}

///
/// Find a duel and generate its transcript, or an error embed if there is no duel there.
/// Takes the same arguments as getDuelData.
///
async function generateTranscript(channel, message)
{	
	//Get the raw duel data and throw an error if we don't have any
	const duelData = await getDuelData(channel, message);
	if (!duelData || !duelData.events)
	{
		const embed = new EmbedBuilder().setTitle("Error: No Duel Data Found")
					.setDescription("Must be done in a mechanics channel")
		return [embed]	
	}
	return generateTranscriptFromData(duelData)
}

/// Turn parsed duel data into transcript embeds, with a field for each round that has events
function generateTranscriptFromData(duelData)
{
	if (!duelData.events) return null;
	
	let embed = new Embed()
		embed.setTitle("Duel Transcript")
//	embed.setDescription("")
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
	getDuelData,
	parseInitiative,
	parseDuel,
	generateTranscript,
	generateTranscriptFromData
}
