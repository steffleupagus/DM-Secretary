///
/// The details DMs can ask for: how an entry's amounts were worked out (Calcs), and what happened to an award
/// (Inspect). Both are shown only to the DM who clicked. Pure text and embeds, like render.js.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { TYPE, KIND, REWARD_KINDS, STATUS, TEXT, LIMIT } = require('./constants.js');
const { clip, fieldsFrom, paginate } = require('./layout.js');
const { placeFor, earnedMult } = require('./entry.js');
const { timeText, codeText, headingOf, multText } = require('./format.js');
const { unitCap, rppFromMult } = require('./rules/caps.js');
const { expFromMult } = require('./rules/exp.js');
const { tidy } = require('./rules/round.js');

/// History entries and changes per entry in Inspect. award.json has all of them.
const HISTORY_MAX = 15, CHANGES_MAX = 6;
/// Parts of the award left out of Inspect's changes: bookkeeping, or already clear from the action itself
const SKIP = /^(status|messages|issues|comments)\b/;
/// Actions whose changes Inspect doesn't list. They change many cap and payment values at once, and the approval post and
/// the Calcs view already show the result in a readable way.
const NO_CHANGES = ['approve', 'undo'];

/// How full a charged entry's daily cap is, this award included: { used, total }, in exp, as players are used to. The cap is
/// the charged character's, not the original entry's.
function capUsage(award, p)
{
	const { level } = placeFor(award, p);
	const toExp = (mult) => expFromMult(award.type, level, mult);
	return { used: toExp(tidy(p.cap.prevMult + p.cap.appliedMult)), total: toExp(p.cap.dayCap) };
}

///
/// How an entry's amounts were worked out, one line per step: the type's own steps, the exp from the mult (not for duels,
/// whose steps already have it), the DMs' changes, and the daily cap.
///   steps    { label: value } from the type;  changed: true = they come from newer rules than the amounts. Both are from
///            edits.explain, because the award doesn't hold them
///
function calcLines(award, p, { steps = {}, changed = false } = {})
{
	const lines = changed ? [`${config.emoji.warn} ${TEXT.CALCS.CHANGED}`] : [];
	const { kind, level } = placeFor(award, p);
	const earned = earnedMult(p);
	// Text only for real values, so a step a type leaves out doesn't show as "undefined"
	for (const [label, value] of Object.entries(steps))
		if (['string', 'number'].includes(typeof value))
			lines.push(`${label}: ${value}`);

	if (p.multOverride !== null)
		lines.push(`Mult: ${multText(p.mult)}, changed by a DM to ${multText(p.multOverride)}`);
	if (kind === 'charge' && award.type !== TYPE.DUEL)
		lines.push(`Exp: ${unitCap(award.type, level)} at level ${level} × ${multText(earned)} = ${p.reward.xp.calc}`);
	if (kind === 'pending')
		lines.push(`If taken as RPP: 1000 × ${multText(earned)} = ${rppFromMult(earned)}`);
	else if (kind === 'free' && p.reward.rpp.calc > 0)
		lines.push(`RPP: 1000 × ${multText(earned)} = ${p.reward.rpp.calc}`);

	for (const reward of REWARD_KINDS[award.type])
		if (p.reward[reward].override !== null)
			lines.push(`${TEXT.OVERRIDE.FIELDS[reward]}: ${p.reward[reward].calc}, changed by a DM to ${p.reward[reward].override}`);

	if (p.cap)
	{
		const { overflowMult, ratio } = p.cap;
		const { used, total } = capUsage(award, p);
		lines.push(`Daily cap: ${used} / ${total}`);
		if (overflowMult > 0)
		{
			lines.push(`Past the cap: ${p.reward.rpp.overflow} RPP`);
			// Gold and loot shrink with the exp, which isn't obvious from the amounts
			if (REWARD_KINDS[award.type].some(k => ![KIND.XP, KIND.RPP].includes(k)))
				lines.push(`Every other reward × ${Math.round(ratio * 100)}%`);
		}
	}
	return lines;
}

///
/// The Calcs view: a field per character with the steps above. Pass the award with projected caps while it is pending.
///   explained  edits.explain's result: the summary goes above the characters, the entries are in their order
/// → [embed, …], one message each
///
function calcPages(award, { summary = null, entries = [] } = {})
{
	const projected = award.status === STATUS.PENDING;
	return paginate({ title: TEXT.CALCS.TITLE, description: summary, ...(projected && { footer: { text: TEXT.CALCS.PROJECTED } }) },
					award.participants.map((p, i) => ({
						name: headingOf(award, p),
						// Someone who earned nothing may have no steps at all, and Discord refuses an empty field
						value: clip(calcLines(award, p, entries[i]).join('\n') || 'Nothing earned', LIMIT.FIELD),
					})));
}

/// A changed value as short text. A missing one (undefined isn't kept in JSON) shows as "none".
function valueText(value)
{
	return value === undefined || value === null ? 'none' : clip(JSON.stringify(value).replaceAll('`', '\''), 40);
}

/// One history entry: when, who, which action, and the amounts it changed (not for NO_CHANGES)
function historyLine(award, { at, user, action, diff = [] })
{
	const shown = NO_CHANGES.includes(action) ? [] : diff.filter(({ path }) => !SKIP.test(path));
	const changes = shown.map(({ path, from, to }) =>
	{
		// "participants[0].multOverride" → "Aria.multOverride"
		const name = path.replace(/^participants\[(\d+)\]/, (all, i) => award.participants[i]?.char ?? all);
		return `${codeText(name)}: ${valueText(from)} → ${valueText(to)}`;
	});
	const more = changes.length > CHANGES_MAX ? [`…and ${changes.length - CHANGES_MAX} more`] : [];
	return clip([`${timeText(at)} <@${user}> **${action}**`, ...changes.slice(0, CHANGES_MAX), ...more].join('\n'), 600);
}

///
/// The Inspect view: how the session was closed, and the latest actions with what they changed (not for NO_CHANGES).
/// → [embed, …], one message each
///
function inspectPages(award)
{
	const { closure, history } = award;
	const closed = `${timeText(award.loggedAt)}${closure ? ` · \`${closure.mode}\`${closure.by ? ` by <@${closure.by}>` : ''}` : ''}`;
	const skipped = history.length - HISTORY_MAX;
	return paginate({ title: TEXT.INSPECT.TITLE, footer: { text: TEXT.INSPECT.FOOTER } }, [
		{ name: 'Status', value: TEXT.VIEW.STATUS[award.status], inline: true },
		{ name: 'Cap day', value: award.dayKey, inline: true },
		{ name: 'Closed', value: closed },
		// Newest first: that is usually what someone is looking for
		...fieldsFrom('History', history.length
			? [...history.slice(-HISTORY_MAX).reverse().map(h => historyLine(award, h)), ...(skipped > 0 ? [`…and ${skipped} earlier`] : [])]
			: ['None yet']),
	]);
}

module.exports = { capUsage, calcLines, calcPages, inspectPages };
