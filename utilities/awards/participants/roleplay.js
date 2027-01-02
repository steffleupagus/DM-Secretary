///
/// Recognizes who took part in a session's roleplay: which player and character each name belongs to, how much they wrote, and the
/// multiplier that earns. Used when a scene is closed (funcsScene.js). Edit (types/scene/edit.js) uses pickName, and the award files
/// consolidateData (mergeSceneCharacters in types/scene/award.js).
///
/// A character is { name, char, user, level, rp: { length, posts, days }, daily, xp, rpp }. name is what they posted as and char who
/// that is, level is LEVEL.NPC or LEVEL.SKIP if they earn no exp, daily lists the days they posted on, and xp is the multiplier. isGuess is only there,
/// and true, if the name wasn't clear and nobody picked who it is, so that the bot chose. isOnly is
/// the same, if it chose the player's only character. isPartial is the same, if nobody had to be asked because the name has the same words. other goes
/// with isGuess: another character it could have been, if only the percentages decided between them. chan lists the ids of the channels they wrote in.
///
const { LEVEL, ROLEPLAY } = require('../constants.js');
const { assignUnknownUser, assignUnknownCharacter } = require('./prompts.js');
// Called through the file, so that tests can say who a name is
const NameMatch = require('./nameMatch.js');
const CharUtils = require('../../charUtils.js');
const ExpUtils = require('../../expUtils.js');

const { NPC, SKIP } = LEVEL;

///
/// Turn the gathered roleplay into a list of characters, one for each name, or one for each player if several used the same name. Names with too little roleplay are left out.
/// @interaction: The command that is closing the scene, for asking about unclear names. null if there is nobody to ask
/// @stats: The roleplay, from getRoleplayData. It is used up: don't read it afterwards
/// @askIn: Optionally, the id of a channel. Then only names that were used there are asked about, and the bot chooses for the others, as if there
///   was nobody to ask. For paired channels: whoever closes the scene in one may not know who was in the other
/// Returns: the characters, without xp yet. Throws if someone cancels
///
async function processData(interaction, stats, askIn = null)
{
	let expData = [];
	let allData = stats[0].char;
	delete stats[0]
	delete stats.tupperMap

	// Loop through all the data
	//  - those with user IDs (users & identified Tuppers)
	//  - those without uIds (unidentified tupper proxies)
	// End Goal: identify USER, CHAR, & LEVEL of every scene participant
	const names = Object.keys(allData).flatMap(char => [allData[char].uId ?? null, ...(allData[char].others ?? [])].map(user => ({ char, user })));
	for (const { char, user } of names)
	{
		let tup  = allData[char].t || false

		// console.log(char, user)

		//If we have a uId associated with it, clean up some extraneous data
		let charRPData = user ? stats[user].char[char] : allData[char]
			charRPData.name  = char;
			charRPData.char  = null;
			charRPData.user  = user;
			charRPData.level = SKIP;
			charRPData.t     = tup;
			charRPData.rp	 = { length: charRPData.length, posts: charRPData.posts };
			charRPData.daily = Object.keys(charRPData.dates);
		if (user) delete stats[user].char[char];
		if (charRPData.length < ROLEPLAY.MIN_TOTAL_LENGTH)
			continue;

		const canAsk = askIn === null || charRPData.chan.includes(askIn);
		charRPData = await processCharData(canAsk ? interaction : null, charRPData);
		expData.push(charRPData)
	}

	if (null == expData) return null;
	return expData
}

///
/// The one name to go by for someone who may have posted under several. It is who they are now, if they posted as that, or else the first name. It is
/// used to look for their character, and it is what they are called as an NPC or when they are skipped.
/// @name: What they posted as, with an invisible character between several names
/// @char: Who they are now, or null if that isn't known yet
///
function pickName({ name, char })
{
	const names = name.split(ROLEPLAY.NAME_SEPARATOR);
	return names.includes(char) ? char : names[0];
}

