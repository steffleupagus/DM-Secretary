/// Turns a session into embeds and components. Never mutates the session and never writes to the DB.
/// Adapters customise it through `adapter.render`:
///   title(session)                                  - embed title
///   thumbnail                                       - embed thumbnail URL
///   decorateParticipant(p, session, { audience })   - { prefix, lines } added to the participant's field
///   calcLines(p, reward, session)                   - breakdown lines for the Calcs view
///   extraFields(session, audience)                  - extra fields (e.g. duel rounds)
///   sort(participants, session)                     - display order
/// Audiences: 'dm' (approval message), 'player' (closing summary and confirmation), 'log' (reward log post)

const { EmbedBuilder, ButtonStyle, ActionRowBuilder, ButtonBuilder } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../config/${mod}_config.json`);
const Warnings = require('./warnings.js');

const PING_PREFIX = config.DEV ? '-' : '@';
const BR = `\n\`${' '.repeat(69)}\``;
const FIELD_LIMIT = 1024;
const FIELDS_PER_EMBED = 25;
const EMBED_CHAR_LIMIT = 5500;
const MESSAGE_CHAR_LIMIT = 5900;	// Discord's limit is 6000 across every embed in a message
const COLOUR = Object.freeze({ WARN: 0xff6900, APPROVED: 0x3ba55d, REJECTED: 0xed4245 });
const KIND_LABEL = Object.freeze({ xp: 'xp', gp: 'gp', lp: 'LP', rpp: 'RPP' });
const KIND_EMOJI = Object.freeze({ xp: config.emoji.xp, gp: config.emoji.gp, lp: config.emoji.lp, rpp: config.emoji.rpp });
/// What players log by hand; the bot pays RPP itself
const LOG_COMMAND = Object.freeze({ xp: '!xp', gp: '!gold', lp: '!loot' });

function clip(text, limit = FIELD_LIMIT) {
	text = String(text ?? '');
	return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function pings(users) { return [...new Set(users)].filter(u => u).map(u => `<${PING_PREFIX}${u}>`).join(' '); }

/// The amount a reward pays before the daily cap: a DM override wins over the calculation
function amountOf(reward) { return reward.final ?? reward.override ?? reward.calculated ?? 0; }

function rewardsFor(session, p) { return session.rewards.filter(r => r.user === p.user && r.char === p.char); }

/// What the ledger applied for a participant (or would have, for a dry run)
function appliedFor(session, p) {
	const applied = session.applied ?? session.dryApplied;
	return applied?.chars?.find(c => c.user === p.user && c.char === p.char) ?? null;
}

/// One reward as text, e.g. "`375`xp [of `500` cap]"
function rewardLine(session, p, reward, { audience, calc, adapter }) {
	const applied = appliedFor(session, p);
	const label = KIND_LABEL[reward.kind] ?? reward.kind;
	let amount = amountOf(reward);
	let line = `${KIND_EMOJI[reward.kind] ?? ''} \`${amount}\`${label}`;
	if (applied && reward.kind !== 'rpp') {
		const recorded = applied.recorded?.[reward.kind] ?? amount;
		if (recorded !== amount) line = `${KIND_EMOJI[reward.kind] ?? ''} \`${recorded}\`${label} ~~\`${amount}\`~~ *(daily cap)*`;
	}
	else if (reward.calc?.cap != null && reward.kind !== 'rpp' && audience !== 'log')
		line += ` [of \`${reward.calc.cap}\` cap]`;
	if (reward.override != null && audience === 'dm')
		line += ` *(override; calculated \`${reward.calculated ?? 0}\`)*`;
	if (calc && adapter?.render?.calcLines) {
		const lines = adapter.render.calcLines(p, reward, session) ?? [];
		if (lines.length) line += `\n${lines.join('\n')}`;
	}
	return line;
}

/// The embed field for one participant
function participantField(session, p, { audience = 'dm', calc = false, adapter = null } = {}) {
	const deco = adapter?.render?.decorateParticipant?.(p, session, { audience }) ?? {};
	const name = `${deco.prefix ?? ''}\`${p.char}\` (Level \`${p.level ?? '?'}\`)`;
	const lines = [`<@${p.user}>`, ...(deco.lines ?? [])];
	if (audience === 'dm' && p.rp && (p.rp.posts || p.rp.length))
		lines.push(`-# RP: \`${p.rp.posts}\` posts, \`${p.rp.length}\` chars${p.rp.days?.length ? `, \`${p.rp.days.length}\` day(s)` : ''}`);
	if (audience !== 'player') {
		for (const reward of rewardsFor(session, p))
			lines.push(`- ${rewardLine(session, p, reward, { audience, calc, adapter })}`);
		const applied = appliedFor(session, p);
		if (applied?.rppOverflow > 0)
			lines.push(`- ${KIND_EMOJI.rpp} \`${applied.rppOverflow}\`RPP *(exp over the daily cap)*`);
	}
	return { name: clip(name, 256), value: clip(lines.join('\n')) };
}

