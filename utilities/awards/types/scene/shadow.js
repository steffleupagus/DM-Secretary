///
/// Shadow mode for scenes: after a scene is closed, works out everyone's exp again with the new code, and posts how the two compare in
/// the scene debug channel. It saves and pays nothing, and players and DMs don't notice. Called by runShadowIfEnabled in funcsScene.js.
/// award.js compares and posts with the same functions, before it puts an award file on a scene's approval post.
///
/// Who played whom is taken over from the live bot, not worked out again, because that would ask the players twice.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const ExpUtils = require('../../../expUtils.js');
const { LEVEL } = require('../../constants.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { reportFault } = require('../../report.js');
const { DEBUG_FILE_NAME, createJsonAttachment } = require('../../awardFile.js');
const { calcSceneRewards } = require('./calc.js');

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
/// Compare a scene that has been closed, and post the result. Never throws: whatever goes wrong is posted in the debug channel.
/// Works in two steps: work out and compare the exp, then post it. If one breaks, the error post says which it was.
/// @client: The Discord client
/// @scene: The closed scene:
///     channel      the id of the channel it was in
///     start        the link to its first message
///     live         the live bot's characters, merged and with their multiplier
///     characters   a copy of the same characters from before they were merged. It is used up
///
async function shadowScene(client, scene)
{
	let step = 'score';
	try
	{
		const result = calcSceneRewards(consolidateData(scene.characters));
		const comparison = compareSceneRewards(scene.live, result);
		step = 'post';
		await postSceneComparison(client, scene, comparison, { live: scene.live, new: result });
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: scene.channel, step, data: scene });
	}
}

///
/// One of the live bot's characters, in the same terms as calcSceneRewards gives them. The exp and RPP are what it would pay on approval, before the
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
/// @live: The live bot's characters, merged and with their multiplier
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
/// Post the comparison. If something differs, both sides' data goes with it as a file.
/// @data: Both sides' characters, for that file
/// @note: Optionally, a line to add at the top
///
async function postSceneComparison(client, { channel, start }, { same, lines }, data, note = null)
{
	// Add lines while they fit. Those that differ come first, so they are the last to be left out
	let description = `<#${channel}> · [Scene start](${start})\n${note ? `${note}\n` : ''}`, shown = 0;
	while (shown < lines.length && description.length + lines[shown].length < MAX_COMPARISON_LENGTH)
		description += `\n${lines[shown++]}`;
	if (shown < lines.length)
		description += `\n…and ${lines.length - shown} more`;

	const debugChannel = await client.channels.fetch(config.debug.scene);
	await debugChannel.send({
		embeds: [{ title: `Scene shadow: ${same ? 'no differences' : 'different'}`, description }],
		files: same ? [] : [createJsonAttachment(data, DEBUG_FILE_NAME)],
		allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
	});
}

module.exports = { shadowScene, compareSceneRewards, postSceneComparison };
