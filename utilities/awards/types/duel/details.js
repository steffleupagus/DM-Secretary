///
/// The Calcs and Inspect buttons on a duel's approval post. cmd_EndDuel.js sends the clicks here. Both show something only to the DM who clicked, and
/// change nothing: not the post, the award file or the cap record. So they work on a duel in any status, and don't lock the post.
///   Calcs     how each side's amounts were worked out, from the exp there is to share to what fits under the daily cap
///   Inspect   who closed the duel, what was changed by hand and why, and who decided it. Decisions that were taken back aren't in the file, so they
///             aren't shown
///
const { EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const DuelUtils = require('../../../funcsDuel.js');
const { readAwardForDisplay } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { CAP, DRAW, EDIT, LAYOUT, SHARE, STATUS, THUMB } = require('../../constants.js');
const { sendClickReply } = require('../../posts.js');
const { getRewardBeforeCap } = require('../../record.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
const { calcPool, getPoolLevels } = require('../../rules/pool.js');
const { calcCappedDuelExp, calcDuelMult, getDuelSides, populateDuelRewards } = require('./calc.js');

/// How much Inspect shows. Discord allows 25 fields and 6000 characters in an embed, and 1024 characters in a field.
/// WINNERS is how many names a change of winner shows, before and after it
const INSPECT_LIMIT = { CHANGES: 20, LENGTH: 4500, FIELD: 1024, WINNERS: 3 };

/// A time in ms, as Discord shows it in each reader's own time zone
const formatTime = (ms) => `<t:${Math.floor(ms / 1000)}:f>`;

/// The Calcs button. @interaction: The click, already answered privately (deferReply)
async function showDuelCalcs(interaction)
{
	await showDetails(interaction, 'calcs', async (award) =>
	{
		// A rejected duel uses none of the cap
		const caps = award.status === STATUS.REJECTED ? null : await createLedger().previewAwardCap({ awardId: interaction.message.id, type: 'duel',
			closedAt: award.loggedAt, entries: award.participants.map(p => ({ user: p.user, char: p.char, earned: calcDuelMult(p.level, getRewardBeforeCap(p, 'xp')) })) });
		return buildDuelCalcs(award, caps);
	});
}

/// The Inspect button. @interaction: As for showDuelCalcs
async function showDuelInspect(interaction)
{
	await showDetails(interaction, 'inspect', buildDuelInspect);
}

///
/// Read the award and show something about it to the DM who clicked. A fault is reported in the debug channel, and the DM told.
/// @step: Which button it was, for the error report
/// @build: Makes the embed from the award
///
async function showDetails(interaction, step, build)
{
	const { message, client } = interaction;
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForDisplay(message);
		await interaction.editReply({ embeds: [await build(award)] });
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step, award });
		await sendClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
}

