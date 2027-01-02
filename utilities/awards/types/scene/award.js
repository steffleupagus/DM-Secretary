///
/// Makes the award for a scene that is being closed, and puts it in a file on the DMs' approval posts. Used by funcsScene.js, for
/// /scene and for auto-closing.
///
/// Who played whom is taken over from funcsScene.js, which has asked the players by then. The buttons work from the file (approval.js, edit.js and
/// assignExp.js). They must give what the post says, so there is no award if the two differ.
///
const { ButtonStyle, ComponentType, EmbedBuilder, RESTJSONErrorCodes } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const Utils = require('../../../utilFuncs.js');
const { LEVEL, NOTE, ROLEPLAY, STATUS } = require('../../constants.js');
const { checkAward, createAward, createSceneCharacter } = require('../../record.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { placeIssues } = require('../../issues.js');
const { reportFault } = require('../../report.js');
const { createJsonAttachment } = require('../../awardFile.js');
const { calcSceneRewards } = require('./calc.js');
const { getReceiverName, wentToCharacter } = require('./choices.js');
const { compareSceneRewards, postSceneComparison } = require('./awardCheck.js');

/// The fields at the end of an approval post. Every other field is a character
const METADATA_FIELDS = ['Scene', 'Approval'];

/// The line under an NPC or Level 20 whose exp was given to someone before the scene was undone (placeAssigned)
const ASSIGNED_REGEX = /\nAssigned: .*$/;

/// Who may play an NPC: players with any of these roles
const NPC_ROLES = [...config.role.npcRoles, ...config.role.legacyRoles];

/// The issues that an edit can change (updateIssues). MEMBER needs the player looked up on the server (findMemberIssues), and CHARACTER doesn't
/// (findCharacterIssues)
const EDITABLE_ISSUES = { MEMBER: ['PART.NOT_IN_SERVER', 'PART.NO_NPC_ROLE'], CHARACTER: ['PART.UNKNOWN_USER', 'PART.LOW_MATCH', 'PART.PARTIAL_MATCH', 'RP.INSUFFICIENT'] };

/// The Note button (notes.js). Only a post with a file has it, because the note is kept there
const SCENE_NOTE_BUTTON = { ...NOTE.BUTTON, custom_id: 'scene.note' };

/// DEV only: the row under the usual buttons of a waiting post with a file. Day Back moves the scene's close time back a day, to try a late
/// approval. Unknown makes the player of an entry unknown, to try Change Player in Edit. Break breaks on purpose, to try the error report
const DEV_ROWS = config.DEV ? [{ type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '⏪' }, label: 'Day Back (DEV)', custom_id: 'scene.backdate' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '❓' }, label: 'Unknown (DEV)', custom_id: 'scene.unknown' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '💥' }, label: 'Break (DEV)', custom_id: 'scene.break' }] }] : [];

/// The line at the top of the debug channel's post when the two results differ
const MISMATCH_TEXT = 'The scene stays open, because its award would say something else than the approval post.';

///
/// Make the award. Never throws: whatever goes wrong is posted in the debug channel, and the scene then stays open.
/// Works in three steps: work out the exp and compare it with what the approval post will say, put everyone in an award, then find what the DMs should know. If one
/// breaks, the error post says which it was.
/// @client: The Discord client
/// @guild: The server, to see who left it and who may play an NPC
/// @scene: The scene that is being closed:
///     sources      the channels it was in: [{ channel, start }], each with its id and the link to its first message there. More than one if they are paired
///     live         the characters as the approval post shows them, merged and with their multiplier
///     characters   a copy of the same characters from before they were merged. It is used up
/// @closing: How it was closed, see findSceneIssues
/// → the award, or null if there is none
///
async function createSceneAward(client, guild, scene, closing)
{
	let step = 'score';
	const [first] = scene.sources;
	try
	{
		// Noted first, because merging puts several names together
		const guesses = scene.characters.filter(one => one.isGuess || one.isPartial).map(({ user, name, char, isOnly, isPartial, other }) =>
			({ user, name, char, ...(isOnly ? { isOnly } : {}), ...(isPartial ? { isPartial } : {}), ...(other ? { other } : {}) }));
		const characters = mergeSceneCharacters(scene.characters);
		const result = calcSceneRewards(characters);
		const comparison = compareSceneRewards(scene.live, result);
		if (!comparison.same)
		{
			step = 'post';
			await postSceneComparison(client, first, comparison.lines, { live: scene.live, new: result }, MISMATCH_TEXT);
			return null;
		}

		step = 'characters';
		// A message link ends with the message's id
		const award = createAward({ type: 'scene', sources: scene.sources.map(({ channel, start }) => ({ channel, start: start.split('/').pop() })) });
		award.participants = buildSceneCharacters(characters, result);
		award.closure = { mode: closing.mode, by: closing.by, ...(guesses.length > 0 ? { guesses } : {}) };
		step = 'issues';
		const { participants } = award;
		// An edit may show that an unknown player is the one that is known (updateIssues)
		if (countKnownPlayers(participants) <= 1)
			award.closure.mayBeSolo = true;
		return checkAward(setIssues(award, [...findSceneIssues(award, closing), ...await findMemberIssues(guild, participants), ...findCharacterIssues(award)]));
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: first.channel, step, data: scene });
		return null;
	}
}

