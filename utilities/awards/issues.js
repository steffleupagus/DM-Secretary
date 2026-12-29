///
/// Shows an award's issues on the DMs' approval post: the warnings and notes about how the session was closed and who was in it.
/// An issue in the award file is only { code, data }. What each code says is in ISSUE in constants.js.
///   placeIssues          puts them on a post, and turns it orange if one is a warning. Used by funcsDuel.js and edit.js
///   removeIssueFields    takes their two fields out again, for a post that is written again (edit.js)
/// Which issues a duel has is worked out when it is closed (findDuelIssues in types/duel/award.js). Nothing here stops a DM from approving.
///
const { EmbedBuilder } = require('discord.js');
const { ISSUE, ISSUE_STYLE } = require('./constants.js');

/// An issue as one line, such as "⚠️ Low RP"
const getLine = ({ type, data }) => `${type.isWarning ? ISSUE_STYLE.WARNING : ISSUE_STYLE.NOTE} ${type.text(data)}`;

///
/// Put an award's issues on a duel's approval post: one field with the warnings above the characters, one with the notes right
/// below them, and what is about one character inside that character's field.
/// @embed: The post, without any issues on it yet. Its first fields are the characters, the winner first. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeIssues(embed, award)
{
	const json = embed.toJSON();
	// A code that this version of the bot doesn't have, from a newer one that was reverted, is left out
	const issues = (award.issues ?? []).map(({ code, data }) => ({ type: findType(code), data })).filter(({ type }) => type);
	// In the order of the fields. The award has them in the order of the initiative
	const characters = award.participants.toSorted((a, b) => Number(b.win) - Number(a.win));

	// What is about one character goes under what their field says already
	const characterFields = json.fields.slice(0, characters.length).map((field, i) =>
	{
		const own = issues.filter(({ type, data }) => type.isPersonal && data.user === characters[i].user && data.char === characters[i].char);
		return { ...field, value: [field.value, ...own.map(getLine)].join('\n') };
	});
	// Everything else is a line in one of the two fields. Without any lines there is no field
	const buildField = (name, isWarning) =>
	{
		const lines = issues.filter(({ type }) => !type.isPersonal && type.isWarning === isWarning).map(getLine);
		return lines.length > 0 ? [{ name, value: lines.join('\n') }] : [];
	};

	const fields = [...buildField(ISSUE_STYLE.WARNING_FIELD, true), ...characterFields, ...buildField(ISSUE_STYLE.NOTE_FIELD, false),
		...json.fields.slice(characters.length)];
	const color = issues.some(({ type }) => type.isWarning) ? { color: ISSUE_STYLE.WARNING_COLOR } : {};
	return new EmbedBuilder({ ...json, ...color, fields });
}

/// The entry in ISSUE for a code such as 'CLOSE.UNINVOLVED', or undefined
function findType(code)
{
	const [group, name] = code.split('.');
	return ISSUE[group]?.[name];
}

/// A post's fields without those that placeIssues added. Lines inside a character's field stay, so that field has to be written again
function removeIssueFields(fields)
{
	return fields.filter(field => field.name !== ISSUE_STYLE.WARNING_FIELD && field.name !== ISSUE_STYLE.NOTE_FIELD);
}

module.exports = { placeIssues, removeIssueFields };
