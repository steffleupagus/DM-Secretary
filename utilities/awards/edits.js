///
/// Changing a pending award's amounts by hand (plan §8.2, §9). No Discord here: ask.js asks, approval.js saves.
///
/// An override never replaces what was calculated; it is stored next to it, so it can be removed again:
///   multOverride        the earned mult. Every reward is worked out again from it.
///   reward[kind].override   one amount. Nothing else changes.
/// The daily cap still applies to both.
///
const { TYPE, KIND, REWARD_KINDS, TEXT } = require('./constants.js');
const { AwardError } = require('./errors.js');
const { placeFor } = require('./ledger.js');
const { multText } = require('./details.js');
const issues = require('./issues.js');
const record = require('./record.js');
const { expFromMult } = require('./rules/exp.js');
const { scale } = require('./rules/caps.js');
const { rewardsAt } = require('./rules/reassign.js');

///
/// What can be overridden on an entry: 'mult' and some reward kinds.
/// An NPC or Level 20 entry waiting for a choice has no amounts yet, and one that earns no exp, gold or loot could only
/// get RPP. An override that is already there can always be changed or removed.
///
function fieldsFor(award, p)
{
	const { kind: place } = placeFor(award, p);
	return ['mult', ...REWARD_KINDS[award.type].filter(kind => p.reward[kind].override !== null
		|| place === 'charge' || (place === 'free' && kind === KIND.RPP))];
}

///
/// Read a typed amount: a mult like "1.5" or "1.5x", or a whole number like "1200" or "1,200" for a reward.
/// → a number, or null for an empty box (remove the override). Anything else throws BAD_AMOUNT.
///
function parseAmount(field, text)
{
	const typed = text.trim();
	if (!typed)
		return null;
	// Commas are only accepted between thousands: "1,5" could mean 1.5 or 15, so it is refused rather than guessed.
	// The number of digits is limited to catch typing mistakes.
	const match = field === 'mult' ? /^(\d{1,2}(?:\.\d{1,3})?|\.\d{1,3})x?$/i.exec(typed) : /^(\d{1,3}(?:,\d{3})+|\d{1,7})$/.exec(typed);
	if (!match)
		throw new AwardError('BAD_AMOUNT', { cancel: true });
	return Number(match[1].replaceAll(',', ''));
}

///
/// Work out every amount again: first what the type calculates from the RP, then the DMs' mult overrides on top.
/// Starting from the calculated amounts each time is what makes removing an override exact.
/// Types don't have to know about overrides. Kind overrides need nothing here: they are read by record.effective.
///
async function recalculate(def, award)
{
	await def.calculate(award);
	for (const p of award.participants.filter(c => c.multOverride !== null))
	{
		const { mult, multOverride, reward } = p;
		if (award.type !== TYPE.DUEL)
		{
			for (const [kind, amount] of Object.entries(rewardsAt(award.type, p.level, multOverride)))
				reward[kind].calc = amount;
			continue;
		}
		reward.xp.calc = expFromMult(award.type, p.level, multOverride);
		// Duel gold is a share of a purse, not a mult, so it changes by the same proportion. From 0 there is no
		// proportion: it stays, and a DM can override the gold itself.
		if (mult > 0)
			reward.gp.calc = scale(award.type, KIND.GP, reward.gp.calc, multOverride / mult);
	}
}

/// Set or remove one override. ctx.answer comes from askOverride: { pid, field, value, reason }.
async function override({ award, def, interaction, answer })
{
	const { pid, field, value, reason } = answer;
	const p = award.participants.find(c => record.pid(c) === pid);
	// Someone else may have changed the award while this DM was typing
	if (!p || !fieldsFor(award, p).includes(field))
		throw new AwardError('WRONG_STATUS', { cancel: true });

	if (field === 'mult')
	{
		p.multOverride = value;
		await recalculate(def, award);
	}
	else
		p.reward[field].override = value;

	// The change and its reason become a note that only DMs see
	const shown = value === null ? 'as calculated' : field === 'mult' ? multText(value) : value;
	award.comments.push({ user: interaction.user.id, at: Date.now(), dm: true,
						  text: `**${p.char ?? 'Unnamed'}**, ${TEXT.OVERRIDE.FIELDS[field]} → ${shown}: ${reason}` });
	// A mult of 0 leaves an NPC nothing to choose, and the other way round
	issues.refresh(award);
	record.validate(award);
}

module.exports = { fieldsFor, parseAmount, recalculate, override };
