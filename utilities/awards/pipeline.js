///
/// Closing a session, from the command to the DM approval message (plan §4.2). The same stages run for every type;
/// the type's definition (types/*) fills in how to read and score it.
///
/// Rules the runner guarantees:
///   - Locks are always released, whatever goes wrong.
///   - Errors are reported here (report.js) and never thrown to the caller.
///   - Nothing is paid or charged: that happens when a DM approves.
///   - Once the DM message exists the award is safe, so a later problem is reported but doesn't undo or repeat it.
///
/// `ctx` is the state the stages share:
///   def, type      the type definition and its award type
///   interaction    the command or menu interaction (already deferred), or null for an automatic close
///   channel, client
///   auto           nobody can be asked: use the defaults (§10)
///   force          closed by a moderator from the message menu: skip confirmation and minimums
///   dryRun         test run: post to the debug channel, don't ping, don't touch the session's channel
///   args           extra options for the type
///   sources        [{ channel, start, end, … }]: the channel and its pairs; gather() fills in the message ids
///   raw            whatever gather() read
///   award          the award being built;  preview: a copy with projected daily caps, used for display
///   trace          [{ stage, ms, note }]
///
const { MessageFlags, ButtonStyle } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { STAGE, TYPE, CLOSURE, TEXT } = require('./constants.js');
const { AwardError, wrap } = require('./errors.js');
const { confirm } = require('./confirm.js');
const { createLedger } = require('./ledger.js');
const { report, traceText } = require('./report.js');
const issues = require('./issues.js');
const record = require('./record.js');
const render = require('./render.js');
const store = require('./store.js');
const types = require('./types/index.js');
const ChanUtils = require('../channelUtils.js');
const Mutex = require('../mutexUtils.js');
const Prompt = require('../promptUtils.js');

/// Shortest time between status updates in the reply (ms). Discord limits edits, and quick stages can't be read anyway.
const STATUS_INTERVAL = 1000;
/// How long a debug step waits for a click (ms)
const STEP_TIME = 5 * 60_000;

// ── Stages ──────────────────────────────────────────────────────────────
// Each takes ctx and may return a short note for the trace.

/// Check the channel and start the award
async function resolve(ctx)
{
	await ctx.def.resolveSource?.(ctx, ctx.channel);
	ctx.award = record.createAward({ type: ctx.type, loggedAt: ctx.now, closure: ctx.closure });
}

/// Find the paired channels. A pair that can't be used is noted, not fatal: the rest of the session still counts.
async function findSources(ctx)
{
	const pairs = ctx.def.sources ? await ctx.def.sources(ctx) : await ctx.deps.getPairs(ctx.channel);
	ctx.sources = [{ channel: ctx.channel }];
	for (const channel of pairs)
	{
		// The same channel listed twice would count its RP twice
		if (ctx.sources.some(s => s.channel.id === channel.id))
			continue;
		try
		{
			await ctx.def.resolveSource?.(ctx, channel);
			ctx.sources.push({ channel });
		}
		catch (err)
		{
			issues.add(ctx.award, 'SOURCE.PAIR_MISSING', { channel: channel.id });
		}
	}
	return `${ctx.sources.length} channel(s)`;
}

/// Lock every channel, so the session can't be closed twice. Checking and locking happen without an await between
/// them, so two runs can't both pass the check, and neither can end up holding half of the locks.
function lock(ctx)
{
	const keys = [...new Set(ctx.def.lockKeys?.(ctx) ?? ctx.sources.map(s => s.channel.id))];
	if (keys.some(key => ctx.deps.mutex.test(key)))
		throw new AwardError('LOCKED', { cancel: true });
	for (const key of keys)
		holdLock(ctx, key);
}

/// Take one lock and remember it, so the runner releases it
function holdLock(ctx, key)
{
	ctx.deps.mutex.lock(key);
	ctx.locks.push(key);
}

