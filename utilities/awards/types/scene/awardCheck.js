///
/// Checks that a scene's new award says the same as its approval post will: works out how the two compare, and posts it in the scene debug channel if
/// they differ. Used by createSceneAward in award.js, which then makes no award, so that the scene stays open.
/// "live" is what the post says (makeSceneAward in funcsScene.js), and "new" what the award says (calcSceneRewards in calc.js).
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const ExpUtils = require('../../../expUtils.js');
const { LEVEL } = require('../../constants.js');
const { DEBUG_FILE_NAME, createJsonAttachment } = require('../../awardFile.js');

/// Most text to put in the post. Discord allows 4096 characters, and the rest is left spare for the line that says who was left out
const MAX_COMPARISON_LENGTH = 4000;

/// What is compared, in this order: how a value is shown, and whether it is also shown when it is 0 on both sides
const COMPARED_VALUES = [
	{ key: 'level', show: (value) => `level \`${getLevelName(value)}\``, always: false },
	{ key: 'mult', show: (value) => `\`${value}\`x`, always: true },
	{ key: 'xp', show: (value) => `\`${value}\` exp`, always: false },
	{ key: 'rpp', show: (value) => `\`${value}\` RPP`, always: false },
];

///
/// A character as the approval post shows it, in the same terms as calcSceneRewards gives them. The exp and RPP are what that is worth on approval, before the
/// daily cap. An NPC without RPP is waiting for the player's choice, and so earns nothing yet.
///
function calcOldReward({ user, char, level, xp: mult, rpp })
{
	return {
		user, char, level, mult,
		xp: level > 0 ? ExpUtils.calculateRoleplayExp(level, mult) : 0,
		rpp: level === LEVEL.NPC && rpp ? rpp : 0,
	};
}

///
/// Compare every character's level, multiplier, exp and RPP. The same character means the same player and the same name, so another
/// player shows as a character that only one side has.
/// @live: The characters as the approval post shows them, merged and with their multiplier
/// @result: The new code's, from calcSceneRewards
/// → { same, lines }: whether everything matched, and a line of text for each character, those that differ first
///
function compareSceneRewards(live, result)
{
	live = live.map(calcOldReward);
	const isSame = (a, b) => a.user === b.user && a.char === b.char;
	const matching = [], different = [];

	for (const before of live)
	{
		const after = result.find(character => isSame(character, before));
		if (!after)
		{
			different.push(`${describeSceneCharacter(config.emoji.warn, before)} · only in the live result`);
			continue;
		}
		// Each value is shown once if it matches, and for both sides if it differs
		const matches = COMPARED_VALUES.every(({ key }) => before[key] === after[key]);
		const parts = [];
		for (const { key, show, always } of COMPARED_VALUES)
		{
			if (before[key] !== after[key])
				parts.push(`${show(before[key])} live, ${show(after[key])} new`);
			// The level is already behind the name
			else if (always || (key !== 'level' && before[key] !== 0))
				parts.push(show(before[key]));
		}
		(matches ? matching : different).push([describeSceneCharacter(matches ? config.emoji.yes : config.emoji.warn, before), ...parts].join(' · '));
	}
	// Characters that only the new code has
	for (const after of result.filter(character => !live.some(before => isSame(character, before))))
		different.push(`${describeSceneCharacter(config.emoji.warn, after)} · only in the new result`);

	return { same: different.length === 0, lines: [...different, ...matching] };
}

/// The start of a character's line, like "✅ **Alder** (5)"
function describeSceneCharacter(icon, { char, level })
{
	return `${icon} **${char}** (${getLevelName(level)})`;
}

/// A level as the DMs' post shows it
function getLevelName(level)
{
	return level === LEVEL.NPC ? 'NPC' : level === LEVEL.SKIP ? 'Skip' : level;
}

///
/// Post a comparison in which something differs, with both sides' data as a file.
/// @scene: { channel, start }: the id of the scene's channel, and the link to its first message
/// @data: Both sides' characters, for that file
/// @note: A line to add at the top
///
async function postSceneComparison(client, { channel, start }, lines, data, note)
{
	// Add lines while they fit. Those that differ come first, so they are the last to be left out
	let description = `<#${channel}> · [Scene start](${start})\n${note}\n`, shown = 0;
	while (shown < lines.length && description.length + lines[shown].length < MAX_COMPARISON_LENGTH)
		description += `\n${lines[shown++]}`;
	if (shown < lines.length)
		description += `\n…and ${lines.length - shown} more`;

	const debugChannel = await client.channels.fetch(config.debug.scene);
	await debugChannel.send({
		embeds: [{ title: 'Scene not closed: two different results', description }],
		files: [createJsonAttachment(data, DEBUG_FILE_NAME)],
		allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
	});
}

module.exports = { compareSceneRewards, postSceneComparison };
