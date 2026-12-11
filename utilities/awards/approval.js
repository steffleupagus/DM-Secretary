/// DM approval: posts the approval message (Submit) and handles every `award:<action>` button on it,
/// whatever the award type. The session is read back from the session.json on the message the button sits on.
///
/// Actions: approve, reject, comment, calc (toggle the breakdown), edit (adapter actions, overrides,
/// dev daily reset, builder raw edit), undo. Status moves go through Session.transition; rewards go through
/// the ledger only. Adapter hooks used here:
///   beforeSubmit(session, ctx)        - e.g. post the duel transcript
///   close(session, ctx, embeds)       - post the closing summary where players will see it; returns its URL
///   calculate(session)                - pure; recalculates rewards (keeping DM overrides) after an edit
///   actions: { id: { label, emoji, run(session, ctx) } } - type-specific edits

const { MessageFlags, ModalBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle,
		StringSelectMenuBuilder } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../config/${mod}_config.json`);
const Session = require('./session.js');
const Render = require('./render.js');
const Warnings = require('./warnings.js');
const Mutex = require('../mutexUtils.js');
const Prompt = require('../promptUtils.js');
const MsgUtils = require('../messageUtils.js');
const { createLedger } = require('./ledger.js');
const { createUi, isStaff, isUiId, uiId } = require('./ui.js');

const MODAL_TIME = 10 * 60 * 1000;
const BUSY = 'Someone is already working on this award. Try again in a moment.';

let ledger = null;
function getLedger() { return ledger ??= createLedger(); }
/// Tests can swap in a ledger with stub storage and payer
function setLedger(value) { ledger = value; }

function types() { return require('./types/index.js'); }

function dmChannelId(session) { return (config.DEV || session.dryRun) ? config.debug.dmPing : config.chan.dmPing; }
function logChannelId(session) { return (config.DEV || session.dryRun) ? config.debug.xpLog : config.chan.xpLog; }
function helperPing() { return `<${Render.PING_PREFIX}&${config.role.Helper}>`; }

function dmPayload(session, adapter, { calc = false } = {}) {
	return { content: helperPing(), embeds: Render.dmEmbeds(session, adapter, { calc }), components: Render.dmComponents(session, { calc }) };
}

/*==========*\
|*  SUBMIT  *|
\*==========*/

/// Shared checks the runner adds to every type before the DMs see it
function addRunnerWarnings(session, ctx) {
	if (session.auto) Warnings.add(session, 'AUTO_CLOSED');
	if (session.trigger === 'context') Warnings.add(session, 'FORCE_CLOSED', { user: session.startedBy });
	const closer = session.startedBy;
	if (closer && !session.participants.some(p => p.user === closer)) {
		const helper = ctx.member?.roles?.cache?.has(config.role.Helper);
		Warnings.add(session, 'CLOSED_BY_NON_PARTICIPANT', { user: closer, detail: helper ? 'holds Helper' : 'does not hold Helper' });
	}
}

/// Post the DM approval message with session.json attached, then the players' closing summary
async function submit(session, adapter, ctx) {
	if (adapter.beforeSubmit) await adapter.beforeSubmit(session, ctx);
	addRunnerWarnings(session, ctx);
	Session.transition(session, 'awaiting_dm', session.startedBy);

	const dmChan = ctx.guild.channels.resolve(dmChannelId(session));
	if (!dmChan) throw new Error(`DM approval channel ${dmChannelId(session)} not found`);
	const message = await Session.post(dmChan, session, dmPayload(session, adapter));

	// The award now exists and is waiting for a DM. A failure from here on is only logged:
	// failing the run would leave a live, approvable DM message for a session marked failed.
	try {
		// Closing summary for the players, linking to the DM message
		const embeds = Render.playerEmbeds(session, adapter, { pending: true });
		const url = adapter.close ? await adapter.close(session, ctx, embeds) : null;
		if (ctx.ui.interactive) await ctx.ui.show({ embeds }).catch(() => {});
		session.messages.playerSummary = url ?? null;
		await Session.update(message, session, dmPayload(session, adapter));
	}
	catch (error) {
		console.error(`[award:${session.type}] closing summary failed after submit:`, error);
		await message.reply({ content: `-# The players' closing summary could not be posted: ${error?.message ?? error}`.slice(0, 2000) }).catch(() => {});
	}
	return message;
}