///
/// What the DMs should know about how a scene was closed. It is shown on the approval post (issues.js), and changes no exp. What is about one
/// character is in findMemberIssues and findCharacterIssues.
/// @award: The award, of which only the characters and sources are read
/// @closing: { mode, by, isTruncated, isPairMissing }
///   mode         'command' for /scene, 'menu' for the message menu, or 'archive' if the scene closed by itself
///   by           the id of whoever closed it. null if it closed by itself
///   isTruncated  true if there were too many messages to read them all
///   isPairMissing  true if the channel is paired, but the other one couldn't be read
/// → a list of { code, data }. The codes are in ISSUE in constants.js
///
function findSceneIssues({ participants, sources }, { mode, by, isTruncated, isPairMissing = false })
{
	const issues = [];
	if (mode === 'archive')
		issues.push({ code: 'CLOSE.AUTO', data: {} });
	// Staff closing it from the message menu is nothing unusual, so that is only a note, further down
	if (mode === 'command' && !participants.some(p => p.user === by))
		issues.push({ code: 'CLOSE.UNINVOLVED', data: { user: by } });
	if (isTruncated)
		issues.push({ code: 'SOURCE.TRUNCATED', data: { parts: ['RP'] } });
	if (isPairMissing)
		issues.push({ code: 'SOURCE.PAIR_MISSING', data: {} });
	if (sources.length > 1)
		issues.push({ code: 'SOURCE.SPLIT', data: { count: sources.length } });
	if (hasOnePlayer(participants))
		issues.push({ code: 'PART.SOLO', data: {} });
	if (mode === 'menu')
		issues.push({ code: 'CLOSE.FORCED', data: { user: by } });
	return issues;
}

/// Whether only one player took part, with however many characters. Everyone counts, also who is skipped. An unknown player counts as another one
const hasOnePlayer = (participants) => new Set(participants.map(p => p.user)).size === 1;

/// How many players took part that the bot knows
const countKnownPlayers = (participants) => new Set(participants.map(p => p.user).filter(user => user !== ROLEPLAY.UNKNOWN_PLAYER)).size;

/// Whether a scene can't be approved, because nobody earns anything by playing alone. It goes by the warning, not by who is on the post: a long scene has several
/// posts, and one of them can have just one of its players
const isSoloScene = ({ issues = [] }) => issues.some(({ code }) => code === 'PART.SOLO');

/// The same issue for each of some characters, with whose character it is in data
const listIssues = (code, characters) => characters.map(({ user, char }) => ({ code, data: { user, char } }));

///
/// What the DMs should know about each character that is clear from the award itself. → a list of { code, data }
/// The award's closure.guesses has the names that nobody picked a character for: [{ user, name, char }], with the char that the bot chose, or the name itself for an
/// NPC, and isOnly: true if the player had only one character. With isPartial: true, nobody was asked, because the name has the same words as the character's. other is another character it could have been. It never changes. The note is only there while that name is still that character, so an edit takes it away, and Reset brings it back.
///
function findCharacterIssues({ participants, closure })
{
	const getAll = (p) => (closure.guesses ?? []).filter(({ user, name, char }) => user === p.user && char === p.char && p.names.includes(name));
	// A character can have both kinds, under different names
	const getGuesses = (p) => getAll(p).filter(({ isPartial }) => !isPartial), getPartials = (p) => getAll(p).filter(({ isPartial }) => isPartial);
	// What the note says: that it is the only character, or which names weren't clear. For an NPC, nothing more
	const describe = (p) =>
	{
		if (p.level === LEVEL.NPC)
			return {};
		const own = getGuesses(p), others = own.map(({ other }) => other ?? null);
		return own.some(({ isOnly }) => isOnly) ? { isOnly: true } : { names: own.map(({ name }) => name), ...(others.some(Boolean) ? { others } : {}) };
	};
	const guessed = participants.filter(p => p.level !== LEVEL.SKIP && getGuesses(p).length > 0);
	const partial = participants.filter(p => p.level !== LEVEL.SKIP && getPartials(p).length > 0);
	return [
		...listIssues('PART.UNKNOWN_USER', participants.filter(({ user }) => user === ROLEPLAY.UNKNOWN_PLAYER)),
		...guessed.map(p => ({ code: 'PART.LOW_MATCH', data: { user: p.user, char: p.char, ...describe(p) } })),
		...partial.map(p => ({ code: 'PART.PARTIAL_MATCH', data: { user: p.user, char: p.char, names: getPartials(p).map(({ name }) => name) } })),
		// Who wrote too little to earn anything. The post shows them as Skip, the same as who was left out on purpose
		...listIssues('RP.INSUFFICIENT', participants.filter(p => p.mult === 0)),
	];
}

