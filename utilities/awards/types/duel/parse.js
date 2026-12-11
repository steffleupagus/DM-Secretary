/// Duel parsing: Avrae initiative and event messages into duel data.
/// Moved from the Committed refactor's funcsDuel.js (_getDuelData, _parseInitiative, _parseDuel, _parseEvent*).
/// Changes from that copy: no luxon (times are Unix seconds), implicit globals declared, actor uses `char`,
/// and findLastBreak gets its limit in the right argument.

const mod = process.env.mod || '';
const config = require(`../../../../config/${mod}_config.json`);
const MsgUtils = require('../../../messageUtils.js');

const INVALID_LEVEL = 0;
const SEARCH_LIMIT = 1000;		// Messages searched back for the last duel
const FENCEPOST_LIMIT = 5000;	// Messages searched around a context-menu target

/// Avrae event patterns (attacks, saves, damage), used to tell who attacked whom
const EVENT_REGEX = (() => {
	const ROLLED_DICE_PATTERN = `\\((~*(\\**\\d+\\**( -> )?)+~*(, )?)+\\)`
	// d20: 1d20 or advantage variants plus potential modifier and result after
	const D20_PATTERN = `\\d?d20(\\w+[lh<>]?\\d+)? *${ROLLED_DICE_PATTERN}( *[+-] *\\d+)?( *= *\\\`\\d+\\\`)?`
	// dice: any combination of valid dice, rolled or unrolled
	const DICE_PATTERN =
		`((\\()? *((\\d*d\\d+(\\w+[lh<>]?\\d+)?( *${ROLLED_DICE_PATTERN})?)|\\d+|( *[-+*/]))( *\\[.*\\])?)+`+
		`(\\))?( *[\\/\\*] *\\d)?( *= *\\\`\\d+\\\`)?`
	// to hit: a to-hit section of an attack
	const TO_HIT_PATTERN =
		`\\*\\*To Hit:?\\*\\*:? ((\\d?d20\\.\\.\\. = \\\`(\\d+|HIT|MISS)\\\`)|(${D20_PATTERN}${DICE_PATTERN} = \\\`\\d+\\\`)|`+
		`(Automatic (hit|miss)!))`
	// damage: a damage section of an attack
	const DAMAGE_PATTERN = `((\\*\\*Damage( \\(CRIT!\\))?:?\\*\\*:? ${DICE_PATTERN})|(\\*\\*Miss!\\*\\*))`
	// attack: to hit and damage on two lines
	const ATTACK_PATTERN = `${TO_HIT_PATTERN}\\n${DAMAGE_PATTERN}`
	// save: d20, success or failure
	const SAVE_PATTERN = `\\*\\*\\w+ Save:?\\*\\*:? ${D20_PATTERN}; (Failure|Success)!`
	// save spell: saving throw and damage on two lines
	const SAVE_SPELL_PATTERN = `${SAVE_PATTERN}\\n${DAMAGE_PATTERN}`

	return {
		HIT:		new RegExp(TO_HIT_PATTERN),
		DAMAGE:		new RegExp(DAMAGE_PATTERN),
		ATTACK:		new RegExp(ATTACK_PATTERN),
		SAVE:		new RegExp(SAVE_PATTERN),
		SPELLSAVE:	new RegExp(SAVE_SPELL_PATTERN)
	}
})()

/// Avrae initiative patterns
const INIT_REGEX = (() => {
	const ROLLED_DICE_PATTERN = `\\((?:~*(?:\\**\\d+\\**(?: -> )?)+~*(?:, )?)+\\)`
	// d20: 1d20 or advantage variants plus potential modifier and result after
	const D20_PATTERN = `\\d?d20(?:\\w+[lh<>]?\\d+)? *${ROLLED_DICE_PATTERN}(?: *[+-] *\\d+)?(?: *= *\\\`?(\\d+)\\\`?)?`
	const HP_PATTERN	= `<(?:([0-9]+)\\/([0-9]+) HP(?:, [0-9]+ temp)?|([a-zA-Z]+))?>.*`
	const LIST_PATTERN	= `[\\#\\s]*([0-9]+)?[\\:\\s\\-]+`;
	const ROUND_PATTERN	= `\\(round ([0-9]+)\\)`
	const INIT_PATTERN	= `(?:with )?initiative (?:${D20_PATTERN}|([0-9]+))`
	const PING_PATTERN	= `(.*) \\(<@([0-9]+)>\\)`
	const ADD_PATTERN	= `(?:was added to combat with|added to group|removed from all)(?: ${INIT_PATTERN})?`
	const GROUP_PATTERN	= `(?:(?: as part of group)?s?(.*))?\\.`
	return {
		CHAR_MATCH:		new RegExp(`${LIST_PATTERN} (.*) ${HP_PATTERN}`,'gim'),
		ROUND_MATCH:	new RegExp(ROUND_PATTERN,'i'),
		INIT_MATCH:		new RegExp(INIT_PATTERN,'i'),
		PING_MATCH:		new RegExp(`.*${INIT_PATTERN} ${ROUND_PATTERN}.*: ${PING_PATTERN}`,'gim'),
		ADD_MATCH:		new RegExp(`(?:✅ )?(.*) ${ADD_PATTERN}${GROUP_PATTERN}`,'gim'),
		END_MATCH:		new RegExp(`\\-*COMBAT ENDED\\-*`,'i'),
		IRRELEVANT:	[	"removed from all groups",
						"needs help with",
						"Level Summary for",
						"takes a Long Rest!",
						"Current initiative",
						"Cannot cast spell!",
						"Everyone roll for initiative",
						"Selection timed out or was cancelled."
					]
	}
})()