/// Read the roleplay, then record which messages it came from
async function gather(ctx)
{
	const note = await ctx.def.gather(ctx);
	ctx.award.sources = ctx.sources.map(({ channel, start = null, end = null, roleplay = null, transcript = null, truncated = false }) =>
		({ channel: channel.id, start, end, roleplay, transcript, truncated }));
	// Paired channels: one award, but one log post per player (§12)
	ctx.award.split = ctx.sources.length > 1;
	if (ctx.award.split && ctx.type !== TYPE.DUEL)
		issues.add(ctx.award, 'SOURCE.SPLIT', { count: ctx.sources.length });
	return note;
}

/// Note how the session was closed, then run the type's own checks
async function validate(ctx)
{
	const { award, closure } = ctx;
	// A table's DM counts as involved without playing a character, so a type can decide this itself
	closure.involved = ctx.def.isInvolved?.(ctx) ?? award.participants.some(p => p.user === closure.by);
	if (closure.mode === CLOSURE.ARCHIVE)
		issues.add(award, 'CLOSE.AUTO');
	else if (closure.by && !closure.involved)
		issues.add(award, 'CLOSE.UNINVOLVED', { user: closure.by });
	if (ctx.force)
		issues.add(award, 'CLOSE.FORCED');
	return ctx.def.validate?.(ctx);
}

/// Work out the rewards, then check the whole award, so bad data never reaches the DMs
async function calculate(ctx)
{
	await ctx.def.calculate(ctx.award);
	record.validate(ctx.award);
}

/// Work out how the daily caps would split the rewards if this were approved now. Only for display: the real split is
/// made on approval, and may differ if other awards are approved first.
async function preview(ctx)
{
	const { award, issues: found } = await ctx.deps.ledger.preview(ctx.award);
	ctx.preview = award;
	for (const target of [ctx.award, ctx.preview])
	{
		for (const { code, data } of found)
			issues.add(target, code, data);
		issues.refresh(target);
	}
}

/// Post the award for approval. The last page holds award.json, and its message id becomes the award's id.
async function postDM(ctx)
{
	// DEV has its own approval channel, and a dry run goes to the type's debug channel
	const channelId = ctx.dryRun ? config.debug[ctx.type] : config.DEV ? config.debug.dmPing : config.chan.dmPing;
	const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
	if (!channel)
		throw new AwardError('NO_DM_CHANNEL', { cause: { channelId } });

	const { award } = ctx;
	const pages = render.dmPages(ctx.preview, ctx.def.render);
	// A dry run outside DEV is only for comparing amounts, so it gets no buttons: they would charge and pay for real
	const buttons = ctx.dryRun && !config.DEV ? [] : render.dmComponents(award, ctx.def.command);
	ctx.view = { embeds: [pages.pop()], components: [...buttons, ...(await ctx.def.render?.extraComponents?.(ctx) ?? [])] };
	// One ping, on the first message. Types can add roles of their own. DEV and dry runs share the real server, so there a ~
	// instead of the @ shows the same text without pinging anyone.
	const roles = [config.role.Helper, config.role.Staff, ...(ctx.def.pingRoles ?? [])];
	const mark = ctx.dryRun || config.DEV ? '~' : '@';
	const ping = { content: roles.map(r => `<${mark}&${r}>`).join(' ') };

	const early = [];
	try
	{
		for (const page of pages)
			early.push(await channel.send({ ...(early.length ? {} : ping), embeds: [page] }));
		award.messages.pages = early.map(m => ({ channel: channelId, id: m.id }));
		ctx.message = await store.create(channel, award, { ...(early.length ? {} : ping), ...ctx.view });
	}
	catch (err)
	{
		// Pages without the one that has the buttons are useless, and the command will be run again
		await Promise.all(early.map(m => m.delete().catch(console.error)));
		throw err;
	}
	// The DM buttons lock this id too, so a quick click is refused until the final save in finish() is done
	holdLock(ctx, ctx.message.id);
	award.messages.dm = { channel: channelId, id: ctx.message.id };
	return render.link(channelId, ctx.message.id);
}

