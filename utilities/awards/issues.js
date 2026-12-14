///
/// Issues: the warnings and notes on an award (plan §11). An award holds only { code, data }; the wording, severity
/// and audience come from the ISSUE catalog in constants.js.
///
const { ISSUE, SEVERITY, EMBED, KIND, issueDef } = require('./constants.js');
const { fieldsFrom } = require('./layout.js');
const { placeFor } = require('./entry.js');
const { nameOf } = require('./format.js');

/// Display order: what stops approval first, then warnings, then notes
const ORDER = [SEVERITY.BLOCK, SEVERITY.WARN, SEVERITY.INFO];
/// Every code in catalog order, which is the display order within a severity
const CODES = Object.entries(ISSUE).flatMap(([group, issues]) => Object.keys(issues).map(name => `${group}.${name}`));
/// Codes that only describe the award's current state. refresh() rebuilds them; nothing else should add them.
const DERIVED = ['AWARD.CAPPED', 'AWARD.PENDING_NPC', 'AWARD.PENDING_L20'];

/// Add an issue. Adding the same code with the same data again does nothing, so a resumed action can't repeat it.
function add(award, code, data = {})
{
	// A typo, or an issue that can't apply to this type, would make the saved award invalid: fail here instead
	if (!issueDef(code)?.types.includes(award.type))
		throw new TypeError(`Issue ${code} doesn't exist for ${award.type}`);
	const key = JSON.stringify(data);
	if (!award.issues.some(i => i.code === code && JSON.stringify(i.data) === key))
		award.issues.push({ code, data });
}

/// Remove every issue with one of these codes
function clear(award, ...codes)
{
	award.issues = award.issues.filter(i => !codes.includes(i.code));
}

/// True if the award has an issue at least as serious as `severity`: has(award, 'block') disables Approve,
/// has(award, 'warn') turns the embed orange
function has(award, severity)
{
	// A lower position in ORDER is more serious
	const limit = ORDER.indexOf(severity);
	return award.issues.some(i => ORDER.indexOf(issueDef(i.code).severity) <= limit);
}

/// Rebuild the issues that follow from the participants: capped, and NPC / Level 20 entries waiting for a choice.
/// Call it after anything that changes rewards, caps or choices, so a settled entry stops being listed.
function refresh(award)
{
	clear(award, ...DERIVED);
	for (const p of award.participants)
	{
		const { user, char } = p;
		if (placeFor(award, p).kind === 'pending')
			add(award, p.npc ? 'AWARD.PENDING_NPC' : 'AWARD.PENDING_L20', { user, char });
		if (p.cap?.overflowMult > 0)
			add(award, 'AWARD.CAPPED', { user, char, rpp: p.reward[KIND.RPP].overflow });
	}
}

/// The participant a character-specific issue is about, or undefined (a general issue, or a character who was
/// skipped and so isn't in the award)
function ownerOf(award, { code, data })
{
	return issueDef(code).perChar ? award.participants.find(p => p.user === data?.user && p.char === data?.char) : undefined;
}

/// True if this audience may see the issue: 'dm' sees everything, 'all' only what is meant for players too
function visible(code, audience)
{
	return audience === 'dm' || issueDef(code).audience === 'all';
}

/// The award's issues in display order: by severity, then catalog order
function sorted(award)
{
	const rank = ({ code }) => ORDER.indexOf(issueDef(code).severity) * CODES.length + CODES.indexOf(code);
	return [...award.issues].sort((a, b) => rank(a) - rank(b));
}

/// Lines for one participant's own issues, shown in their field: "⚠️ **Not enough RP**: 1 posts, 112 characters."
/// The DERIVED ones are left out, because the field already says them ("Daily cap: 3600 / 3600", "Waiting for …").
function linesFor(award, p, audience = 'dm')
{
	return sorted(award)
		.filter(i => ownerOf(award, i) === p && visible(i.code, audience) && !DERIVED.includes(i.code))
		.map(({ code, data }) =>
		{
			const { severity, name, render, help } = issueDef(code);
			const text = render(data);
			return `${EMBED.MARK[severity]} **${name}**${text && `: ${text}`}${help ? ` *${help}*` : ''}`;
		});
}

/// Embed fields for the issues that aren't shown with a participant, one group per code: "⚠️ Unknown player", a line
/// each, then the help text. `severities` limits it to those, so that notes can go somewhere else than problems.
function fields(award, audience = 'dm', severities = ORDER)
{
	// Group by code; a Map keeps the display order
	const groups = new Map();
	for (const i of sorted(award))
		if (!ownerOf(award, i) && visible(i.code, audience) && severities.includes(issueDef(i.code).severity))
			groups.set(i.code, [...(groups.get(i.code) ?? []), i.data ?? {}]);

	return [...groups].flatMap(([code, list]) =>
	{
		const def = issueDef(code);
		// Outside the character's own field, a character-specific issue has to say who it is about
		const lines = list.map(data => def.perChar
			? `**${nameOf(data)}** (<@${data.user}>) ${def.render(data)}`.trim()
			: def.render(data));
		if (def.help)
			lines.push(`*${def.help}*`);
		return fieldsFrom(`${EMBED.MARK[def.severity]} ${def.name}`, lines);
	});
}

module.exports = { add, clear, has, refresh, linesFor, fields };
