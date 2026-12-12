///
/// Fitting text into Discord embeds. Pure: works on plain embed objects ({ title, fields, … }), which discord.js
/// accepts as they are. Used by issues.js and render.js.
///
/// EmbedPaginator isn't used here: it can't promise that the last fields (channel, approval state) stay together on
/// the last page, and that is the page the approval buttons and award.json go on.
///
const { LIMIT } = require('./constants.js');

/// Discord's other embed limits: field name and title length, and fields per embed
const NAME_MAX = 256, FIELDS_MAX = 25;

/// Cut text to `max` characters, ending in … if anything was removed
function clip(text, max)
{
	if (text.length <= max)
		return text;
	// Don't leave half an emoji behind (emoji are two units long; a lone first half shows as a broken character)
	return text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

/// Turn lines into as many fields as they need: the first gets `name`, the rest "name (cont.)".
/// No lines → no fields.
function fieldsFrom(name, lines)
{
	const values = [];
	for (const raw of lines)
	{
		const line = clip(raw, LIMIT.FIELD);
		const last = values.length - 1;
		// Add to the current field while it fits (+ 1 for the line break), otherwise start the next one
		if (last >= 0 && values[last].length + 1 + line.length <= LIMIT.FIELD)
			values[last] += `\n${line}`;
		else
			values.push(line);
	}
	return values.map((value, i) => ({ name: i ? `${clip(name, NAME_MAX - 8)} (cont.)` : clip(name, NAME_MAX), value }));
}

///
/// Spread fields over as many embeds as needed. Discord limits a message's embeds to 6000 characters in total, so
/// each page is meant to be its own message.
///   base    what every page shares: { title, description, footer, color, … }. Only page 1 gets the description.
///   fields  in order; a page break can fall between any two
///   tail    fields kept together at the end of the last page
/// → [embed, …], at least one. Titles get "(1/3)" when there are several.
///
function paginate({ description, ...base }, fields, tail = [])
{
	const sizeOf = (list) => list.reduce((sum, f) => sum + f.name.length + f.value.length, 0);
	// Room taken on every page: title, footer, and up to 10 characters of page number
	const fixed = (base.title?.length ?? 0) + (base.footer?.text?.length ?? 0) + 10;

	const pages = [{ fields: [], size: fixed + (description?.length ?? 0) }];
	// Each group stays on one page: single fields first, then the tail as a whole
	for (const group of [...fields.map(f => [f]), tail])
	{
		let page = pages.at(-1);
		if (page.fields.length + group.length > FIELDS_MAX || page.size + sizeOf(group) > LIMIT.EMBED)
			pages.push(page = { fields: [], size: fixed });
		page.fields.push(...group);
		page.size += sizeOf(group);
	}

	return pages.map((page, i) => ({
		...base,
		...(pages.length > 1 && { title: `${base.title ?? ''} (${i + 1}/${pages.length})` }),
		...(i === 0 && description && { description }),
		fields: page.fields,
	}));
}

module.exports = { clip, fieldsFrom, paginate };
