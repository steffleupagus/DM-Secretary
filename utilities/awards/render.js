///
/// Views of an award: the DM approval embed and its buttons, the players' summary and the XP log post (plan §5, §9,
/// §12).
///
/// Everything here only READS the award and returns plain embed and button objects. Nothing is applied, paid or saved
/// while rendering (the old scene code paid RPP while building its embed).
/// To show projected caps before approval, pass the award returned by ledger.preview.
///
/// A type can add its own content through `hooks` (from its definition in types/*):
///   participantExtras(p, award) → [line]    extra lines at the end of a participant
///   sourceFields(award) → [field]           extra fields next to the channel, e.g. the table's name
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { ButtonStyle, ComponentType } = require('discord.js');
const { TYPE, STATUS, KIND, CLOSURE, REWARD_KINDS, ASSIGN, SEVERITY, TEXT, EMBED } = require('./constants.js');
const issues = require('./issues.js');
const record = require('./record.js');
const { expFromMult } = require('./rules/exp.js');
const { tidy } = require('./rules/round.js');
const { placeFor, earnedMult } = require('./ledger.js');
const { clip, fieldsFrom, paginate } = require('./layout.js');

/// How each reward kind is written: icon and unit
const UNIT = {
	[KIND.XP]:  { icon: config.emoji.xp,  name: 'xp' },
	[KIND.GP]:  { icon: config.emoji.gp,  name: 'gold' },
	[KIND.LP]:  { icon: config.emoji.lp,  name: 'loot' },
	[KIND.RPP]: { icon: config.emoji.rpp, name: 'RPP' },
};

// ── Small pieces ────────────────────────────────────────────────────────

/// Link to a channel or message. Built when needed, never stored: the award keeps only ids (§5).
function link(channelId, messageId = null)
{
	return `https://discord.com/channels/${config.GUILDID}/${channelId}${messageId ? `/${messageId}` : ''}`;
}

/// Heading for a participant: "Aria (10)", "Innkeeper (NPC)" or "Bram (no level)".
/// Duels put the result first, "👑 Win: Aria (10)" / "💀 Loss: Bram (6)", unless it isn't decided yet (win is null).
function headingOf(award, p)
{
	const result = award.type !== TYPE.DUEL || p.win === null ? ''
		: p.win ? `${config.emoji.crown} Win: ` : `${config.emoji.skull} Loss: `;
	return clip(`${result}${p.char ?? 'Unnamed'} (${p.npc ? 'NPC' : p.level || 'no level'})`, 256);
}

/// A mult as text: "0.837x". At most 3 decimals, for reading only: the award keeps the exact mult, because duel exp is
/// worked out from it and a rounded one would change the amount.
function multText(mult)
{
	return `${Math.round(mult * 1000) / 1000}x`;
}

/// Character names as "`Aria`<separator>`Bram`". A ` inside a name would end the code formatting early.
function nameList(names, separator)
{
	return names.map(name => `\`${name.replaceAll('`', '\'')}\``).join(separator);
}

/// Team sizes of a duel, for the title: "2 v 1". Null for other types, or while the teams aren't known.
function matchupOf(award)
{
	if (award.type !== TYPE.DUEL || !award.participants.length || award.participants.some(p => p.team === null))
		return null;
	const sizes = new Map();
	for (const { team } of award.participants)
		sizes.set(team, (sizes.get(team) ?? 0) + 1);
	// By team number, so the title doesn't depend on the order the characters are listed in
	return [...sizes].sort(([a], [b]) => a - b).map(([, size]) => size).join(' v ');
}

/// "Team" and "Defeated" lines of a duel with more than two characters; in a 1v1 the heading already says it all.
///   Team      everyone on the character's side, if they weren't alone
///   Defeated  the characters on the other side of the result who were knocked out
function teamLines(award, p)
{
	const all = award.participants;
	if (award.type !== TYPE.DUEL || all.length <= 2)
		return [];
	const lines = [];
	const team = p.team === null ? [] : all.filter(c => c.team === p.team);
	if (team.length > 1)
		lines.push(clip(`-# *Team:* ${nameList(team.map(c => c.char ?? 'Unnamed'), ' | ')}`, 300));
	// Nobody is credited until the outcome is set. A max of 0 means the HP couldn't be read, not a knockout.
	const defeated = p.win === null ? []
		: all.filter(c => c.win !== null && c.win !== p.win && c.hp?.max > 0 && c.hp.cur <= 0);
	if (defeated.length)
		lines.push(clip(`-# *Defeated:* ${nameList(defeated.map(c => c.char ?? 'Unnamed'), ' | ')}`, 300));
	return lines;
}

