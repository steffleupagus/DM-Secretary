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
const { NOTE, ROLEPLAY, STATUS } = require('../../constants.js');
const { checkAward, createAward, createSceneCharacter } = require('../../record.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { placeIssues } = require('../../issues.js');
const { reportFault } = require('../../report.js');
const { createJsonAttachment } = require('../../awardFile.js');
const { calcSceneRewards } = require('./calc.js');
const { getReceiverName, wentToCharacter } = require('./choices.js');
const { compareSceneRewards, postSceneComparison } = require('./shadow.js');

/// The fields at the end of an approval post. Every other field is a character
const METADATA_FIELDS = ['Scene', 'Approval'];

/// The link at the end of a character's field (generateDMEmbed in funcsScene.js)
const DATA_LINK_REGEX = / \| \[Data\]\(.*\)$/;

/// The line under an NPC or Level 20 whose exp was given to someone before the scene was undone (placeAssigned)
const ASSIGNED_REGEX = /\nAssigned: .*$/;

/// The Note button (notes.js). Only a post with a file has it, because the note is kept there
const SCENE_NOTE_BUTTON = { ...NOTE.BUTTON, custom_id: 'scene.note' };

/// DEV only: the row under the usual buttons of a waiting post with a file. Day Back moves the scene's close time back a day, to try a late
/// approval. Unknown makes the player of an entry unknown, to try Change Player in Edit. Break breaks on purpose, to try the error report
const DEV_ROWS = config.DEV ? [{ type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '⏪' }, label: 'Day Back (DEV)', custom_id: 'scene.backdate' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '❓' }, label: 'Unknown (DEV)', custom_id: 'scene.unknown' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '💥' }, label: 'Break (DEV)', custom_id: 'scene.break' }] }] : [];

/// The first line of the debug channel's post when the two results differ
const MISMATCH_TEXT = 'The approval post has no award file, and works from its Data link.';

///
/// Make the award. Never throws: whatever goes wrong is posted in the debug channel, and the approval post then goes out without a file.
/// Works in two steps: work out the exp and compare it with the live bot's, then put everyone in an award. If one breaks, the error
/// post says which it was.
/// @client: The Discord client
/// @scene: The scene, as for shadowScene in shadow.js: { channel, start, live, characters }. characters is used up
/// @closing: How it was closed, see findSceneIssues
/// → the award, or null if there is none
///
async function createSceneAward(client, scene, closing)
{
	let step = 'score';
	try
	{
		const characters = mergeSceneCharacters(scene.characters);
		const result = calcSceneRewards(characters);
		const comparison = compareSceneRewards(scene.live, result);
		if (!comparison.same)
		{
			step = 'post';
			await postSceneComparison(client, scene, comparison, { live: scene.live, new: result }, MISMATCH_TEXT);
			return null;
		}

		step = 'characters';
		// A message link ends with the message's id
		const award = createAward({ type: 'scene', sources: [{ channel: scene.channel, start: scene.start.split('/').pop() }] });
		award.participants = buildSceneCharacters(characters, result);
		award.closure = { mode: closing.mode, by: closing.by };
		return checkAward(setIssues(award, findSceneIssues(award.participants, closing)));
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: scene.channel, step, data: scene });
		return null;
	}
}

///
/// What the DMs should know about how a scene was closed and who was in it. It is shown on the approval post (issues.js), and changes no exp.
/// @participants: The award's characters
/// @closing: { mode, by, isTruncated }
///   mode         'command' for /scene, 'menu' for the message menu, or 'archive' if the scene closed by itself
///   by           the id of whoever closed it. null if it closed by itself
///   isTruncated  true if there were too many messages to read them all
/// → a list of { code, data }. The codes are in ISSUE in constants.js
///
function findSceneIssues(participants, { mode, by, isTruncated })
{
	const issues = [];
	// Staff closing it from the message menu is nothing unusual, so that is only a note, further down
	if (mode === 'command' && !participants.some(p => p.user === by))
		issues.push({ code: 'CLOSE.UNINVOLVED', data: { user: by } });
	if (isTruncated)
		issues.push({ code: 'SOURCE.TRUNCATED', data: { parts: ['RP'] } });
	// Everyone on the post counts, also who is skipped. An unknown player counts as another one
	if (new Set(participants.map(p => p.user)).size === 1)
		issues.push({ code: 'PART.SOLO', data: {} });
	issues.push(...findLowRp(participants));
	if (mode === 'menu')
		issues.push({ code: 'CLOSE.FORCED', data: { user: by } });
	return issues;
}

/// An issue for each character who wrote too little to earn anything. The post shows them as Skip, the same as who was left out on purpose
function findLowRp(participants)
{
	return participants.filter(p => p.mult === 0).map(({ user, char }) => ({ code: 'RP.INSUFFICIENT', data: { user, char } }));
}

///
/// Work out again who wrote too little, after an edit: merging, splitting or renaming characters changes that. The other issues are about the closing,
/// so they stay. A scene that was closed before issues were kept has no closure, and gets none.
/// @award: The edited award. It isn't changed. → a copy with the new list
///
function updateLowRp(award)
{
	if (!award.closure)
		return award;
	const others = (award.issues ?? []).filter(({ code }) => code !== 'RP.INSUFFICIENT');
	return setIssues({ ...award }, [...others, ...findLowRp(award.participants)]);
}

/// Give an award its list of issues. An award without any has no list. → the same award
function setIssues(award, issues)
{
	delete award.issues;
	if (issues.length > 0)
		award.issues = issues;
	return award;
}

