///
/// Makes the award for a scene that is being closed, and puts it in a file on the DMs' approval posts. Used by funcsScene.js, for
/// /scene and for auto-closing, when config.FEATURES.AWARDS.SCENE is "on".
///
/// Who played whom is taken over from the live bot, which has asked the players by then. The buttons work from the file (approval.js, edit.js,
/// and handleNPC in funcsScene.js). They must give what the post says, so there is no file if the new code gets another result.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { NOTE } = require('../../constants.js');
const { checkAward, createAward, createSceneCharacter } = require('../../record.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { reportFault } = require('../../report.js');
const { toFile } = require('../../store.js');
const { calculate } = require('./calc.js');
const { compare, post } = require('./shadow.js');

/// The invisible character that consolidateData puts between the names of a merged character
const NAME_SEPARATOR = '\u200B';

/// The fields at the end of an approval post. Every other field is a character
const END_FIELDS = ['Scene', 'Approval'];

/// The link at the end of a character's field (generateDMEmbed in funcsScene.js)
const DATA_LINK = / \| \[Data\]\(.*\)$/;

/// The Note button (notes.js). Only a post with a file has it, because the note is kept there
const NOTE_BUTTON = { ...NOTE.BUTTON, custom_id: 'scene.note' };

/// DEV only: the row under the usual buttons of a waiting post with a file. Day Back moves the scene's close time back a day, to try a late
/// approval, and Break breaks on purpose, to try the error report
const DEV_ROWS = config.DEV ? [{ type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '⏪' }, label: 'Day Back (DEV)', custom_id: 'scene.backdate' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '💥' }, label: 'Break (DEV)', custom_id: 'scene.break' }] }] : [];

/// The first line of the debug channel's post when the two results differ
const NO_FILE = 'The approval post has no award file, and works from its Data link.';

///
/// Make the award. Never throws: whatever goes wrong is posted in the debug channel, and the approval post then goes out without a file.
/// Works in two steps: work out the exp and compare it with the live bot's, then put everyone in an award. If one breaks, the error
/// post says which it was.
/// @client: The Discord client
/// @scene: The scene, as for shadowScene in shadow.js: { channel, start, live, characters }. characters is used up
/// → the award, or null if there is none
///
async function awardScene(client, scene)
{
	let step = 'score';
	try
	{
		const characters = consolidateData(scene.characters);
		const result = calculate(characters);
		const comparison = compare(scene.live, result);
		if (!comparison.same)
		{
			step = 'post';
			await post(client, scene, comparison, { live: scene.live, new: result }, NO_FILE);
			return null;
		}

		step = 'characters';
		// A message link ends with the message's id
		const award = createAward({ type: 'scene', sources: [{ channel: scene.channel, start: scene.start.split('/').pop() }] });
		award.participants = toParticipants(characters, result);
		return checkAward(award);
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: scene.channel, step, data: scene });
		return null;
	}
}

/// Everyone for the award. @characters: The merged characters. @result: What calculate gives for them, in the same order
function toParticipants(characters, result)
{
	return characters.map((character, i) => toParticipant(character, result[i]));
}

/// One character for the award: who they are and what they wrote from the live bot, and what that earns from calculate
function toParticipant({ name, rp, daily }, { user, char, level, mult, xp, rpp })
{
	const p = createSceneCharacter({ user, char, level, names: name.split(NAME_SEPARATOR),
		rp: { posts: rp.posts, length: rp.length, days: rp.days, dates: daily } });
	p.mult = mult;
	p.reward.xp.calc = xp;
	p.reward.rpp.calc = rpp;
	return p;
}

/// The award's characters in the shape that the live bot's code works with, the same as in the post's Data links
function toLiveData(award)
{
	return award.participants.map(({ user, char, names, level, rp: { posts, length, days, dates }, mult, reward }) => ({
		name: names.join(NAME_SEPARATOR), char, user, level, rp: { length, posts, days }, daily: [...dates], xp: mult,
		// Only an NPC that gets RPP has it. Without it, an NPC waits for the player's choice
		...(reward.rpp.calc > 0 ? { rpp: reward.rpp.calc } : {}),
	}));
}

///
/// Give each approval post its own award file. A long scene needs more than one post, and DMs decide each on its own, so a file has only
/// the characters on its post. These posts don't need the Data links, and get the Note button, and in DEV a second row of buttons.
/// @posts: The posts without files: { content, embeds: [one], components: [the row of buttons] }. They aren't changed
/// @award: The award for the whole scene, from awardScene
/// → for each post { post, award }: the post to send with its file, and the award in it
///
function addFiles(posts, award)
{
	let next = 0;
	return posts.map(({ embeds: [embed], components: [buttons], ...rest }) =>
	{
		// The characters are on the posts in the same order as in the award
		const { fields = [], ...page } = embed.toJSON();
		const count = fields.filter(field => !END_FIELDS.includes(field.name)).length;
		const own = { ...award, participants: award.participants.slice(next, next + count) };
		next += count;

		// Note goes right after Edit, so that Travel, if the scene has it, stays last
		const row = buttons.toJSON();
		const afterEdit = row.components.findIndex(button => button.custom_id === 'scene.edit') + 1;
		const components = [{ ...row, components: row.components.toSpliced(afterEdit, 0, NOTE_BUTTON) }, ...DEV_ROWS];
		return { award: own, post: { ...rest, embeds: [new EmbedBuilder({ ...page, fields: dropLinks(fields) })], components, files: [toFile(own)] } };
	});
}

/// An approval post's fields without the Data links that a post without a file works from
function dropLinks(fields)
{
	return fields.map(field => ({ ...field, value: field.value.replace(DATA_LINK, '') }));
}

module.exports = { DEV_ROWS, NOTE_BUTTON, addFiles, awardScene, dropLinks, toLiveData, toParticipants };