/// '<icon> `600` xp'
function amountText(kind, amount)
{
	return `${UNIT[kind].icon} \`${amount}\` ${UNIT[kind].name}`;
}

///
/// What an entry gets, and how full its daily cap is:
///   "600 xp | [Cap: 3600 / 3600]"       amounts after the cap if that has been worked out, otherwise before it
///   "Daily cap reached → 500 RPP"       only if something went past the cap
/// The overflow RPP is named only on the second line, so if that is all there is, the first has just the cap.
///
function rewardLines(award, p)
{
	const parts = [];
	for (const kind of REWARD_KINDS[award.type])
	{
		// RPP here is the entry's own (Take RPP, or a DM's override), without the overflow
		const amount = p.reward[kind].applied ?? record.effective(p, kind);
		// Leave out zeros: most entries have no RPP, and Take RPP has nothing else
		if (amount > 0)
			parts.push(amountText(kind, amount));
	}
	const overflow = p.reward.rpp.overflow;
	const first = [];
	if (parts.length || !overflow)
		first.push(parts.join(' · ') || '*No reward*');
	if (p.cap)
	{
		// Shown in exp, as players are used to. The cap is the charged character's, not the original entry's.
		const { level } = placeFor(award, p);
		const toExp = (mult) => expFromMult(award.type, level, mult);
		const used = tidy(p.cap.dayBefore + p.cap.appliedMult);
		first.push(`[Cap: ||\`${toExp(used)}\` / \`${toExp(p.cap.dayCap)}\`||]`);
	}

	// With a cap result but no approval, the numbers come from ledger.preview
	const projected = award.status === STATUS.PENDING && p.cap;
	const lines = [`${projected ? 'Projected: ' : ''}${first.join(' | ')}`];
	if (overflow > 0)
		lines.push(`Daily cap reached → ${amountText(KIND.RPP, overflow)}`);
	return lines;
}

/// Lines showing what a DM changed by hand, with the calculated value next to it
function overrideLines(award, p)
{
	const lines = [];
	if (p.multOverride !== null)
		lines.push(`${config.emoji.edit} Manual override: \`${multText(p.multOverride)}\` (was \`${multText(p.mult)}\`)`);
	for (const kind of REWARD_KINDS[award.type])
		if (p.reward[kind].override !== null)
			lines.push(`${config.emoji.edit} Manual override: ${amountText(kind, p.reward[kind].override)} (was \`${p.reward[kind].calc}\`)`);
	return lines;
}

/// One line about an NPC / Level 20 choice, or null if there is nothing to choose or say
function choiceLine(award, p)
{
	if (placeFor(award, p).kind === 'pending')
		return `⏳ Waiting for a choice: ${p.npc ? 'assign it or take RPP' : 'keep it, assign it or take RPP'}`;
	if (!p.reassign)
		return null;
	if (p.reassign.to === ASSIGN.KEEP)
		return `${config.emoji.group} Kept on this character`;
	if (p.reassign.to === ASSIGN.RPP)
		return `${config.emoji.group} Taken as RPP`;
	return `${config.emoji.group} Assigned to **${p.reassign.to}** (${p.reassign.toLevel})`;
}

