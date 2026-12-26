///
/// Makes the characters on a scene's exp log post again from the award file, after a player chose what happens to an NPC's exp (assignNPC.js).
/// It changes nothing itself, and never reads the amounts on the post. The post looks the same as the one that approving sends, which is still made by
/// generatePlayerXPField in funcsScene.js.
///
const { ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { LEVEL, NOTE } = require('../../constants.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcCappedExp } = require('./calc.js');

/// The fields below the characters start with one of these: the note, or the link to the scene
const FIELDS_BELOW = [NOTE.FIELD, 'Scene'];

/// The button for choosing, as sendPlayerAwardLog in funcsScene.js makes it
const ASSIGN_ROW = { type: ComponentType.ActionRow, components: [
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '👥' }, label: 'Assign NPC XP', custom_id: 'scene.npc' }] };

///
/// The exp log post as it should be now.
/// @log: The post
/// @award: The approved scene
/// → { embeds, components } for editing the post. Everything that isn't a character stays
///
function buildSceneLogPost(log, award)
{
	const embed = log.embeds[0].toJSON();
	const below = embed.fields.slice(embed.fields.findIndex(field => FIELDS_BELOW.includes(field.name)));
	return { embeds: [new EmbedBuilder({ ...embed, fields: [...mergeByCharacter(award).map(buildCharacterField), ...below] })], components: [ASSIGN_ROW] };
}

///
/// Everyone who gets something, with the exp of NPCs added to the character it was given to.
/// → [{ user, char, level, names, xp, rpp, day }], in the order of the award
///     names   the names they were played as, those of their NPCs included
///     rpp     the RPP that was paid, or undefined
///     day     { total, cap }: the character's exp for the day and the most it can be, as it was when the last of their exp was counted
///
function mergeByCharacter({ participants })
{
	const merged = new Map();
	for (const p of participants)
	{
		// Skipped, or wrote too little
		if (p.level === LEVEL.SKIP || p.mult <= 0)
			continue;
		const { user, char, level, xp, counted, at } = getReceiver(p);
		const day = counted ? calcCappedExp(level, calcSceneExp(level, counted.mult), counted.mult, counted.cap) : null;
		// An NPC can have the same name as one of the player's characters, but is never merged with it
		const key = `${level > LEVEL.NPC}:${user}:${char}`, known = merged.get(key);
		if (!known)
		{
			merged.set(key, { user, char, level, names: [...p.names], xp, rpp: p.reward.rpp.paid, day, at });
			continue;
		}
		known.names.push(...p.names);
		known.xp += xp;
		// The exp that was counted last has the day's latest total, and the character's latest level
		if (at >= known.at)
			Object.assign(known, { level, day, at });
	}
	return [...merged.values()];
}

/// Who gets an entry's exp: the character it was given to, or else the one who earned it. counted is what calcCappedExp needs, or null without exp
function getReceiver({ user, char, level, mult, cap, reward, reassign })
{
	if (reassign?.toLevel > LEVEL.NPC)
		return { user, char: reassign.to, level: reassign.toLevel, xp: reassign.xp, counted: reassign, at: reassign.at };
	return { user, char, level, xp: reward.xp.applied ?? 0, counted: cap ? { mult, cap } : null, at: 0 };
}

/// One character's field, with the same text as generatePlayerXPField in funcsScene.js gives
function buildCharacterField({ user, char, level, names, xp, rpp, day })
{
	const isNPC = level === LEVEL.NPC;
	const playedAs = names.length > 1 || names[0] !== char ? `*RP as \`${names.join('`,`')}\`*\n` : '';
	const total = xp > 0 ? `[Cap: ||\`${day.total}\` / \`${day.cap}\`||]` : '';
	const gain = isNPC ? (rpp > 0 ? `${config.emoji.rpp} \`${rpp}\`\n` : '`NPC (Pending)`\n') : `\nGain: \`${xp}\`xp ${total}`;
	return { name: `${char} (${isNPC ? 'NPC' : level})`, value: `${playedAs}<@${user}> - ${gain}` };
}

module.exports = { buildSceneLogPost };