/// Post the "pending review" summary in every source channel (a dry run shows it only to the person testing)
async function postPlayer(ctx)
{
	const failed = [];
	for (const embed of render.playerPages(ctx.preview, ctx.def.render))
	{
		if (ctx.dryRun)
		{
			await ctx.interaction?.followUp({ embeds: [embed], flags: MessageFlags.Ephemeral });
			continue;
		}
		for (const { channel } of ctx.sources)
		{
			// One channel failing must not keep the summary from the others
			try { ctx.award.messages.player.push({ channel: channel.id, id: (await channel.send({ embeds: [embed] })).id }); }
			catch (err) { failed.push({ channel: channel.id, error: err?.message ?? String(err) }); }
		}
	}
	if (failed.length)
		throw new AwardError('UNKNOWN', { cause: { failed } });
}

/// The type's own ending for each channel: scene break, resetting the duel button, archiving again
async function closeSources(ctx)
{
	if (ctx.dryRun)
		return 'skipped';
	for (const source of ctx.sources)
		await ctx.def.closeSource?.(ctx, source);
}

/// The stages in order. `soft` ones run after the award is posted: a failure is reported and the rest still runs.
const STAGES = [
	{ key: 'RESOLVE',     run: resolve },
	{ key: 'SOURCES',     run: findSources },
	{ key: 'LOCK',        run: lock },
	{ key: 'GATHER',      run: gather },
	{ key: 'IDENTIFY',    run: (ctx) => ctx.def.identify(ctx) },
	{ key: 'VALIDATE',    run: validate },
	{ key: 'OUTCOME',     run: (ctx) => ctx.def.outcome?.(ctx) },
	{ key: 'CALCULATE',   run: calculate },
	{ key: 'PREVIEW',     run: preview },
	{ key: 'CONFIRM',     run: (ctx) => confirm(ctx, ctx.deps.ask) },
	{ key: 'POST_DM',     run: postDM },
	{ key: 'POST_PLAYER', run: postPlayer, soft: true },
	{ key: 'CLOSE',       run: closeSources, soft: true },
];

// ── Runner ──────────────────────────────────────────────────────────────

/// Show the stage in the command's reply, unless the last update was a moment ago
async function showStatus(ctx, key)
{
	if (!ctx.interaction || Date.now() - ctx.lastStatus < STATUS_INTERVAL)
		return;
	ctx.lastStatus = Date.now();
	// Only cosmetic, so a failed update never stops the run
	await ctx.interaction.editReply({ content: STAGE[key], embeds: [], components: [] }).catch(console.error);
}

/// Debug settings, checked before each stage: { step, stopAt, failAt }
///   step    wait for a click before every stage
///   stopAt  cancel before this stage;  failAt  fail in this stage, to test the error reports
async function checkpoint(ctx, key)
{
	const { step, stopAt, failAt } = ctx.debug;
	if (stopAt === key)
		throw new AwardError('DEBUG_STOP', { cancel: true });
	if (failAt === key)
		throw new Error(`Test failure in ${key}`);
	if (!step || !ctx.interaction)
		return;

	const message = await ctx.interaction.followUp({
		content: `Next: \`${key}\``,
		components: [Prompt.createButtonRow([
			{ style: ButtonStyle.Primary, emoji: config.emoji.next, label: 'Next', custom_id: 'next' },
			{ style: ButtonStyle.Danger, emoji: config.emoji.no, label: 'Stop', custom_id: 'stop' },
		])],
		flags: MessageFlags.Ephemeral,
	});
	// No click in time counts as Stop, so a forgotten test run doesn't keep its locks
	const click = await message.awaitMessageComponent({ time: STEP_TIME }).catch(() => null);
	await click?.update({ content: `\`${key}\``, components: [] });
	if (click?.customId !== 'next')
		throw new AwardError('DEBUG_STOP', { cancel: true });
}