/*===========*\
|*  BUTTONS  *|
\*===========*/

/// Entry point from interactionCreate for every customId starting with `award:`
async function handleButton(interaction) {
	const id = interaction.customId ?? '';
	if (isUiId(id)) return;	// A prompt inside a running pipeline; its own collector handles it
	const [, action, arg] = id.split(':');

	if (!isStaff(interaction.member))
		return interaction.reply({ content: 'Only DM staff can use these buttons.', flags: MessageFlags.Ephemeral });

	switch (action) {
		case 'approve':	return decide(interaction, approve);
		case 'reject':	return decide(interaction, reject);
		case 'undo':	return decide(interaction, undo);
		case 'comment':	return comment(interaction);
		case 'calc':	return toggleCalc(interaction, arg === 'on');
		case 'edit':	return edit(interaction);
		default:
			return interaction.reply({ content: `Unknown award action \`${action}\``, flags: MessageFlags.Ephemeral });
	}
}

function lockKey(message) { return `award:${message.id}`; }

/// Hold the approval message's mutex around fn; tells the DM if it's busy
async function withLock(interaction, message, fn) {
	const key = lockKey(message);
	if (Mutex.test(key)) {
		const reply = { content: BUSY, flags: MessageFlags.Ephemeral };
		return (interaction.deferred || interaction.replied) ? interaction.followUp(reply) : interaction.reply(reply);
	}
	Mutex.lock(key);
	try { return await fn(); }
	finally { Mutex.unlock(key); }
}

async function load(message) {
	const session = await Session.read(message);
	if (!session) throw new Error('This message has no session.json');
	const adapter = types()[session.type];
	if (!adapter) throw new Error(`No adapter for award type ${session.type}`);
	return { session, adapter };
}

async function tellError(interaction, error) {
	console.error('Award action failed:', error);
	const content = `That didn't work: ${error?.message ?? error}`.slice(0, 2000);
	const reply = { content, flags: MessageFlags.Ephemeral };
	await ((interaction.deferred || interaction.replied) ? interaction.followUp(reply) : interaction.reply(reply)).catch(() => {});
}

/// Approve, reject and undo: acknowledge at once, then lock, read, act and save
async function decide(interaction, fn) {
	await interaction.deferUpdate();
	const message = interaction.message;
	return withLock(interaction, message, async () => {
		try {
			const { session, adapter } = await load(message);
			await fn(session, adapter, { interaction, message, guild: interaction.guild, by: interaction.user.id, at: Session.now() });
		}
		catch (error) { await tellError(interaction, error); }
	});
}

async function postLog(session, adapter, guild) {
	const channel = guild.channels.resolve(logChannelId(session));
	if (!channel) throw new Error(`Log channel ${logChannelId(session)} not found`);
	const users = session.participants.filter(p => p.kind !== 'skip').map(p => p.user);
	const content = `${Render.pings(users)}`;
	const posted = await channel.send({ content: content || undefined, embeds: Render.logEmbeds(session, adapter) });
	session.messages.log = [posted.url];
}

/// React to (or clear the bot's reaction on) the message the award started from
async function markSource(session, guild, emoji) {
	const url = session.urls?.source;
	if (!url) return;
	const message = await MsgUtils.getMessageFromURL(guild, url).catch(() => null);
	if (!message) return;
	if (emoji) await message.react(emoji).catch(() => {});
	else await Promise.all([...message.reactions.cache.values()]
		.filter(r => r.me).map(r => r.users.remove(guild.client.user.id).catch(() => {})));
}

