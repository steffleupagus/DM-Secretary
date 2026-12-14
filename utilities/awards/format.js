///
/// How single things are written in messages: names, headings, mults, times and links. Pure text, shared by the views, the
/// menus and the reports. Whole embeds are in render.js and details.js; fitting text into them is in layout.js.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { TYPE, LIMIT } = require('./constants.js');
const { clip } = require('./layout.js');

/// Link to a channel or message. Built when needed, never stored: the award keeps only ids (§5).
function link(channelId, messageId = null)
{
	return `https://discord.com/channels/${config.GUILDID}/${channelId}${messageId ? `/${messageId}` : ''}`;
}

/// A time (ms) as Discord shows it: date and time, in each reader's own time zone
function timeText(ms)
{
	// Discord's format takes seconds
	return `<t:${Math.floor(ms / 1000)}:f>`;
}

/// Text in code formatting. A ` inside it would end the formatting early.
function codeText(text)
{
	return `\`${text.replaceAll('`', '\'')}\``;
}

/// An entry's character name. An NPC may have none.
function nameOf({ char })
{
	return char ?? 'Unnamed';
}

/// Heading for a participant: "Aria (10)", "Innkeeper (NPC)" or "Bram (no level)".
/// Duels put the result first, "👑 Win: Aria (10)" / "💀 Loss: Bram (6)", unless it isn't decided yet (win is null).
function headingOf(award, p)
{
	const result = award.type !== TYPE.DUEL || p.win === null ? ''
		: p.win ? `${config.emoji.crown} Win: ` : `${config.emoji.skull} Loss: `;
	return clip(`${result}${nameOf(p)} (${p.npc ? 'NPC' : p.level || 'no level'})`, LIMIT.NAME);
}

/// A mult as text: "0.837x". At most 3 decimals, for reading only: the award keeps the exact mult, because duel exp is
/// worked out from it and a rounded one would change the amount.
function multText(mult)
{
	return `${Math.round(mult * 1000) / 1000}x`;
}

module.exports = { link, timeText, codeText, nameOf, headingOf, multText };