///
/// What the DMs should know about each character's player, who is looked up on the server: whether they left, and whether they may play an NPC.
/// → a list of { code, data }
///
async function findMemberIssues(guild, participants)
{
	const members = await findMembers(guild, participants.map(({ user }) => user).filter(user => user !== ROLEPLAY.UNKNOWN_PLAYER));
	// Without the roles, nobody knows whether they have the right one, so there is no warning
	const lacksNpcRole = ({ user }) => Boolean(members.get(user)) && !Utils.hasAnyRole(members.get(user), NPC_ROLES);
	return [
		...listIssues('PART.NOT_IN_SERVER', participants.filter(({ user }) => members.get(user) === null)),
		...listIssues('PART.NO_NPC_ROLE', participants.filter(p => p.level === LEVEL.NPC && lacksNpcRole(p))),
	];
}

///
/// Look up players on the server. Never throws.
/// @users: The players' ids. One can be there twice
/// → a Map from each id to the member, or to null if they aren't on the server. Someone who couldn't be looked up, as when Discord doesn't answer, isn't in it
///
async function findMembers(guild, users)
{
	const found = new Map();
	for (const user of new Set(users))
	{
		try
		{
			found.set(user, await guild.members.fetch(user));
		}
		catch (error)
		{
			// The second is for an account that was deleted
			if ([RESTJSONErrorCodes.UnknownMember, RESTJSONErrorCodes.UnknownUser].includes(error?.code))
				found.set(user, null);
			else
				console.error(`${user} can't be looked up:`, error);
		}
	}
	return found;
}

///
/// Work out the issues about each character again, after an edit: merging, splitting and changing characters or players changes them. Only the players
/// whose entries changed are looked up, so an edit never changes what is said about the others. The issues about the closing stay too. A scene that was
/// closed before issues were kept has no closure, and gets none.
/// "Only one participant" goes once there are two. It comes, or comes back, if an edit leaves one player: after Reset, or when an unknown player turns out to be the
/// same person. That only goes for a scene that was closed with one known player at most (closure.mayBeSolo), because of scenes with several posts (isSoloScene).
/// @guild: The server, to look up the players
/// @before: The award's characters before the edit
/// @award: The edited award. It isn't changed. → a copy with the new list
///
async function updateIssues(guild, before, award)
{
	if (!award.closure)
		return award;
	const { participants } = award;
	// A scene that was closed before the file noted this can still have the warning
	const mayBeSolo = award.closure.mayBeSolo || isSoloScene(award);
	// Everything of one player, as a text to compare. The order doesn't matter
	const describe = (list, player) => JSON.stringify(list.filter(({ user }) => user === player).map(({ char, level, names }) => JSON.stringify([char, level, names])).sort());
	const isChanged = ({ user }) => describe(before, user) !== describe(participants, user);
	// Nobody is left out: a player who has no entry any more was in it before, so they changed
	const kept = (award.issues ?? []).filter(({ code, data }) =>
		code !== 'PART.SOLO' && !EDITABLE_ISSUES.CHARACTER.includes(code) && !(EDITABLE_ISSUES.MEMBER.includes(code) && isChanged(data)));
	const solo = mayBeSolo && hasOnePlayer(participants) ? [{ code: 'PART.SOLO', data: {} }] : [];
	const edited = { ...award, closure: { ...award.closure, ...(mayBeSolo ? { mayBeSolo } : {}) } };
	return setIssues(edited, [...kept, ...solo, ...await findMemberIssues(guild, participants.filter(isChanged)), ...findCharacterIssues(award)]);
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

/// One character for the award: who they are and what they wrote, and what that earns from calcSceneRewards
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

/// The scene from its award: a list of its characters, in the shape that funcsScene.js and consolidateData in participants/roleplay.js work with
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
/// They also get the warnings, the Note button, and in DEV a second row of buttons. Approve is greyed out if there was only one player.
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
		const allButtons = row.components.toSpliced(afterEdit, 0, SCENE_NOTE_BUTTON)
			.map(button => (button.custom_id === 'scene.approve' ? { ...button, disabled: isSoloScene(own) } : button));
		const components = [{ ...row, components: allButtons }, ...DEV_ROWS];
		const shown = placeIssues(new EmbedBuilder({ ...page, fields }), own);
		return { award: own, post: { ...rest, embeds: [shown], components, files: [createJsonAttachment(own)] } };
	});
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

module.exports = { DEV_ROWS, SCENE_NOTE_BUTTON, attachAwardFiles, createSceneAward, findCharacterIssues, isSoloScene, placeAssigned, getSceneFromAward, mergeSceneCharacters, buildSceneCharacters, updateIssues };