///
/// Find out which player and character a name belongs to, asking if it isn't clear. Which name is clear, and who it is without an answer, is in
/// nameMatch.js.
/// @interaction: As for processData
/// @charRPData: The name and its roleplay. It is changed in place
/// Returns: the character. Throws if someone cancels
///
async function processCharData(interaction, charRPData)
{
	const ownName = pickName(charRPData);

	//Prompt the players to identify the user who played an unknown character
	if (interaction && !charRPData.user)
	{
		charRPData.user = await assignUnknownUser(interaction, charRPData.name)
	}

	//Find a match for this character based on the user
	if (charRPData.user)
	{
		const { match, isSure, isPartial, other, ranked } = NameMatch.matchCharacter(ownName, CharUtils.getCharacters(charRPData.user));
		//The DMs see that it was only part of the name (PART.PARTIAL_MATCH)
		if (isPartial)
			charRPData.isPartial = true;
		charRPData.match = match;
		//The question shows the closest few
		charRPData.matches = ranked.slice(0, ROLEPLAY.MAX_CHOICES);

		console.log(charRPData)

		if (!isSure)
		{
			const numChars = charRPData.matches?.length || 0;
			if (numChars > 0)
			{
				try {
					charRPData.match = await assignUnknownCharacter(interaction, charRPData)
				}
				catch (err) { throw err; }
				//If someone picked, there is no doubt to tell the DMs about
				if (charRPData.isGuess && other)
					charRPData.other = other;
			}
			else
			{
				charRPData.match = "npc"
				charRPData.rpp = 1
			}

			if (charRPData.match == "npc")
				charRPData.match = { name:ownName, level:NPC }
			else if (!charRPData.match)
				charRPData.match = { name:ownName, level:SKIP }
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
		charRPData.user = ROLEPLAY.UNKNOWN_PLAYER;
	}

	if (!charRPData.char)
	{
		charRPData.char = ownName;
		charRPData.level = SKIP;
	}

	//Cleanup
	['dates','posts','length','match','matches','t'].forEach( k => delete charRPData[k] );

	return charRPData
}

///
/// Merge the entries that are the same character of the same player: the lengths, posts and days are added up, and the names are
/// joined with an invisible character.
/// @expData: The characters. This list and its entries are changed, and merged entries leave gaps in it, so use the one it returns
/// Returns: the merged characters, the highest level first
///
function consolidateData(expData)
{
	for (var i=0; i<expData.length; ++i)
	{
		var dataI = expData[i];
		if (dataI)
		{
			for (var j=i+1; j<expData.length; ++j)
			{
				var dataJ = expData[j];
				if (dataJ &&
					(dataI.char == dataJ.char)&&
					(dataI.user == dataJ.user))
				{
					dataI.name += ROLEPLAY.NAME_SEPARATOR + dataJ.name;
					dataI.rp.length += dataJ.rp.length;
					dataI.rp.posts += dataJ.rp.posts;

					dataJ.daily.forEach( date =>
					{
						if (!dataI.daily.includes(date))
							dataI.daily.push(date)
					})
					//Only known while a scene is being closed
					if (dataI.chan && dataJ.chan)
						dataI.chan = [...new Set([...dataI.chan, ...dataJ.chan])];
					expData[j] = undefined
				}
			}

			dataI.rp.days = dataI?.daily?.length || 0;
			// (['name','daily'].forEach( x => delete dataI[x] ));
			expData[i] = dataI;
		}
	}

	expData = expData.filter(e => e)
	expData.sort(function(a, b){ return b.level - a.level })

	return expData;
}

///
/// Give each character the multiplier for their roleplay, as xp. An NPC that gets RPP has it worked out too, and someone who wrote too
/// little counts as skipped.
/// @expData: The characters, which are changed in place
/// Returns: the same list
///
function assignExperience(expData)
{
	expData.forEach((charRPData, idx) =>
	{
		//Calculate the RP exp multiplier which can be used to calculate a total exp based on final applied level
		const len = charRPData.rp.length;
		const days = charRPData.rp.days || charRPData.daily.length;
		let mult = ExpUtils.calculateHybridRPMult(len, days);
		if (mult < 0) mult = 0
		expData[idx].xp = mult;
		if (charRPData.rpp && mult > 0)
			expData[idx].rpp = mult * ROLEPLAY.RPP_MULT;

		if (mult <= 0)
			expData[idx].level = SKIP;
	});

	return expData;
}

module.exports = { pickName, processData, processCharData, consolidateData, assignExperience };