/// Approve. The order matters:
///   1. Status check: a second click (or a second DM) finds "approved" and stops here. With the message
///      mutex taken in decide(), this is what makes a double-clicked Approve count once.
///   2. ledger.apply: counts each character's multiplier against its logged day and pays RPP for any
///      exp over the cap. It is safe to retry: a session already in that day's list isn't counted again.
///   3. Save session.json at once, so what was applied is on record even if the log post then fails.
///   4. Log post (tells players to log !xp / !gold), react on the initiative, save again with the log link.
async function approve(session, adapter, { message, guild, by, at }) {
	if (session.status !== 'awaiting_dm') throw new Error(`This award is already ${session.status}`);
	if (Warnings.isBlocked(session)) throw new Error('A blocking warning must be fixed first (see Edit)');

	const applied = await getLedger().apply(session, { at, by, dryRun: !!session.dryRun });
	if (session.dryRun) session.dryApplied = applied;
	for (const c of applied.chars.filter(c => c.capped))
		Warnings.add(session, 'CAP_OVERFLOW', { user: c.user, char: c.char, detail: `${c.rppOverflow} RPP paid for exp over the cap` });
	if (applied.stale) Warnings.add(session, 'STALE_DAY');
	Session.transition(session, 'approved', by);
	// Save straight away, so what the ledger applied is never lost
	await Session.update(message, session, dmPayload(session, adapter));

	await postLog(session, adapter, guild);
	await markSource(session, guild, config.emoji.yes);
	await Session.update(message, session, dmPayload(session, adapter));
}

async function reject(session, adapter, { message, guild, by }) {
	if (session.status !== 'awaiting_dm') throw new Error(`This award is already ${session.status}`);
	Session.transition(session, 'rejected', by);
	await Session.update(message, session, dmPayload(session, adapter));
	await postLog(session, adapter, guild);
	await markSource(session, guild, config.emoji.no);
	await Session.update(message, session, dmPayload(session, adapter));
}

/// Undo an approval or a rejection, back to awaiting_dm:
///   ledger.reverse takes the multiplier back off the logged day and refunds RPP (a rejection applied nothing,
///   so this is a no-op for it), then the log post is deleted, the reaction removed and the cap warnings cleared.
async function undo(session, adapter, { message, guild, by, at }) {
	if (!['approved', 'rejected'].includes(session.status)) throw new Error(`Nothing to undo: the award is ${session.status}`);
	let reversed = null;
	try {
		reversed = await getLedger().reverse(session, { at, by });
	}
	finally {
		// Save even after a partial failure: each refund is marked as it is made, so a retry won't repeat it
		if (!reversed) await Session.update(message, session, dmPayload(session, adapter)).catch(e => console.error(e));
	}
	for (const url of session.messages.log ?? []) {
		const posted = await MsgUtils.getMessageFromURL(guild, url).catch(() => null);
		await posted?.delete().catch(() => {});
	}
	session.messages.log = [];
	await markSource(session, guild, null);
	Warnings.clear(session, 'CAP_OVERFLOW');
	Warnings.clear(session, 'STALE_DAY');
	session.dryApplied = null;
	Session.transition(session, 'awaiting_dm', by, { detail: { undo: reversed?.chars ?? [] } });
	await Session.update(message, session, dmPayload(session, adapter));
}

/// Show or hide the reward breakdown. Only the embeds change; session.json stays as it is.
async function toggleCalc(interaction, calc) {
	await interaction.deferUpdate();
	try {
		const { session, adapter } = await load(interaction.message);
		await interaction.message.edit({ embeds: Render.dmEmbeds(session, adapter, { calc }), components: Render.dmComponents(session, { calc }) });
	}
	catch (error) { await tellError(interaction, error); }
}

/// Show a one-field modal from an interaction and wait for it. Returns { value, submit } or null.
async function textModal(interaction, { title, label, value = '', style = TextInputStyle.Paragraph, max = 1000, id = 'text' }) {
	const customId = `award:modal:${interaction.id}`;
	const modal = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45))
		.addComponents(Prompt.createTextInput({ customId: id, label, style, value: value || null, max, required: false }));
	await interaction.showModal(modal);
	const submit = await interaction.awaitModalSubmit({ time: MODAL_TIME, filter: i => i.customId === customId && i.user.id === interaction.user.id })
		.catch(() => null);
	if (!submit) return null;
	return { value: submit.fields.getTextInputValue(id) ?? '', submit };
}

/// Add a DM comment (shown on the approval message and on the log post if added before approval)
async function comment(interaction) {
	const result = await textModal(interaction, { title: 'DM Comment', label: 'Comment', max: 1000 });
	if (!result) return;
	await result.submit.deferUpdate().catch(() => {});
	const text = result.value.trim();
	if (!text) return;
	const message = interaction.message;
	return withLock(result.submit, message, async () => {
		try {
			const { session, adapter } = await load(message);
			session.comments.push({ by: interaction.user.id, at: Session.now(), text });
			Session.addHistory(session, { by: interaction.user.id, action: 'comment', detail: { text } });
			await Session.update(message, session, dmPayload(session, adapter));
		}
		catch (error) { await tellError(result.submit, error); }
	});
}