///
/// What Calcs shows: the total pool, which is what there is to share (in a draw maybe one for each side), then a field for the winner and one for the loser. The steps aren't in the file, so they are worked out
/// again. If that gives other amounts than the file has, the rules have changed since, and it says so: the saved amounts are what counts.
/// @caps: For each character, what previewAwardCap (capTracker.js) gives. null for a rejected duel
/// → an embed
///
function buildDuelCalcs(award, caps)
{
	const { sides, winner, loser, draw, isUndecided } = getDuelSides(award);
	// There is nothing to work out yet
	if (isUndecided)
		return new EmbedBuilder().setTitle('🧮 Calcs').setThumbnail(THUMB.DUEL).setDescription(`**No winner set**\n${LAYOUT.SPACER}`);
	// The steps below are those of a 1v1. Duel 20 adds the ones for more characters
	if (sides.length > 2)
		return new EmbedBuilder().setTitle('🧮 Calcs').setThumbnail(THUMB.DUEL).setDescription(`**Not available for group duels yet**\n${LAYOUT.SPACER}`);

	// A copy, so that the amounts in the file stay as they are
	const fresh = structuredClone(award);
	populateDuelRewards(fresh);
	const hasChanged = award.participants.some((p, i) => isOtherAmount(p, fresh.participants[i]));

	// The loser's level decides what there is to share. A draw can go by both levels, or by another one for each side
	const levels = getPoolLevels(winner.level, loser.level, draw);
	const pools = [levels.winner, levels.loser].map(from => ({ xp: calcPool(from, CAP.DUEL.EXP), gp: calcPool(from, CAP.DUEL.GP),
		source: from.length > 1 ? `Average of levels ${from.join(' and ')}` : `Level ${from[0]}` }));
	const describePool = ({ source, xp, gp }) => `${source}: \`${xp}\` exp, \`${gp}\` gold`;
	// One line if it is the same for both, and otherwise one for each, with whose it is
	const poolLines = pools[0].source === pools[1].source ? [describePool(pools[0])]
		: [winner, loser].map((p, i) => `${p.char} · ${describePool(pools[i])}`);
	const titles = DuelUtils.getDuelResultTitles([winner, loser], draw);
	const fields = [winner, loser].map((p, i) =>
	{
		const at = award.participants.indexOf(p);
		const share = draw ? DRAW.SHARE : p === winner ? SHARE.VICTOR : SHARE.DEFEAT;
		return { name: titles[i], value: buildCalcsLines(award, p, { fresh: fresh.participants[at], pool: pools[i], share, counted: caps?.[at] }).join('\n') };
	});

	const description = [hasChanged && `${config.emoji.warn} The rules changed since. The saved amounts count`,
		`**Total Pool**\n${poolLines.join('\n')}`, LAYOUT.SPACER].filter(Boolean).join('\n');
	const embed = new EmbedBuilder().setTitle('🧮 Calcs').setThumbnail(THUMB.DUEL).setDescription(description).addFields(fields);
	return award.status === STATUS.PENDING ? embed.setFooter({ text: 'If approved now. Gold isn\'t given yet' }) : embed.setFooter({ text: 'Gold isn\'t given yet' });
}

/// Whether two versions of a character have other calculated amounts
const isOtherAmount = (one, other) => one.reward.xp.calc !== other.reward.xp.calc || one.reward.gp.calc !== other.reward.gp.calc;

///
/// One character's lines in Calcs, in the order the amounts are worked out.
/// @fresh: The same character, worked out again with today's rules
/// @pool: What they get their part of: { xp, gp }
/// @share: Their part of it, such as 0.75
/// @counted: How much fits under their daily cap, from previewAwardCap. Missing for a rejected duel
/// → a list of lines
///
function buildCalcsLines(award, p, { fresh, pool, share, counted })
{
	const earned = getRewardBeforeCap(p, 'xp');
	// Nobody gets more than the limit for their own level, so it says so if that is less than their share
	const describeShare = (label, kind, limits) =>
	{
		const isLimited = pool[kind] * share > (limits[p.level] ?? 0);
		return `${label}: \`${pool[kind]}\` × ${share * 100}% = \`${fresh.reward[kind].calc}\`${isLimited ? ` (level ${p.level} limit)` : ''}`;
	};
	const lines = [describeShare('Exp', 'xp', CAP.DUEL.EXP), describeShare('Gold', 'gp', CAP.DUEL.GP)];
	if (isOtherAmount(p, fresh))
		lines.push(`${config.emoji.warn} Saved: \`${p.reward.xp.calc}\` exp, \`${p.reward.gp.calc}\` gold`);
	if (p.reward.xp.override !== undefined)
		lines.push(`✏️ Exp set by a DM: \`${earned}\``);
	if (award.status === STATUS.REJECTED)
		return [...lines, '**Awarded `0` exp** (rejected)'];

	const { xp: fits, total, cap } = calcCappedDuelExp(p.level, earned, counted);
	// A decided duel's file says what was given
	const given = award.status === STATUS.APPROVED ? p.reward.xp.applied : fits;
	// The cap record only keeps the last days. Without what was counted then, today's look would say something else
	if (cap > 0 && (award.status !== STATUS.APPROVED || counted.isCounted))
		lines.push(`Daily cap: \`${total - fits}\` + \`${fits}\` = \`${total}\` / \`${cap}\``);
	if (earned > given)
		lines.push(`Over the cap: \`${earned - given}\` (not given)`);
	return [...lines, `**Awarded \`${given}\` exp**`];
}

