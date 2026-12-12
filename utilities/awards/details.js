///
/// The details DMs can ask for: how an entry's amounts were worked out (Calcs), and what happened to an award
/// (Inspect). Pure text and embeds, like render.js, which shows the Calcs lines in each character's field.
///
const { KIND, REWARD_KINDS, TEXT } = require('./constants.js');
const { clip, fieldsFrom, paginate } = require('./layout.js');
const { placeFor, earnedMult } = require('./ledger.js');
const { unitCap, rppFromMult } = require('./rules/caps.js');

/// History entries and changes per entry in Inspect. award.json has all of them.
const HISTORY_MAX = 15, CHANGES_MAX = 6;
/// Parts of the award left out of Inspect's changes: bookkeeping, or already clear from the action itself
const SKIP = /^(status|messages|issues|comments|showCalcs)\b/;

/// A mult as text: "0.837x". At most 3 decimals, for reading only: the award keeps the exact mult, because duel exp is
/// worked out from it and a rounded one would change the amount.
function multText(mult)
{
	return `${Math.round(mult * 1000) / 1000}x`;
}

///
/// How an entry's amounts were worked out, in small print: exp from the mult, the daily cap, and the type's own steps
/// (p.calc, a list of { label: value }).
///
function calcLines(award, p)
{
	const lines = [];
	const { kind, level } = placeFor(award, p);
	const earned = earnedMult(p);
	// Text only for real values, so a step a type leaves out doesn't show as "undefined"
	for (const [label, value] of Object.entries(p.calc ?? {}))
		if (['string', 'number'].includes(typeof value))
			lines.push(`${label}: ${value}`);

	if (kind === 'charge')
		lines.push(`Exp: ${unitCap(award.type, level)} at level ${level} × ${multText(earned)} = ${p.reward.xp.calc}`);
	else if (kind === 'pending')
		lines.push(`If taken as RPP: 1000 × ${multText(earned)} = ${rppFromMult(earned)}`);
	else if (p.reward.rpp.calc > 0)
		lines.push(`RPP: 1000 × ${multText(earned)} = ${p.reward.rpp.calc}`);

	if (p.cap)
	{
		const { dayBefore, dayCap, appliedMult, overflowMult, ratio } = p.cap;
		lines.push(`Cap: ${multText(dayBefore)} used before + ${multText(appliedMult)} now, of ${multText(dayCap)} a day`);
		if (overflowMult > 0)
		{
			lines.push(`Past the cap: ${multText(overflowMult)} × 1000 = ${p.reward.rpp.overflow} RPP`);
			// Gold and loot shrink with the exp, which isn't obvious from the amounts
			if (REWARD_KINDS[award.type].some(k => ![KIND.XP, KIND.RPP].includes(k)))
				lines.push(`Every other reward × ${Math.round(ratio * 100)}%`);
		}
	}
	return lines.map(line => `-# ${line}`);
}

/// A changed value as short text. A missing one (undefined isn't kept in JSON) shows as "none".
function valueText(value)
{
	return value === undefined || value === null ? 'none' : clip(JSON.stringify(value).replaceAll('`', '\''), 40);
}

/// One history entry: when, who, which action, and the amounts it changed
function historyLine(award, { at, user, action, diff = [] })
{
	const changes = diff.filter(({ path }) => !SKIP.test(path)).map(({ path, from, to }) =>
	{
		// "participants[0].multOverride" → "Aria.multOverride"
		const name = path.replace(/^participants\[(\d+)\]/, (all, i) => award.participants[i]?.char ?? all);
		return `\`${name.replaceAll('`', '\'')}\`: ${valueText(from)} → ${valueText(to)}`;
	});
	const more = changes.length > CHANGES_MAX ? [`…and ${changes.length - CHANGES_MAX} more`] : [];
	return clip([`<t:${Math.floor(at / 1000)}:f> <@${user}> **${action}**`, ...changes.slice(0, CHANGES_MAX), ...more].join('\n'), 600);
}

///
/// The Inspect view: how the session was closed, the latest actions with what they changed, and how the closing went.
///   traceText  the stages as text (report.js), passed in because report.js needs render.js, which needs this file
/// → [embed, …], one message each
///
function inspectPages(award, traceText)
{
	const { closure, history } = award;
	const closed = `<t:${Math.floor(award.loggedAt / 1000)}:f>${closure ? ` · \`${closure.mode}\`${closure.by ? ` by <@${closure.by}>` : ''}` : ''}`;
	const skipped = history.length - HISTORY_MAX;
	return paginate({ title: TEXT.INSPECT.TITLE, footer: { text: TEXT.INSPECT.FOOTER } }, [
		{ name: 'Status', value: TEXT.VIEW.STATUS[award.status], inline: true },
		{ name: 'Cap day', value: award.dayKey, inline: true },
		{ name: 'Closed', value: closed },
		// Newest first: that is usually what someone is looking for
		...fieldsFrom('History', history.length
			? [...history.slice(-HISTORY_MAX).reverse().map(h => historyLine(award, h)), ...(skipped > 0 ? [`…and ${skipped} earlier`] : [])]
			: ['None yet']),
		// The code block's own characters count towards the field's 1024
		{ name: 'Closing stages', value: traceText ? `\`\`\`\n${clip(traceText, 1000)}\n\`\`\`` : 'None' },
	]);
}

module.exports = { multText, calcLines, inspectPages };