/*========*\
|*  EDIT  *|
\*========*/

/// Reward amounts per character and kind, for the audit diff
function rewardSnapshot(session) {
	const out = {};
	for (const r of session.rewards) out[`${r.char} ${r.kind}`] = Render.amountOf(r);
	return out;
}

function diffRewards(before, after) {
	const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
	return keys.filter(k => before[k] !== after[k]).map(k => `${k}: ${before[k] ?? '-'} → ${after[k] ?? '-'}`);
}

function editMenu(adapter, { builder }) {
	const { no, edit, gear } = config.emoji;
	const actions = Object.entries(adapter.actions ?? {}).map(([id, a]) =>
		new ButtonBuilder().setCustomId(uiId(`act:${id}`)).setLabel(a.label).setStyle(ButtonStyle.Secondary).setEmoji(a.emoji ?? edit));
	actions.push(new ButtonBuilder().setCustomId(uiId('override')).setLabel('Override rewards').setStyle(ButtonStyle.Secondary).setEmoji(edit));
	const rows = [new ActionRowBuilder().addComponents(...actions.slice(0, 5))];
	const extra = [];
	if (config.DEV) extra.push(new ButtonBuilder().setCustomId(uiId('resetdaily')).setLabel('Daily reset (dev)').setStyle(ButtonStyle.Secondary).setEmoji('⏰'));
	if (builder) extra.push(new ButtonBuilder().setCustomId(uiId('raw')).setLabel('Raw edit').setStyle(ButtonStyle.Primary).setEmoji(gear));
	extra.push(new ButtonBuilder().setCustomId(uiId('cancel')).setLabel('Cancel').setStyle(ButtonStyle.Secondary).setEmoji(no));
	rows.push(new ActionRowBuilder().addComponents(...extra));
	return rows;
}