///
/// What Inspect shows, oldest first: who closed the duel, each change by hand with its reason, and the decision. If there are too many changes, the
/// oldest are left out, and it says how many. Changes that were taken back with Edit aren't in the file any more.
/// → an embed
///
function buildDuelInspect(award)
{
	const { closure, decision, corrections = [], loggedAt } = award;
	// Files from before Duel 14 may not say who closed it. Nobody did if it closed by itself
	const how = { command: 'With `/duel`', menu: 'From the message menu', archive: 'Auto-closed' }[closure?.mode];
	const closed = [`${formatTime(loggedAt)}${closure?.by ? ` <@${closure.by}>` : ''}`, how].filter(Boolean).join('\n');

	// From the latest back, as many as fit
	const changes = [];
	let length = 0;
	for (const field of corrections.map(buildCorrectionField).reverse())
	{
		length += field.name.length + field.value.length;
		if (changes.length === INSPECT_LIMIT.CHANGES || length > INSPECT_LIMIT.LENGTH)
			break;
		changes.unshift(field);
	}
	const skipped = corrections.length - changes.length;

	const { emoji, reply } = DuelUtils.getDuelDecisionLabel(decision?.button);
	const decided = decision ? { name: `${emoji} ${reply}`, value: `${formatTime(decision.at)} <@${decision.by}>${decision.log ? '' : '\nSilent'}` }
		: { name: 'Approval', value: '*Pending*' };
	return new EmbedBuilder().setTitle('🔍 Inspect').setThumbnail(THUMB.DUEL).setDescription(LAYOUT.SPACER)
		.addFields([{ name: 'Closed', value: closed }, ...(skipped > 0 ? [{ name: '✏️ Changes', value: `+${skipped} earlier` }] : []), ...changes, decided]);
}

///
/// One change by hand as a field: what kind, when and by whom, from what to what, and the reason.
/// @correction: One of the award's corrections, as edit.js saves them: { user, at, field, char, calc, from, to, cleared, recalculated, reason }
///
function buildCorrectionField({ user, at, field, char, calc, from, to, cleared, recalculated, reason })
{
	// For exp, null means the calculated amount. For the winner, that nobody had won yet. Several winners are a list, and only the first few are named, so that
	// there is room for the reason
	const describe = (value) => (Array.isArray(value)
		? `${value.slice(0, INSPECT_LIMIT.WINNERS).map(name => `\`${name}\``).join(', ')}${value.length > INSPECT_LIMIT.WINNERS ? ` +${value.length - INSPECT_LIMIT.WINNERS}` : ''}`
		: value === null ? (field === 'winner' ? '*undecided*' : `\`${calc}\` (calculated)`) : `\`${value}\``);
	const kind = { winner: recalculated ? EDIT.RECALCULATE().label : EDIT.OUTCOME.label, xp: EDIT.EXP.label, level: EDIT.LEVEL.label }[field];
	const lines = [`${formatTime(at)} <@${user}>`, `${char ? `${char}: ` : ''}${describe(from)} → ${describe(to)}`];
	if (cleared)
		lines.push(`Cleared exp: ${cleared.map(one => `${one.char} \`${one.xp}\``).join(', ')}`);
	// Last, because this quotes everything after it. A reason can have several lines
	lines.push(`>>> ${reason}`);
	return { name: `✏️ ${kind}`, value: lines.join('\n').slice(0, INSPECT_LIMIT.FIELD) };
}

module.exports = { showDuelCalcs, showDuelInspect };