///
/// Merge the characters that are the same, and note what was written under each of their names (parts), because the merged roleplay is added up.
/// Used when a scene is closed, and by Edit.
/// @characters: As for consolidateData in participants/roleplay.js, which uses them up. One that was merged before has its parts already
/// → the merged characters, each with parts: [{ names, rp }], in the order of its names. names is one name. It is several for a character that was merged
///   before parts were kept: those can't be told apart any more
///
function mergeSceneCharacters(characters)
{
	// Noted first, because merging changes the characters
	const sources = characters.map(({ user, char, name, rp, daily, parts }) => ({ user, char,
		parts: parts ?? [{ names: name.split(ROLEPLAY.NAME_SEPARATOR), rp: { posts: rp.posts, length: rp.length, dates: [...daily] } }] }));
	return consolidateData(characters).map(merged => ({ ...merged,
		parts: sources.filter(({ user, char }) => user === merged.user && char === merged.char).flatMap(source => source.parts) }));
}

/// Everyone for the award. @characters: The merged characters, from mergeSceneCharacters. @result: What calcSceneRewards gives for them, in the same order
function buildSceneCharacters(characters, result)
{
	return characters.map((character, i) => buildSceneCharacter(character, result[i]));
}

/// One character for the award: who they are and what they wrote from the live bot, and what that earns from calcSceneRewards
function buildSceneCharacter({ name, rp, daily, parts }, { user, char, level, mult, xp, rpp })
{
	const p = createSceneCharacter({ user, char, level, names: name.split(ROLEPLAY.NAME_SEPARATOR),
		rp: { posts: rp.posts, length: rp.length, days: rp.days, dates: daily } });
	// Someone with one part has the same in rp already
	if (parts.length > 1)
		p.parts = parts;
	p.mult = mult;
	p.reward.xp.calc = xp;
	p.reward.rpp.calc = rpp;
	return p;
}

/// The scene from its award: a list of its characters, in the shape that the live bot's code works with, the same as in the post's Data links
function getSceneFromAward(award)
{
	return award.participants.map(({ user, char, names, level, rp: { posts, length, dates }, mult, reward }) => ({
		name: names.join(ROLEPLAY.NAME_SEPARATOR), char, user, level, rp: { length, posts, days: dates.length }, daily: [...dates], xp: mult,
		// Only an NPC that gets RPP has it. Without it, an NPC waits for the player's choice
		...(reward.rpp.calc > 0 ? { rpp: reward.rpp.calc } : {}),
	}));
}

///
/// Give each approval post its own award file. A long scene needs more than one post, and DMs decide each on its own, so a file has only
/// the characters on its post. What is about the whole scene, such as a warning on how it was closed, is on every post.
/// These posts don't need the Data links, and get the Note button, and in DEV a second row of buttons.
/// @posts: The posts without files: { content, embeds: [one], components: [the row of buttons] }. They aren't changed
/// @award: The award for the whole scene, from createSceneAward
/// → for each post { post, award }: the post to send with its file, and the award in it
///
function attachAwardFiles(posts, award)
{
	let next = 0;
	return posts.map(({ embeds: [embed], components: [buttons], ...rest }) =>
	{
		// The characters are on the posts in the same order as in the award
		const { fields = [], ...page } = embed.toJSON();
		const count = fields.filter(field => !METADATA_FIELDS.includes(field.name)).length;
		const participants = award.participants.slice(next, next + count);
		next += count;
		const isOwn = ({ data }) => !data.char || participants.some(({ user, char }) => user === data.user && char === data.char);
		const own = setIssues({ ...award, participants }, (award.issues ?? []).filter(isOwn));

		// Note goes right after Edit, so that Travel, if the scene has it, stays last
		const row = buttons.toJSON();
		const afterEdit = row.components.findIndex(button => button.custom_id === 'scene.edit') + 1;
		const components = [{ ...row, components: row.components.toSpliced(afterEdit, 0, SCENE_NOTE_BUTTON) }, ...DEV_ROWS];
		// Without the links there is room for the issues
		const shown = placeIssues(new EmbedBuilder({ ...page, fields: removeDataLinks(fields) }), own);
		return { award: own, post: { ...rest, embeds: [shown], components, files: [createJsonAttachment(own)] } };
	});
}

/// An approval post's fields without the Data links that a post without a file works from
function removeDataLinks(fields)
{
	return fields.map(field => ({ ...field, value: field.value.replace(DATA_LINK_REGEX, '') }));
}

///
/// Show under each NPC and Level 20 on an approval post who gets the exp when the scene is approved again: what was chosen before an Undo (choices.js).
/// A Level 20 who keeps it has their own name there. Only while the scene waits, because after that the exp log post shows it, and Staff can change it there.
/// @embed: The post's embed, whose first fields are the award's characters, in the same order. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeAssigned(embed, { status, participants })
{
	const fields = embed.toJSON().fields.map((field, i) =>
	{
		if (i >= participants.length)
			return field;
		const p = participants[i], value = field.value.replace(ASSIGNED_REGEX, '');
		if (status !== STATUS.PENDING || !p.reassign)
			return { ...field, value };
		const receiver = wentToCharacter(p) ? `${getReceiverName(p)} (${p.reassign.level})` : 'RPP';
		return { ...field, value: `${value}\nAssigned: \`${receiver}\`` };
	});
	return new EmbedBuilder({ ...embed.toJSON(), fields });
}

module.exports = { DEV_ROWS, SCENE_NOTE_BUTTON, attachAwardFiles, createSceneAward, placeAssigned, removeDataLinks, getSceneFromAward, mergeSceneCharacters, buildSceneCharacters, updateLowRp };
