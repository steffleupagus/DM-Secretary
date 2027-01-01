///
/// Makes the characters on a scene's exp log post from the award file, when it is approved and after each choice of who gets the exp of an NPC or a
/// Level 20 (assignExp.js). It changes nothing itself, and never reads the amounts on the post. The rest of the post comes from sendPlayerAwardLog in
/// funcsScene.js. Only if the award file was deleted, the post itself is changed (buildPaidLogPost). Also makes the characters for a rejected scene
/// (buildRejectedFields).
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { LEVEL, NOTE } = require('../../constants.js');
const { calcSceneExp } = require('../../rules/exp.js');
const time = require('../../time.js');
const { calcCappedExp } = require('./calc.js');
const { getReceiverName, isAutomatic, isWaiting, wentToCharacter } = require('./choices.js');

/// The fields below the characters start with one of these: the note, or the link to the scene
const FIELDS_BELOW = [NOTE.FIELD, 'Scene'];

/// Someone on the post who still waits, with the line about the automatic RPP (AUTOMATIC_LINE), which older posts don't have
const PENDING_REGEX = /`[^`]+ \(Pending\)`(\n-# - \*Automatically awards RPP on <t:\d+:f>\*)?/;
const AUTOMATIC_LINE = 'Automatically awards RPP on';

/// The button for choosing, as sendPlayerAwardLog in funcsScene.js makes it
const ASSIGN_ROW = { type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '👥' }, label: 'Assign XP', custom_id: 'scene.npc' }] };

///
/// The exp log post as it should be now.
/// @log: The post
/// @award: The approved scene
/// → { embeds, components } for editing the post. Everything that isn't a character stays
///
function buildSceneLogPost(log, award)
{
	const embed = log.embeds[0].toJSON();
	const deadline = Math.floor(time.getChoiceDeadline(award.loggedAt) / 1000);
	const characters = mergeByCharacter(award).map(character => buildCharacterField(character, deadline));
	const below = embed.fields.slice(embed.fields.findIndex(field => FIELDS_BELOW.includes(field.name)));
	return { embeds: [new EmbedBuilder({ ...embed, fields: [...characters, ...below] })], components: [ASSIGN_ROW] };
}

/// Whether someone is on the exp log post: not if they were skipped, or wrote too little
const isShown = ({ level, mult }) => level !== LEVEL.SKIP && mult > 0;

///
/// Everyone who gets something, with all exp for one character added up: their own and what was given to them. An entry that still waits, or became
/// RPP, stays apart under its own name, also if it is a Level 20 who was given other exp.
/// → [{ user, char, level, names, xp, rpp, isPending, isAuto, day }], in the order of the award
///     names       the names they were played as, those of who gave them exp included
///     rpp         the RPP that was paid. 0 or undefined for none. With exp, it is for what didn't fit under the daily cap, also
///                 of exp that was given to them
///     isPending   whether the player still has to choose
///     isAuto      whether the RPP was given because nobody chose in time
///     day         { total, cap }: the character's exp for the day and the most it can be, as it was when the last of their exp was counted
///
function mergeByCharacter({ participants })
{
	const merged = new Map();
	for (const p of participants)
	{
		if (!isShown(p))
			continue;
		const { user, char, level, xp, counted, at, isApart } = getReceiver(p);
		const day = counted ? calcCappedExp(level, calcSceneExp(level, counted.mult), counted.mult, counted.cap) : null;
		const key = `${isApart}:${user}:${char}`, known = merged.get(key);
		if (!known)
		{
			merged.set(key, { user, char, level, names: [...p.names], xp, rpp: p.reward.rpp.paid, isPending: level === LEVEL.NPC || isWaiting(p),
				isAuto: isAutomatic(p), day, at });
			continue;
		}
		known.names.push(...p.names);
		known.xp += xp;
		known.rpp = (known.rpp ?? 0) + (p.reward.rpp.paid ?? 0);
		// The exp that was counted last has the day's latest total, and the character's latest level
		if (at >= known.at)
			Object.assign(known, { level, day, at });
	}
	return [...merged.values()];
}

/// Who gets an entry's exp: the character it was given to, or else the one who earned it. counted is what calcCappedExp needs, or null without exp.
/// isApart says that it gives no exp to a character: it waits, or became RPP
function getReceiver(p)
{
	const { user, char, level, mult, cap, reward, reassign } = p;
	if (wentToCharacter(p))
		return { user, char: getReceiverName(p), level: reassign.level, xp: reassign.xp, counted: reassign, at: reassign.at, isApart: false };
	return { user, char, level, xp: reward.xp.applied ?? 0, counted: cap ? { mult, cap } : null, at: 0, isApart: level === LEVEL.NPC || reassign !== undefined };
}

/// One character's field: the RPP, that the player still has to choose, or else the exp, with the RPP for what was over the daily cap
/// @deadline: Until when the player can choose, in seconds
function buildCharacterField({ user, char, level, names, xp, rpp, isPending, isAuto, day }, deadline)
{
	const isNPC = level === LEVEL.NPC;
	const total = xp > 0 ? `[Cap: ||\`${day.total}\` / \`${day.cap}\`||]` : '';
	const pending = `\`${isNPC ? 'NPC' : `Level ${level}`} (Pending)\`\n-# - *${AUTOMATIC_LINE} <t:${deadline}:f>*\n`;
	const overCap = rpp > 0 ? `\n${config.emoji.rpp} \`${rpp}\` *for RP over the daily cap*` : '';
	const gain = day ? `\nGain: \`${xp}\`xp ${total}${overCap}` : rpp > 0 ? describeRpp(rpp, isAuto) : isPending ? pending : `\nGain: \`${xp}\`xp ${total}`;
	return { name: `${char} (${isNPC ? 'NPC' : level})`, value: `${describePlayedAs(char, names)}<@${user}> - ${gain}` };
}