///
/// The field for one participant. Duels also show the HP left, and the teams when there are more than two characters.
///   dm     adds what only DMs need: mult, amount of RP, manual overrides, and all of this character's issues
///   rewards  false = leave out the amounts, the daily cap and "Waiting for a choice" (the players' summary: players
///            can only choose after approval, from the XP log post)
///   hooks  see the top of the file
///
function participantField(award, p, { dm = false, rewards = true, hooks = {} } = {})
{
	const lines = [];
	// Tupper names that differ from the character's name
	const aliases = p.aliases.filter(a => a !== p.char);
	if (aliases.length)
		lines.push(clip(`*RP as ${nameList(aliases, ', ')}*`, 200));

	const hp = award.type === TYPE.DUEL && p.hp ? ` · HP: <\`${p.hp.cur}\`/\`${p.hp.max}\`>` : '';
	lines.push(`<@${p.user}>${hp}${dm ? ` · \`${multText(earnedMult(p))}\` cap` : ''}`);
	lines.push(...teamLines(award, p));
	// Problems with this character go near the top, so they are never what gets cut from a long field
	lines.push(...issues.linesFor(award, p, dm ? 'dm' : 'all'));
	const pending = placeFor(award, p).kind === 'pending';
	const choice = choiceLine(award, p);
	if (choice && (rewards || !pending))
		lines.push(choice);
	// An undecided entry has no reward yet; showing one would look like a promise
	if (rewards && !pending)
		lines.push(...rewardLines(award, p));
	if (dm)
	{
		lines.push(...overrideLines(award, p));
		if (award.type !== TYPE.DUEL)
			lines.push(`**Days:** \`${p.rp.days}\` | **Posts:** \`${p.rp.posts}\` | **Length:** \`${p.rp.length}\``);
	}
	lines.push(...(hooks.participantExtras?.(p, award) ?? []));
	// One participant is one field: anything past the limit is cut rather than spilling into a second
	return { name: headingOf(award, p), value: clip(lines.join('\n'), 1024) };
}

/// Fields for the channel(s) the RP came from, plus the type's own
function sourceFields(award, hooks)
{
	const lines = award.sources.map(s => `<#${s.channel}>${s.start ? ` · [Start](${link(s.channel, s.start)})` : ''}`);
	return [...fieldsFrom(award.sources.length > 1 ? 'Channels' : 'Channel', lines), ...(hooks.sourceFields?.(award) ?? [])];
}

/// Fields for the DMs' notes
function commentFields(award)
{
	return fieldsFrom('Notes', award.comments.map(c => `<@${c.user}>: ${c.text}`));
}

/// The Approval field: the award's state, who decided it, and a link to the XP log post if there is one:
/// "✅ Approved by @DM - [Link](…)". Paired sessions have a post per player, so each gets its own line with their name.
/// Usually one field; more only if a long list of players doesn't fit.
function approvalFields(award)
{
	// Who approved or rejected it, from the latest matching action
	const action = { [STATUS.APPROVED]: 'approve', [STATUS.REJECTED]: 'reject' }[award.status];
	const by = award.history.findLast(h => h.action === action)?.user;
	let state = TEXT.VIEW.STATUS[award.status] + (action && by ? ` by <@${by}>` : '');

	const perPlayer = [];
	for (const { channel, id, user } of award.messages.log)
	{
		const post = ` - [Link](${link(channel, id)})`;
		if (user)
			perPlayer.push(`<@${user}>${post}`);
		else
			state += post;
	}
	return fieldsFrom('Approval', [state, ...perPlayer]);
}

/// What every page of a view shares. The timestamp shows in each reader's own time zone.
function baseEmbed(award, footer)
{
	const auto = award.closure?.mode === CLOSURE.ARCHIVE;
	const icon = award.type === TYPE.DUEL ? config.emoji.duel : config.emoji.xp;
	const matchup = matchupOf(award);
	return {
		title: `${icon} ${TEXT.VIEW.LABEL[award.type]} ${auto ? 'Auto-Closed' : 'Complete'}${matchup ? ` (${matchup})` : ''}`,
		thumbnail: { url: EMBED.THUMBNAIL[award.type] },
		footer: { text: auto ? `${TEXT.VIEW.AUTO}\n${footer}` : footer },
		timestamp: new Date(award.loggedAt).toISOString(),
	};
}

// ── Views ───────────────────────────────────────────────────────────────

///
/// The DM approval message: general issues first, then participants (each with their own issues), notes, channel and
/// approval state.
/// → [embed, …], one message each. Buttons and award.json go on the last, which always has the approval state.
///
function dmPages(award, hooks = {})
{
	const base = baseEmbed(award, `Cap day: ${award.dayKey}`);
	// Orange if anything needs a DM's attention
	if (issues.has(award, SEVERITY.WARN))
		base.color = EMBED.COLOR.WARN;
	return paginate(base, [
		...issues.fields(award, 'dm'),
		...award.participants.map(p => participantField(award, p, { dm: true, hooks })),
		...commentFields(award),
	], [...sourceFields(award, hooks), ...approvalFields(award)]);
}