/// Edit menu, in an ephemeral reply to the DM who pressed Edit. Every edit follows the same steps:
///   lock the message → read session.json → run the chosen change (adapter action such as Teams/Outcome,
///   a reward override, the dev daily reset, or a builder's raw JSON) → adapter.calculate (pure; keeps
///   overrides) → add a history entry with the reward diff → save session.json and redraw the message.
/// Nothing is saved if the DM cancels or a prompt times out.
async function edit(interaction) {
	const message = interaction.message;
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const ui = createUi(interaction);
	const builder = !!interaction.member?.roles?.cache?.has(config.role.Builder);
	return withLock(interaction, message, async () => {
		try {
			const { session, adapter } = await load(message);
			if (session.status !== 'awaiting_dm') throw new Error(`Undo the ${session.status} result before editing`);
			const choice = await ui.ask({ payload: { content: 'What do you want to change?', components: editMenu(adapter, { builder }) },
										  users: [interaction.user.id], keep: true });
			if (!choice.id || choice.id === 'cancel') {
				await choice.interaction?.deferUpdate().catch(() => {});
				return ui.show({ content: 'Edit cancelled.' });
			}
			const before = rewardSnapshot(session);
			const ctx = { ui, guild: interaction.guild, member: interaction.member, config, edit: true, ephemeral: true, work: {} };
			let label = choice.id;

			if (choice.id.startsWith('act:')) {
				await choice.interaction.deferUpdate().catch(() => {});
				const id = choice.id.slice(4);
				label = id;
				await adapter.actions[id].run(session, ctx);
			}
			else if (choice.id === 'override') {
				await choice.interaction.deferUpdate().catch(() => {});
				if (!await overrideRewards(session, ctx)) return ui.show({ content: 'Edit cancelled.' });
			}
			else if (choice.id === 'resetdaily') {
				await choice.interaction.deferUpdate().catch(() => {});
				const cleared = await getLedger().resetDaily(session);
				Session.addHistory(session, { by: interaction.user.id, action: 'reset_daily', detail: cleared });
				await Session.update(message, session, dmPayload(session, adapter));
				return ui.show({ content: `Daily totals cleared for <t:${session.loggedAt}:D>:\n${cleared.map(c => `- \`${c.char}\`: ${c.cleared}`).join('\n')}` });
			}
			else if (choice.id === 'raw') {
				if (!await rawEdit(session, choice.interaction)) return ui.show({ content: 'Edit cancelled.' });
			}

			if (adapter.calculate) adapter.calculate(session);
			const diff = diffRewards(before, rewardSnapshot(session));
			Session.addHistory(session, { by: interaction.user.id, action: 'edit', detail: { action: label }, diff });
			await Session.update(message, session, dmPayload(session, adapter));
			await ui.show({ content: `Saved.${diff.length ? `\n\`\`\`\n${diff.join('\n')}\n\`\`\``.slice(0, 1900) : ' No reward changed.'}`, embeds: [] });
		}
		catch (error) {
			await ui.show({ content: `That didn't work: ${error?.message ?? error}`.slice(0, 2000), embeds: [] }).catch(() => {});
			if (error?.name !== 'AwardCancelled') console.error('Award edit failed:', error);
		}
	});
}

/// Pick a character, then set its reward overrides in a modal. Blank clears an override.
async function overrideRewards(session, ctx) {
	const chars = session.participants.filter(p => p.kind !== 'skip');
	if (!chars.length) throw new Error('No participants to edit');
	const select = new StringSelectMenuBuilder().setCustomId(uiId('char')).setPlaceholder('Character to override')
		.addOptions(chars.slice(0, 25).map((p, i) => ({ label: p.char.slice(0, 100), description: `Level ${p.level}`, value: String(i) })));
	const pick = await ctx.ui.ask({ payload: { content: 'Whose rewards?', components: [new ActionRowBuilder().addComponents(select)] },
									users: [ctx.ui.user], keep: true });
	if (!pick.interaction) return false;
	const p = chars[Number(pick.values[0])];
	const rewards = session.rewards.filter(r => r.user === p.user && r.char === p.char);
	if (!rewards.length) { await pick.interaction.deferUpdate(); throw new Error(`\`${p.char}\` has no rewards to override`); }

	const customId = `award:modal:${pick.interaction.id}`;
	const modal = new ModalBuilder().setCustomId(customId).setTitle(`Override: ${p.char}`.slice(0, 45));
	for (const r of rewards.slice(0, 5)) {
		modal.addComponents(Prompt.createTextInput({ customId: r.kind, label: `${r.kind} (calculated ${r.calculated ?? 0})`.slice(0, 45),
			placeholder: 'Blank = use the calculated amount', value: r.override != null ? String(r.override) : null, max: 10 }));
	}
	await pick.interaction.showModal(modal);
	const submit = await pick.interaction.awaitModalSubmit({ time: MODAL_TIME, filter: i => i.customId === customId && i.user.id === ctx.ui.user })
		.catch(() => null);
	if (!submit) return false;
	await submit.deferUpdate().catch(() => {});
	for (const r of rewards.slice(0, 5)) {
		const text = submit.fields.getTextInputValue(r.kind)?.trim();
		if (!text) { r.override = null; continue; }
		const value = Number(text);
		if (!Number.isFinite(value) || value < 0) throw new Error(`\`${text}\` is not a valid ${r.kind} amount`);
		r.override = Math.round(value);
	}
	return true;
}

/// Builders only: edit participants and rewards as JSON (when it fits in a modal)
async function rawEdit(session, interaction) {
	const json = JSON.stringify({ participants: session.participants, rewards: session.rewards }, null, 1);
	if (json.length > 4000) {
		await interaction.deferUpdate().catch(() => {});
		throw new Error('Too much data for a modal. Download session.json, edit it, and use a replay instead.');
	}
	const result = await textModal(interaction, { title: 'Raw edit', label: 'participants and rewards (JSON)', value: json, max: 4000 });
	if (!result) return false;
	await result.submit.deferUpdate().catch(() => {});
	let parsed;
	try { parsed = JSON.parse(result.value); }
	catch (e) { throw new Error(`Invalid JSON: ${e.message}`); }
	if (!Array.isArray(parsed?.participants) || !Array.isArray(parsed?.rewards)) throw new Error('Expected { participants: [], rewards: [] }');
	session.participants = parsed.participants;
	session.rewards = parsed.rewards;
	return true;
}

module.exports = {
	submit,
	handleButton,
	setLedger,
	// For tests
	addRunnerWarnings,
	diffRewards,
	approve,
	reject,
	undo,
};