function participantFields(session, opts = {}) {
	const adapter = opts.adapter ?? null;
	const list = adapter?.render?.sort ? adapter.render.sort([...session.participants], session) : session.participants;
	return list.filter(p => p.kind !== 'skip').map(p => participantField(session, p, opts));
}

/// Warning fields; DMs see everything, players only what they can act on
function warningFields(session, audience = 'dm') {
	return Warnings.grouped(session, audience).map(group => ({
		name: clip(`${config.emoji.warn} ${group.severity === 'block' ? 'Blocking' : 'Warning'}: ${group.name}`, 256),
		value: clip(group.lines.map(line => `-# - ${line}`).join('\n')),
	}));
}

/// The automatic decisions an auto-close took, from history
function autoDecisionField(session) {
	const decisions = session.history.filter(h => h.action === 'auto_decision');
	if (!decisions.length) return [];
	const lines = decisions.map(h => `-# - ${h.detail?.prompt}: \`${typeof h.detail?.value === 'string' ? h.detail.value : JSON.stringify(h.detail?.value)}\``);
	return [{ name: 'Automatic decisions', value: clip(lines.join('\n')) }];
}

function linkField(session) {
	const { roleplay, source, transcript } = session.urls ?? {};
	const links = [roleplay && `[Roleplay](${roleplay})`, source && `[Start](${source})`, transcript && `[Transcript](${transcript})`].filter(x => x);
	return links.length ? [{ name: 'Links', value: links.join('\n'), inline: true }] : [];
}

function commentFields(session) {
	return (session.comments ?? []).map(c => ({
		name: `${config.emoji.edit} DM Comment`,
		value: clip(`-# <@${c.by}> <t:${c.at}:f>\n${c.text}`),
	}));
}

function resultField(session) {
	const last = [...session.history].reverse().find(h => h.action === 'status' && ['approved', 'rejected'].includes(h.to));
	if (!last || !['approved', 'rejected'].includes(session.status)) return [];
	const approved = session.status === 'approved';
	const icon = approved ? config.emoji.yes : config.emoji.no;
	const log = (session.messages?.log ?? []).map((url, i) => `[Log${session.messages.log.length > 1 ? ` ${i + 1}` : ''}](${url})`).join(' ');
	const dry = session.dryRun ? ' *(dry run)*' : '';
	return [{ name: `${icon} ${approved ? 'Approved' : 'Rejected'}${dry}`, value: clip(`-# <t:${last.at}:F> ${log}\n<@${last.by}>`) }];
}

/// Spread fields over as many embeds as needed. The first gets the title, the last the footer.
function paginate(base, fields) {
	const embeds = [];
	let current = null, size = 0;
	const start = () => {
		current = new EmbedBuilder();
		if (base.colour != null) current.setColor(base.colour);
		embeds.push(current);
		size = 0;
	};
	start();
	if (base.title) current.setTitle(clip(base.title, 256));
	if (base.description) current.setDescription(clip(base.description, 4096));
	if (base.thumbnail) current.setThumbnail(base.thumbnail);
	size += (base.title?.length ?? 0) + (base.description?.length ?? 0);
	// Discord also limits all embeds of one message together; stop short and point at the file
	let total = size + (base.footer?.length ?? 0);
	const NOTE = { name: '…', value: '-# More than fits in one message; see session.json.' };
	for (const field of fields) {
		const length = field.name.length + field.value.length;
		if (total + length > MESSAGE_CHAR_LIMIT - (NOTE.name.length + NOTE.value.length)) {
			if ((current.data.fields?.length ?? 0) >= FIELDS_PER_EMBED) start();
			current.addFields(NOTE);
			break;
		}
		if ((current.data.fields?.length ?? 0) >= FIELDS_PER_EMBED || size + length > EMBED_CHAR_LIMIT) start();
		current.addFields(field);
		size += length;
		total += length;
	}
	const last = embeds[embeds.length - 1];
	if (base.footer) last.setFooter({ text: clip(base.footer, 2048) });
	if (base.timestamp) last.setTimestamp(base.timestamp * 1000);
	return embeds.slice(0, 10);
}

function title(session, adapter) { return adapter?.render?.title?.(session) ?? `Award: ${session.type}`; }