///
/// The buttons that fit each status: the action (see ACTIONS in approval.js), label, icon and style. While an approval
/// or undo is unfinished, its own button is the only one, because it has to be completed first. Void has none.
///
const BUTTONS = (() =>
{
	const approve = { action: 'approve', label: 'Approve', emoji: config.emoji.yes, style: ButtonStyle.Success };
	const reject = { action: 'reject', label: 'Reject', emoji: config.emoji.no, style: ButtonStyle.Danger };
	const undo = { action: 'undo', label: 'Undo', emoji: config.emoji.undo, style: ButtonStyle.Primary };
	const reopen = { action: 'reopen', label: 'Reopen', emoji: config.emoji.redo, style: ButtonStyle.Primary };
	return {
		[STATUS.PENDING]: [approve, reject], [STATUS.APPLYING]: [approve],
		[STATUS.APPROVED]: [undo], [STATUS.REVERTING]: [undo],
		[STATUS.REJECTED]: [reopen],
	};
})();

///
/// The buttons under the DM approval message. `command` is the command that receives the clicks: interactionCreate
/// reads it from the customId, "<command>.<action>".
/// → [row], or [] if nothing can be done
///
function dmComponents(award, command)
{
	const buttons = (BUTTONS[award.status] ?? []).map(({ action, label, emoji, style }) => ({
		type: ComponentType.Button, style, label, emoji: { name: emoji }, custom_id: `${command}.${action}`,
		// A serious problem has to be fixed first. An approval that already started must still be finished.
		disabled: action === 'approve' && award.status === STATUS.PENDING && issues.has(award, SEVERITY.BLOCK),
	}));
	return buttons.length ? [{ type: ComponentType.ActionRow, components: buttons }] : [];
}

/// The "pending review" summary posted in the players' channel, also shown when they confirm. Shows who took part and
/// the issues players may see, but no amounts: they can still change before approval (DM edits, other awards using up
/// the daily cap), and players would take them as final. NPC and Level 20 choices aren't mentioned yet either.
/// → [embed, …], one message each
function playerPages(award, hooks = {})
{
	return paginate({
		...baseEmbed(award, TEXT.VIEW.WRONG),
		description: `${TEXT.VIEW.WAIT} Awards will be posted in <#${config.chan.xpLog}> once verified.`,
	}, [
		...award.participants.map(p => participantField(award, p, { rewards: false, hooks })),
		...issues.fields(award, 'all'),
	]);
}

///
/// The XP log post(s) after approval or rejection. Paired sessions (award.split) get one per player, so each player
/// sees only their own characters (§12); otherwise there is one for everyone.
/// → [{ user, embeds }]: user is null for a shared post; each embed is its own message
///
function logPosts(award, hooks = {})
{
	const rejected = award.status === STATUS.REJECTED;
	const label = TEXT.VIEW.LABEL[award.type];
	const users = award.split ? [...new Set(award.participants.map(p => p.user))] : [null];

	return users.map((user) =>
	{
		const shown = award.participants.filter(p => user === null || p.user === user);
		// Remind players how to record what the bot doesn't pay, but only for kinds someone in this post received
		const { LOG_FOOTER } = TEXT.INSTRUCT;
		const commands = rejected ? [] : [KIND.XP, KIND.GP, KIND.LP]
			.filter(kind => shown.some(p => p.reward[kind]?.applied > 0))
			.map(kind => LOG_FOOTER[kind.toUpperCase()]);
		const base = baseEmbed(award, commands.length ? [LOG_FOOTER.TITLE, ...commands].join('\n') : `Cap day: ${award.dayKey}`);
		return {
			user,
			embeds: paginate({ ...base, description: `${rejected ? '❌' : '✅'} ${label} ${rejected ? 'Rejected' : 'Approved'}` }, [
				// A rejected award gives nothing, so it only names who took part
				...shown.map(p => rejected ? { name: headingOf(award, p), value: `<@${p.user}>` } : participantField(award, p, { hooks })),
				...commentFields(award),
			], sourceFields(award, hooks)),
		};
	});
}

module.exports = { link, participantField, dmPages, dmComponents, playerPages, logPosts };
