///
/// Shows an award's issues on the DMs' approval post: the warnings and notes about how the session was closed and who was in it.
/// An issue in the award file is only { code, data }. What each code says is in ISSUE in constants.js.
///   placeIssues          puts them on a post, and turns it orange if one is a warning. Used by funcsDuel.js and edit.js, and for scenes by award.js
///                        and edit.js in types/scene
///   removeNotesField     takes the notes' field out again, for a post that is written again (edit.js)
/// Which issues there are is worked out when the session is closed (findDuelIssues and findSceneIssues in the award.js of each type). Nothing here stops a DM from approving.
///
const { EmbedBuilder } = require('discord.js');
const { ISSUE, ISSUE_STYLE } = require('./constants.js');

///
/// Put an award's issues on its approval post: the warnings at the top of the description, the notes in a field right below the
/// characters, and what is about one character inside that character's field.
/// @embed: The post. Its first fields are the characters, a duel's winner first, and none has an issue on it yet. The description may have the
///   warnings already, as after Edit: they are about the closing, so they never change. The embed itself isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeIssues(embed, award)
{
	const json = embed.toJSON();
	// A code that this version of the bot doesn't have, from a newer one that was reverted, is left out
	const issues = (award.issues ?? []).map(({ code, data }) => ({ type: findType(code), data })).filter(({ type }) => type);
	// In the order of the fields. A duel's award has them in the order of the initiative, and a scene's in the order of the post
	const characters = award.type === 'duel' ? award.participants.toSorted((a, b) => Number(b.win) - Number(a.win)) : award.participants;

	// What is about one character goes in their field: behind the line it is about, such as the RP, or else below the rest
	const { ITEM, PERSONAL } = ISSUE_STYLE;
	const getPersonalText = ({ type, data }) => `${type.isWarning ? PERSONAL.WARNING : PERSONAL.NOTE}${type.text(data)}`;
	const characterFields = json.fields.slice(0, characters.length).map((field, i) =>
	{
		const own = issues.filter(({ type, data }) => type.isPersonal && data.user === characters[i].user && data.char === characters[i].char);
		const lines = field.value.split('\n');
		for (const issue of own)
		{
			const at = lines.findIndex(line => issue.type.lines?.some(start => line.startsWith(start)));
			if (at >= 0)
				lines[at] += ` ${getPersonalText(issue)}`;
			else
				lines.push(getPersonalText(issue));
		}
		return { ...field, value: lines.join('\n') };
	});
	// Everything else is in one of two lists. The notes have no field if there are none
	const getList = (isWarning) => issues.filter(({ type }) => !type.isPersonal && type.isWarning === isWarning)
		.map(({ type, data }) => `${ITEM}${type.text(data)}`);
	const warnings = getList(true), notes = getList(false);

	const fields = [...characterFields, ...(notes.length > 0 ? [{ name: ISSUE_STYLE.NOTE_FIELD, value: notes.join('\n') }] : []),
		...json.fields.slice(characters.length)];
	// The warnings come first in the description, so that the "Manually updated" line and the spacer stay below them
	const text = json.description ?? '';
	const isMissing = warnings.length > 0 && !text.includes(ISSUE_STYLE.WARNING_TITLE);
	const description = isMissing ? [ISSUE_STYLE.WARNING_TITLE, ...warnings, text].join('\n') : text;
	const color = issues.some(({ type }) => type.isWarning) ? { color: ISSUE_STYLE.WARNING_COLOR } : {};
	return new EmbedBuilder({ ...json, ...color, description, fields });
}

/// The entry in ISSUE for a code such as 'CLOSE.UNINVOLVED', or undefined
function findType(code)
{
	const [group, name] = code.split('.');
	return ISSUE[group]?.[name];
}

/// A post's fields without the one that placeIssues added. What is inside a character's field stays, so that field has to be written again
function removeNotesField(fields)
{
	return fields.filter(field => field.name !== ISSUE_STYLE.NOTE_FIELD);
}

module.exports = { placeIssues, removeNotesField };
