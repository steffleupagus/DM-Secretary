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
//"Initiative 17 (round 1): Alder (<@id>)", posted when a turn starts: the round, the character and the player. For a group it has the
//group's name, and every player in it: "Pack (<@id>, <@id>)"
const PLAYER_MATCH = /.* \(Round ([0-9]+)\).*: (.*) \(((?:<@!?[0-9]+>(?:, )?)+)\).*/i;
//"17: Alder <47/55 HP, 5 temp>", or "- Wolf <3/11 HP>" inside a group: the name, the HP left and the full HP
const CHAR_MATCH = /(?:[0-9]+:| +-) (.*) <([0-9]+)\/([0-9]+) HP(?:, [0-9]+ temp)?>.*/i;
//"5: Pack", the line above a group's members: its name. Any other line with an initiative ends the group, and has <HP> behind the name
const GROUP_LINE = /^[# ]*[0-9]+: ([^<]*)$/;
const SINGLE_LINE = /^[# ]*[0-9]+: .*</;
//The round shown at the top of the initiative post
const ROUND_MATCH = /.*\(round ([0-9]+)\)/i;
//How the initiative post starts: "Current initiative: 17 (round 1)" and a line below it. A combat can have another name there
const INIT_POST = /^```md\n.*: .* \(round [0-9]+\)\n=/i;
//Any turn message. These are left out of the transcript
const INIT_REGEX = /Initiative [0-9]+ \(round [0-9]+\)/i;
//Avrae adds this to the initiative post when the combat ends
const INIT_MATCH = /\-*COMBAT ENDED\-*/i;
//"Wolf was added to combat with initiative 5 as part of group Pack." Without a g flag, because test() would then remember where it stopped
const GROUP_REGEX = /.* (?:was )?added to (?:combat with initiative [0-9]+ as part of )?group .*\./im;

//What Avrae says when the combat ends. The last event of a duel
const COMBAT_END = "Combat ended.";

/// How many messages to search for a duel, from its end or from its initiative post
const SEARCH_LIMIT = 1000;

///
/// Find a duel in its mechanics channel and read it
/// @mechChan: The mechanics channel
/// @message: Optionally, any message of the duel. Without it, the most recent duel is used, unless it is already closed
/// → what parseDuel gives, with the id and the link of the initiative post (startId and start). null if there is no duel. Also:
///     truncated   whether there were too many messages to read up to the end of the combat
///     isUnmarked  whether the combat ended, but its initiative post doesn't say so. Only found from the message menu
///     nextBreak   the message of the first scene break or finished duel after this one, or null. Without a message there never is one
///
async function getDuelData(mechChan, message=null)
{
	let duel = null, isUnmarked = false;
	if (message)
	{
		//The initiative post comes first, so only look ahead from it. From any other message, look both ways
		if (parseInitiative(message))
			duel = await MsgUtils.findNextBreak(mechChan, message, SEARCH_LIMIT)
		else
		{
			duel = await MsgUtils.findFenceposts(mechChan, message, 5000)
			//An initiative post without the mark isn't a break, so everything back to the break before it was found
			const start = findUnmarkedStart(duel.messages, message);
			isUnmarked = start >= 0;
			if (isUnmarked)
				duel = {...duel, messages:duel.messages.slice(start)};
		}
	}
	else
	{
		//A closed duel is followed by the bot's scene break, which is found first and isn't an initiative post
		duel = await MsgUtils.findLastBreak(mechChan, null, SEARCH_LIMIT);
	}
	if (!duel) return null;

	//Without the mark, Avrae's message has to show that the combat ended
	var duelData = parseDuel(duel.messages, isUnmarked && duel.messages.some(isCombatEnd));
	if (duelData)
	{
		duelData.isUnmarked = isUnmarked;
		const start = duel.messages[0];
		duelData.startId = start.id;
		duelData.start = start.url;
		//Messages after the end of the combat don't matter. parseDuel stops there
		duelData.truncated = Boolean(duel.truncated) && duelData.events.at(-1)?.event != COMBAT_END;
		duelData.nextBreak = duel.nextBreak ?? null;
	}
	return duelData;
}

/// Whether a pinned message is an initiative post, and whether it is one of a combat that hasn't ended. Only for pins: Avrae pins the real one,
/// but can post copies of it
const isInitiative = (message) => message.author?.id == config.bots.avrae && INIT_POST.test(message.content ?? "");
const isActiveInitiative = (message) => isInitiative(message) && !INIT_MATCH.test(message.content);

/// Whether a message is the one that Avrae ends a combat with
const isCombatEnd = (message) => message.author?.id == config.bots.avrae && message.content == COMBAT_END;

///
/// Find the initiative post of the duel that a message belongs to, if that post isn't marked as ended. Avrae only marks and unpins it after sending
/// a private report to whoever ended the combat, so it does neither if that player's DMs are closed
/// @messages: Oldest first, with the message in it
/// → its place in the list, or -1 if the duel's post is marked, or there is no duel up to the message
///
function findUnmarkedStart(messages, message)
{
	let last = messages.findIndex(m => m.id == message.id);
	while (last >= 0)
	{
		//The first one since the combat before, because during a duel `!i list` posts copies
		const previousEnd = messages.slice(0, last).findLastIndex(isCombatEnd);
		const start = messages.findIndex((m, i) => i > previousEnd && i <= last && isInitiative(m));
		if (start >= 0)
			return isActiveInitiative(messages[start]) ? start : -1;
		//The message came after the end of that combat, so it belongs to it
		last = previousEnd;
	}
	return -1;
}

/// A name as the duel data has it, so that the initiative post and the turn messages give the same one
const cleanName = (name) => name.replace(/\"/g,'').trim();

///
/// Start the duel data from the initiative post: the rounds, and everyone in it with their HP, and their group if they are in one. It doesn't say
/// who plays them, so each user is 0 for now
/// @hasEnded: True if the combat is known to have ended, although the post doesn't say so
/// → the duel data, or null if this isn't an initiative post or its combat hasn't ended
///
function parseInitiative(message, hasEnded=false)
{
	var duelData = {	
						guild:message.channel.guild.id,
						channel:message.channel.id,
						rounds:0,
						characters:{},
						players:{},
						events:[]
				   };

	if (!hasEnded && !INIT_MATCH.test(message.content)) return null;

	//Get the duration (in rounds)
	if (!ROUND_MATCH.test(message.content)) return null;
	duelData.rounds = message.content.match(ROUND_MATCH)[1];

	//Parse for character names & generate the char data for the duel
	let group = null;
	message.content.split('\n').forEach(line=>{
		//A group's members are listed below its name, up to the next line with an initiative
		if (GROUP_LINE.test(line))
			group = cleanName(line.match(GROUP_LINE)[1]);
		else if (SINGLE_LINE.test(line))
			group = null;

		const match = line.match(CHAR_MATCH);
		if (!match) return;
		var name = cleanName(match[1]);
		var hp   = match[2];
		var maxHp = match[3];
		duelData.characters[name] = { name: name, hp: hp, maxHp: maxHp, user: 0, ...(group && {group})};
	});

	return duelData;
}

///
/// Read a duel from its messages: who plays each character, and the events of each round
/// @messages: Oldest first, starting with the initiative post
/// @hasEnded: As for parseInitiative
/// → the duel data, or null if the first message isn't the initiative post of a finished combat
///
function parseDuel(messages, hasEnded=false)
{
	//Start with the Initiative
	var duelData = parseInitiative(messages[0], hasEnded);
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
			const match = message.content.match(PLAYER_MATCH);
			if (match)
			{	
					 round = match[1];
				const name = cleanName(match[2]);
				const ids  = match[3].match(/[0-9]+/g);
				//With several players in a group, it doesn't say who plays whom
				if (ids.length == 1)
				{
					if (duelData.characters.hasOwnProperty(name))
						duelData.characters[name].user = ids[0];
					//On a group's turn, everyone in it is played by the same player. A turn of their own says more, so it isn't replaced
					else
						Object.values(duelData.characters).filter(char => char.group == name && !char.user).forEach(char => { char.user = ids[0]; });
				}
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
