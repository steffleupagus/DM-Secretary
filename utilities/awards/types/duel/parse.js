///
/// Reads a finished duel out of a mechanics channel: Avrae's initiative post, and what happened in each round. Also turns that
/// into the transcript. Only looks: posts nothing and saves nothing.
/// Used by /duel (funcsDuel.js). Each duel is read once: its award is made from the same data (award.js).
/// Numbers from the messages stay strings here: rounds, round, hp and maxHp.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const MsgUtils = require(`../../../messageUtils.js`);
const Embed = require(`../../../EmbedPaginator.js`)
const { LAYOUT, THUMB } = require(`../../constants.js`);

/// What Avrae's messages look like
//"Initiative 17 (round 1): Alder (<@id>)", posted when a turn starts: the round, the character and the player
const PLAYER_MATCH = /.* \(Round ([0-9]+)\).*: (.*) \(<@([0-9]+)>\).*/gim;
//"17: Alder <47/55 HP, 5 temp>", or "- Wolf <3/11 HP>" inside a group: the name, the HP left and the full HP
const CHAR_MATCH = /(?:[0-9]+:| +-) (.*) <([0-9]+)\/([0-9]+) HP(?:, [0-9]+ temp)?>.*/gim;
//The round shown at the top of the initiative post
const ROUND_MATCH = /.*\(round ([0-9]+)\)/i;
//Any turn message. These are left out of the transcript
const INIT_REGEX = /Initiative [0-9]+ \(round [0-9]+\)/i;
//Avrae adds this to the initiative post when the combat ends
const INIT_MATCH = /\-*COMBAT ENDED\-*/i;
//"Wolf was added to combat with initiative 5 as part of group Pack." The g flag makes test() remember where it stopped, so the
//second of two such lines in a row can end up in the transcript. Fixed in Duel 18
const GROUP_REGEX = /.* (?:was )?added to (?:combat with initiative [0-9]+ as part of )?group .*\./gim;

//What Avrae says when the combat ends. The last event of a duel
const COMBAT_END = "Combat ended.";

/// How many messages to search for a duel, from its end or from its initiative post
const SEARCH_LIMIT = 1000;

///
/// Find a duel in its mechanics channel and read it
/// @mechChan: The mechanics channel
/// @message: Optionally, any message of the duel. Without it, the most recent duel is used, unless it is already closed
/// → what parseDuel gives, with the id and the link of the initiative post (startId and start), and truncated: whether there were too
///   many messages to read up to the end of the combat. null if there is no duel
///
async function getDuelData(mechChan, message=null)
{
	let duel = null;
	if (message)
	{
		//The initiative post comes first, so only look ahead from it. From any other message, look both ways
		if (parseInitiative(message))
			duel = await MsgUtils.findNextBreak(mechChan, message, SEARCH_LIMIT)
		else
			duel = await MsgUtils.findFenceposts(mechChan, message, 5000)
	}
	else
	{
		//A closed duel is followed by the bot's scene break, which is found first and isn't an initiative post
		duel = await MsgUtils.findLastBreak(mechChan, null, SEARCH_LIMIT);
	}
	if (!duel) return null;

	var duelData = parseDuel(duel.messages);
	if (duelData)
	{
		const start = duel.messages[0];
		duelData.startId = start.id;
		duelData.start = start.url;
		//Messages after the end of the combat don't matter. parseDuel stops there
		duelData.truncated = Boolean(duel.truncated) && duelData.events.at(-1)?.event != COMBAT_END;
	}
	return duelData;
}

/// Whether a pinned message is an initiative post, and whether it is one of a combat that hasn't ended. Only for pins: Avrae pins the real one,
/// but can post copies of it
const isInitiative = (message) => message.author?.id == config.bots.avrae && (message.content ?? "").includes("Current initiative:");
const isActiveInitiative = (message) => isInitiative(message) && !INIT_MATCH.test(message.content);

///
/// Start the duel data from the initiative post: the rounds, and everyone in it with their HP. It doesn't say who plays them, so
/// each user is 0 for now
/// → the duel data, or null if this isn't an initiative post or its combat hasn't ended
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

///
/// Read a duel from its messages: who plays each character, and the events of each round
/// @messages: Oldest first, starting with the initiative post
/// → the duel data, or null if the first message isn't the initiative post of a finished combat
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

		//Leave the dice out of "Alder was added to combat with initiative 1d20 ..."
		const AddInitRegex = /with initiative 1d20 .*/i;
		event.event = event.event.replace(AddInitRegex, "...");

		duelData.events.push(event);
		if (event.event == COMBAT_END) break;
	};
	return duelData;
}

///
/// Turn a duel into transcript embeds, with a field for each round that has events
/// @duelData: The duel, from parseDuel
/// → the pages, or null if the duel has no events list
///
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
	getDuelData,
	isInitiative,
	isActiveInitiative,
	parseInitiative,		// For the tests
	parseDuel,				// For the tests
	generateTranscriptFromData
};