/// Unix seconds of a message's creation
function createdAt(message) {
	const ms = message?.createdTimestamp ?? message?.createdAt?.getTime?.() ?? Date.now();
	return Math.floor(ms / 1000);
}

/// Get the duel data
/// @mechChan		- the mechanics channel or thread that holds the duel
/// @message		- the message the context menu was run on (force close), if any
async function getDuelData(mechChan, message = null) {
	let duel = null;
	if (message) {
		if (parseInitiative(message))
			duel = await MsgUtils.findNextBreak(mechChan, message)
		else
			duel = await MsgUtils.findFenceposts(mechChan, message, FENCEPOST_LIMIT)
	}
	else {
		duel = await MsgUtils.findLastBreak(mechChan, null, SEARCH_LIMIT);
	}
	if (!duel?.messages?.length) return null;

	const duelData = parseDuel(duel.messages);
	if (duelData) {
		const start = duel.messages[0];
		duelData.message = start.id;
		duelData.urls.duel = start.url;
		duelData.chars = duelData.chars.map(c =>
			({ char: c.char, user: c.user, hpMax: (c.hpMax ?? 0), hpCur: (c.hpCur ?? 0), level: (c.level ?? INVALID_LEVEL) }));
	}
	return duelData;
}

/// Parse the initiative message to create duel data from it
/// @message		- The initiative message to parse
function parseInitiative(message) {
	const content = message?.content ?? '';
	//Test to see if the initiative message matches what we expect from an initiative post
	if (!INIT_REGEX.END_MATCH.test(content)) return null;
	//Get the duration (in rounds)
	if (!INIT_REGEX.ROUND_MATCH.test(content)) return null;

	const duelData = {
		type: "duel",
		matchup: null,
		rounds: parseEventRound(message),
		channel: message.channel?.id ?? null,
		message: null,
		startDate: createdAt(message),
		chars: [],
		players: [],
		events: [],
		urls: { roleplay: "", duel: "", transcript: "" }
	};

	const user = 0;
	const level = INVALID_LEVEL;
	//Parse for participants with hidden HP data
	INIT_REGEX.CHAR_MATCH.lastIndex = 0;
	const matches = [...content.matchAll(INIT_REGEX.CHAR_MATCH)];
	matches.forEach(match => {
		const init	= match[1] ?? 0;
		const char	= match[2].replace(/\"/g,'');
		const hpCur = parseInt(match[3]) || 0;
		const hpMax = parseInt(match[4]) || 0;
		duelData.chars.push({ char, init, hpCur, hpMax, user, level });
	});

	return duelData;
}

/// Parse all provided messages for duel events
/// @messages		- Messages of the duel, oldest first, starting with the initiative summary
function parseDuel(messages) {
	//Start with the Initiative - if we don't have an init header message, no duel
	let duelData = parseInitiative(messages[0]);
	if (!duelData) return null;

	let round = '0';
	duelData.events = [];
	//Parse each message for relevant data
	for (const message of messages) {
		//We only care about Avrae messages, skip everything else
		if (message.author?.id != config.bots.avrae) continue;

		const event = { round: round, msg: message.url };

		//If it's an embed, it's an Avrae response to an action. Save it.
		if ((message.embeds?.length > 0) && (message.embeds[0].title)) {
			parseEventEmbed(duelData, event, message.embeds[0])
		}
		//If it's not an embed, try to see if it's a Next Turn message
		else if (message.content) {
			round	 = parseEventRound(message) || round;
			duelData = parseEventInitGroupAdd(duelData, message);
			duelData = parseEventPlayer(duelData, message);
			//Save everything else as an event (no result)
			event.event = message.content;
		}
		else continue;	//No embed and no content

		//Skip known irrelevant messages & massage the data a little
		if (parseIrrelevantEvent(event.event)) continue;
		event.event = event.event.replace(INIT_REGEX.INIT_MATCH, "...");

		duelData.events.push(event);
		if (event.event == "Combat ended.") break;
	}
	return duelData;
}

/// Parse an Avrae embed for event transcript data
/// @duelData		- current duel data for back-referencing characters
/// @event			- the existing event data
/// @embed			- the embed
function parseEventEmbed(duelData, event, embed) {
	const result = embed?.footer?.text?.replaceAll('\n',' | ');
	event.event = embed?.title;
	if (result) event.result = result;

	// Special case hack to force teams into a specific configuration
	if (embed?.title == "Teams") {
		duelData.teams = embed?.fields?.map(field => field.value.split("\n")
										.map(user => user.replaceAll(/\D/g,"")));
		return duelData;
	}

	// Check for actors in the event title
	const actor = duelData.chars.find(c => embed?.title?.includes(c.char)) ||
				  duelData.chars.find(c => embed?.description?.includes(c.char));

	// Check for targets in the fields and use to track aggressors for later grouping
	const targets = []
	embed?.fields?.forEach(field => {
		const char = duelData.chars.find(c => field?.name == c.char);
		if (char) {
			let act = { mod: 0, type: null }
			if (field?.value?.includes("Healing")) { act = { mod: 1, type: "HEAL" } } //Healing = Ally
			else {
				Object.entries(EVENT_REGEX).some(([key, value]) => {
					if (value.test(field?.value)) {
						act = { mod: -1, type: key }
						return true
					}
				});
			}
			// - Non-Save Effect Could be buff or something like Sleep, don't track it

			//Don't add this to events where the actor targets themselves
			if (act.mod && act.type && char.char && actor &&
				char.char != actor.char && char.user != actor.user)
				targets.push({ name: char.char, user: char.user, ...act });
		}
	});

	//Only add actor/targets to event if we have both, otherwise they're useless on their own
	if (actor && targets.length > 0) {
		event.actor = { name: actor.char, user: actor.user }
		event.targets = targets;
	}
	return duelData;
}

/// Check for the round from the current message and return it
/// @message		- the message containing the content to parse
function parseEventRound(message) {
	if (!INIT_REGEX.ROUND_MATCH.test(message.content)) return null;
	return message.content.match(INIT_REGEX.ROUND_MATCH)[1];
}

/// Check for commands adding PCs/NPCs to init or groups to help track the players
/// @duelData		- current duel data for back-referencing characters
/// @message		- the message containing the content to parse
function parseEventInitGroupAdd(duelData, message) {
	INIT_REGEX.ADD_MATCH.lastIndex = 0;
	const addMatch = [...message.content.matchAll(INIT_REGEX.ADD_MATCH)];
	if (addMatch.length > 0) {
		//We have a match, extract the data
		const name	= addMatch[0][1].replace(/\"/g,'').trim();
		const group = addMatch[0][4]?.trim();

		const char = { char: name, user: 0 }
		if (group) char.group = group

		const cIdx = duelData.chars.findIndex(c => c.char == name)
		if (cIdx >= 0) {
			if (group) duelData.chars[cIdx].group = group;
			else delete duelData.chars[cIdx].group;
		}
		else duelData.chars.push(char)
	}

	return duelData
}

/// Map player ID to characters by name or group
/// @duelData		- current duel data for back-referencing characters
/// @message		- the message containing the content to parse
function parseEventPlayer(duelData, message) {
	//Reset the regex & Parse the message
	INIT_REGEX.PING_MATCH.lastIndex = 0;
	const match = [...message.content.matchAll(INIT_REGEX.PING_MATCH)];
	if (match.length > 0) {
		const name	= match[0][4].replace(/\"/g,'').trim();
		const id	= match[0][5].trim();

		// See if we have a character by this name in init with no user and set it
		const cIdx = duelData.chars.findIndex(c => (c.char == name || c.group == name) &&
												   (c.user == 0 || c.user == id));
		if (cIdx < 0) duelData.chars.push({ char: name, user: id });
		duelData.chars.forEach((c, i) => {
			if ((c.char == name || c.group == name) && (c.user == 0 || c.user == id))
				duelData.chars[i].user = id;
		});
	}

	return duelData
}

/// Parse an event to determine if it's irrelevant
/// @event			- the event string to check
function parseIrrelevantEvent(event) {
	return INIT_REGEX.ROUND_MATCH.test(event) || INIT_REGEX.IRRELEVANT.some(text => event.includes(text));
}

module.exports = {
	INVALID_LEVEL,
	EVENT_REGEX,
	INIT_REGEX,
	getDuelData,
	parseInitiative,
	parseDuel,
	parseEventEmbed,
	parseEventRound,
	parseEventInitGroupAdd,
	parseEventPlayer,
	parseIrrelevantEvent,
};