/// Run one stage, adding it to the trace whether it works or not
async function runStage(ctx, { key, run, soft = false })
{
	ctx.stage = key;
	const started = performance.now();
	let note = null;
	try
	{
		await checkpoint(ctx, key);
		await showStatus(ctx, key);
		note = await run(ctx) ?? null;
	}
	catch (err)
	{
		const error = wrap(err);
		note = `${error.cancel ? 'stopped' : 'failed'}: ${error.code}`;
		if (!soft || error.cancel)
			throw error;
		// The award is already posted, so the players don't need to hear about it or try again
		await report(ctx, error, { quiet: true });
	}
	finally
	{
		ctx.trace.push({ stage: key, ms: Math.round(performance.now() - started), note });
	}
}

/// Save the message ids collected since the DM message was posted, and tell the user it worked
async function finish(ctx)
{
	try { await store.write(ctx.message, ctx.award, ctx.view); }
	// The first save still holds a complete award; only the ids of the players' summaries are missing
	catch (err) { await report(ctx, err, { quiet: true }); }

	const done = ctx.dryRun
		? `**Dry run finished**: ${render.link(ctx.message.channelId, ctx.message.id)}\n\`\`\`\n${traceText(ctx.trace)}\n\`\`\``
		: TEXT.INSTRUCT.SENT;
	await ctx.interaction?.editReply({ content: done, embeds: [], components: [] }).catch(console.error);
}

///
/// Close a session of the given type and post it for approval.
///   options  { interaction | channel + client, mode, by, auto, force, dryRun, args, debug, until }: see ctx at the top.
///            `mode` is how it was closed (CLOSURE) and `by` the user id, both taken from the interaction if missing.
///            `until` is the last stage to run (STAGES); shadow mode stops before anything is posted.
///   deps     replacements for tests: { ledger, mutex, getPairs, ask }
/// → { ok, award, preview, message, trace, error }. Errors have already been reported.
///
async function close(name, options = {}, deps = {})
{
	const { interaction = null } = options;
	const def = types.get(name);
	const mode = options.mode ?? (!interaction ? CLOSURE.ARCHIVE
		: interaction.isContextMenuCommand?.() ? CLOSURE.CONTEXT : CLOSURE.COMMAND);
	const now = Date.now();
	const ctx = {
		def, type: def.type, interaction, now,
		channel: options.channel ?? interaction?.channel,
		client: options.client ?? interaction?.client,
		auto: options.auto ?? !interaction,
		force: options.force ?? false,
		dryRun: options.dryRun ?? false,
		args: options.args ?? {},
		debug: options.debug ?? {},
		closure: { mode, by: options.by ?? interaction?.user.id ?? null, at: now, involved: false },
		sources: [], raw: null, award: null, preview: null, message: null, view: null,
		trace: [], locks: [], stage: null, lastStatus: 0,
		deps: { ledger: deps.ledger ?? createLedger(), mutex: deps.mutex ?? Mutex,
				getPairs: deps.getPairs ?? ChanUtils.getPairedRPChannel, ask: deps.ask },
	};

	let error = null;
	try
	{
		for (const stage of STAGES)
		{
			await runStage(ctx, stage);
			if (stage.key === options.until)
				break;
		}
		// Without a DM message there is nothing to save and nobody to tell
		if (ctx.message)
			await finish(ctx);
	}
	catch (err)
	{
		error = await report(ctx, err);
	}
	finally
	{
		for (const key of ctx.locks)
			ctx.deps.mutex.unlock(key);
	}
	return { ok: !error, award: ctx.award, preview: ctx.preview, message: ctx.message, trace: ctx.trace, error };
}

module.exports = { close, STAGES: STAGES.map(s => s.key) };