/// The DM approval message's embeds
function dmEmbeds(session, adapter, { calc = false } = {}) {
	const fields = [
		...participantFields(session, { audience: 'dm', calc, adapter }),
		...warningFields(session, 'dm'),
		...(session.auto ? autoDecisionField(session) : []),
		...linkField(session),
		...(adapter?.render?.extraFields?.(session, 'dm') ?? []),
		...commentFields(session),
		...resultField(session),
	];
	const colour = session.status === 'approved' ? COLOUR.APPROVED
		: session.status === 'rejected' ? COLOUR.REJECTED
		: Warnings.needsAttention(session) ? COLOUR.WARN : null;
	const started = session.startedBy ? `<@${session.startedBy}>` : '*auto-close*';
	return paginate({
		title: title(session, adapter),
		description: `-# Status: \`${session.status}\` · Closed by ${started}${session.dryRun ? ' · **dry run**' : ''}${BR}`,
		thumbnail: adapter?.render?.thumbnail,
		colour,
		footer: 'Logged at',
		timestamp: session.loggedAt,
	}, fields);
}

function button(id, label, emoji, style = ButtonStyle.Secondary, disabled = false) {
	const b = new ButtonBuilder().setCustomId(`award:${id}`).setLabel(label).setStyle(style).setDisabled(!!disabled);
	if (emoji) b.setEmoji(emoji);
	return b;
}

/// The DM approval message's buttons, by status
function dmComponents(session, { calc = false } = {}) {
	const { yes, no, edit, undo } = config.emoji;
	const calcButton = button(`calc:${calc ? 'off' : 'on'}`, calc ? 'Hide calcs' : 'Calcs', '📱');
	if (session.status === 'awaiting_dm') {
		return [new ActionRowBuilder().addComponents(
			button('approve', 'Approve', yes, ButtonStyle.Success, Warnings.isBlocked(session)),
			button('reject', 'Reject', no, ButtonStyle.Danger),
			button('comment', 'Comment', edit),
			calcButton,
			button('edit', 'Edit', edit),
		)];
	}
	if (['approved', 'rejected'].includes(session.status)) {
		return [new ActionRowBuilder().addComponents(
			button('undo', 'Undo', undo, ButtonStyle.Primary),
			button('comment', 'Comment', edit),
			calcButton,
		)];
	}
	return [];
}

/// The closing summary players see while the award waits for a DM
function playerEmbeds(session, adapter, { pending = true } = {}) {
	const xpChan = config.DEV ? config.debug.xpLog : config.chan.xpLog;
	const link = session.messages?.dmApproval;
	const helper = link ? `[@Helper](${link})` : '@Helper';
	const auto = session.auto ? `\n-# Auto-closed when the thread was archived.` : '';
	const description = pending
		? `***Please wait.** A ${helper} will review this as soon as possible. Awards will be posted in <#${xpChan}> once it has been reviewed.*${auto}`
		: `Review the information below.${auto}`;
	const fields = [
		...participantFields(session, { audience: 'player', adapter }),
		...warningFields(session, 'player'),
		...(adapter?.render?.extraFields?.(session, 'player') ?? []),
	];
	return paginate({ title: title(session, adapter), description, thumbnail: adapter?.render?.thumbnail,
					  footer: 'Logged at', timestamp: session.loggedAt }, fields);
}

/// The reward log post. Tells players what to log by hand; RPP is already paid.
function logEmbeds(session, adapter) {
	const approved = session.status === 'approved';
	const icon = approved ? config.emoji.yes : config.emoji.no;
	const kinds = new Set(session.rewards.filter(r => amountOf(r) > 0).map(r => r.kind));
	const instructions = approved
		? Object.entries(LOG_COMMAND).filter(([kind]) => kinds.has(kind))
			.map(([kind, cmd]) => `-# - ${KIND_EMOJI[kind]} \`${cmd} <#>\``).join('\n')
		: '';
	const footerLines = [
		linkField(session)[0]?.value.replace(/\n/g, ' / ') ?? '',
		instructions ? `-# Log your gains in <#${config.chan.xpSpam}>\n${instructions}` : '',
		approved && (session.applied ?? session.dryApplied)?.chars?.some(c => c.rpp > 0) ? `-# RPP has been paid automatically.` : '',
	].filter(x => x);
	const fields = [
		...participantFields(session, { audience: 'log', adapter }),
		...commentFields(session),
		{ name: '** **', value: clip(footerLines.join('\n') || '** **') },
	];
	return paginate({
		title: title(session, adapter),
		description: `${icon} **${adapter?.render?.noun ?? 'Award'} ${approved ? 'Approved' : 'Rejected'}**${session.dryRun ? ' *(dry run)*' : ''}${BR}`,
		thumbnail: adapter?.render?.thumbnail,
		footer: 'Logged at',
		timestamp: session.loggedAt,
	}, fields);
}

module.exports = {
	PING_PREFIX,
	BR,
	COLOUR,
	clip,
	pings,
	amountOf,
	participantField,
	participantFields,
	warningFields,
	paginate,
	dmEmbeds,
	dmComponents,
	playerEmbeds,
	logEmbeds,
};