/// The line with the names a character was played as, or nothing if that was only their own
const describePlayedAs = (char, names) => (names.length > 1 || names[0] !== char ? `*RP as \`${names.join('`,`')}\`*\n` : '');

/// The characters on the exp log post of a rejected scene. Nobody gets anything
function buildRejectedFields({ participants })
{
	return participants.filter(isShown).map(({ user, char, level, names }) =>
	{
		const isNPC = level === LEVEL.NPC;
		return { name: `${char} (${isNPC ? 'NPC' : level})`, value: `${describePlayedAs(char, names)}<@${user}> - ${isNPC ? '`NPC (Pending)`\n' : '\nGain: `0`xp '}` };
	});
}

/// The RPP that someone got, and whether that was because nobody chose in time
const describeRpp = (rpp, isAuto) => `${config.emoji.rpp} \`${rpp}\`\n${isAuto ? '-# - *Awarded Automatically*\n' : ''}`;

/// Whether a field of the post is the one of an NPC or Level 20 who still waits
const isPendingField = (field, { user, char }) =>
	field.name.startsWith(`${char} (`) && field.value.includes(`<@${user}>`) && PENDING_REGEX.test(field.value);

/// Whether the post says that an NPC or Level 20 still waits. @note: Theirs, from getExpiredWaitingNotes in capTracker.js
const showsAsPending = (log, note) => log.embeds[0].toJSON().fields.some(field => isPendingField(field, note));

/// Whether the post promises RPP to anyone who doesn't choose in time
const promisesRpp = (embed) => embed.fields.some(field => field.value.includes(AUTOMATIC_LINE));

///
/// The exp log post without the award file, once the RPP was paid: only the text of those who waited changes. The button goes, as there is nothing left to
/// choose, and no file to save it in.
/// @notes: The notes of who was paid
/// → { embeds, components } for editing the post
///
function buildPaidLogPost(log, notes)
{
	const embed = log.embeds[0].toJSON();
	const fields = embed.fields.map(field =>
	{
		const note = notes.find(n => isPendingField(field, n));
		return note ? { ...field, value: field.value.replace(PENDING_REGEX, describeRpp(note.rppDue, true).trimEnd()) } : field;
	});
	return { embeds: [new EmbedBuilder({ ...embed, fields })], components: [] };
}

module.exports = { buildSceneLogPost, buildRejectedFields, buildPaidLogPost, showsAsPending, promisesRpp };
