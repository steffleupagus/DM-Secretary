///
/// What the DMs' buttons do to a posted award (plan §9): approve, reject, reopen, undo, note, override, calcs and
/// inspect. What they ask first is in ask.js, the override itself in edits.js, and the award's other messages in
/// notes.js.
///
/// Every action that changes an award runs the same way (handle → runLocked): lock the DM message, read award.json from a
/// fresh copy of it, check that the action fits the award's status, do the work, then save the award and its embed
/// together. The lock and the status check are what make a double click harmless.
///
/// Approve and undo have side effects that can't be rolled back (daily caps, RPP, log posts), so they first save the
/// award as 'applying' / 'reverting'. If they are cut short, by an error or a restart, the award stays that way and
/// the same button carries on from there. Every step can be repeated without doing anything twice.
///
/// `ctx` is the state of one click:
///   def, type      the type definition and its award type
///   action         the action's key in ACTIONS
///   click          the click itself
///   interaction    what replies go to: the click, or for a note the pop-up it opened. Also client and channel
///   message        the DM message that holds award.json
///   award          the award, changed in place by the action;  before: a copy of it as it was read
///   answer         what the DM chose or typed, from the action's question in ask.js
///   lock           the id of the message while it is locked by this click
///   deps           { ledger, payout, mutex, askReason, askNote, askOverride }
///
const { MessageFlags } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { STATUS, SEVERITY } = require('./constants.js');
const { AwardError } = require('./errors.js');
const { createLedger } = require('./ledger.js');
const { createPayout, payerFor } = require('./payout.js');
const { calcPages, inspectPages } = require('./details.js');
const { override, recalculate, explain } = require('./edits.js');
const { report } = require('./report.js');
const { soft, postLog, deleteLog, updateLog, updateNotes, updatePosts } = require('./notes.js');
const ask = require('./ask.js');
const issues = require('./issues.js');
const record = require('./record.js');
const render = require('./render.js');
const store = require('./store.js');
const types = require('./types/index.js');
const Mutex = require('../mutexUtils.js');


// ── Helpers ─────────────────────────────────────────────────────────────

/// Add (or remove) ✅ on the message each source's RP starts at. The message may be gone, so this is never fatal.
async function markSources(ctx, approved)
{
	for (const { channel, start } of ctx.award.sources.filter(s => s.start))
		await soft(ctx, async () =>
		{
			const message = await store.pointer.resolve(ctx.client, store.pointer.fromIds(channel, start));
			if (approved)
				await message.react(config.emoji.yes);
			else
				// Only our own reaction; nothing to do if it isn't there
				await message.reactions.resolve(config.emoji.yes)?.users.remove();
		});
}

/// Add the issues the ledger returned, then rebuild the ones that follow from caps and choices
function updateIssues(award, found = [])
{
	for (const { code, data } of found)
		issues.add(award, code, data);
	issues.refresh(award);
}

///
/// The award as DMs see it: while it waits for approval, a copy with the projected daily caps. They are only shown,
/// never saved.
///
async function projected({ award, deps })
{
	if (award.status !== STATUS.PENDING)
		return award;
	const preview = await deps.ledger.preview(award);
	updateIssues(preview.award, preview.issues);
	return preview.award;
}

/// Show embeds only to the DM who clicked, one message each
async function showPrivately({ interaction }, embeds)
{
	for (const embed of embeds)
		await interaction.followUp({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

// ── Actions ─────────────────────────────────────────────────────────────

/// Charge the daily caps, pay the RPP and tell the players
async function approve(ctx)
{
	const { award, deps } = ctx;
	const { issues: found } = await deps.ledger.apply(award);
	// Payment needs the ledger's record of each entry, so it always comes second
	await deps.payout.pay(award);
	updateIssues(award, found);
	await postLog(ctx);
	await markSources(ctx, true);
	award.status = STATUS.APPROVED;
}

/// Take back everything approve did. Manual changes and NPC / Level 20 choices are kept for approving again.
async function undo(ctx)
{
	const { award, deps } = ctx;
	// The opposite order: the ledger refuses to forget an entry whose RPP is still marked as paid
	await deps.payout.reverse(award);
	const { issues: found } = await deps.ledger.revert(award);
	updateIssues(award, found);
	await deleteLog(ctx);
	await markSources(ctx, false);
	award.status = STATUS.PENDING;
}

/// Turn the award down. Nothing was charged or paid yet, so this only records it and tells the players.
async function reject(ctx)
{
	const { award, interaction, answer } = ctx;
	// Saved as a note, so it shows wherever notes do. The mark lets reopen remove it.
	if (answer.reason)
		award.comments.push({ user: interaction.user.id, text: answer.reason, at: Date.now(), reject: true });
	award.status = STATUS.REJECTED;
	if (!answer.silent)
		await postLog(ctx);
}

/// Put a rejected award back up for approval (§16.17), with its rewards worked out again. The RP isn't read again.
async function reopen(ctx)
{
	const { award, def } = ctx;
	await recalculate(def, award);
	award.comments = award.comments.filter(c => !c.reject);
	award.status = STATUS.PENDING;
	updateIssues(award);
	record.validate(award);
	// Last, so that a problem above leaves the rejection as it was
	await deleteLog(ctx);
}

/// Add a DM's note, to the notes post and to the players' posts
async function note(ctx)
{
	const { award, interaction, answer } = ctx;
	award.comments.push({ user: interaction.user.id, text: answer.text, at: Date.now() });
	await updateNotes(ctx);
	await updateLog(ctx);
}

/// Change an amount (edits.js), and add the change and its reason to the notes post
async function change(ctx)
{
	await override(ctx);
	await updateNotes(ctx);
}

/// Show the clicker how the amounts were worked out
async function calcs(ctx)
{
	await showPrivately(ctx, calcPages(await projected(ctx), render.headingOf, await explain(ctx.def, ctx.award)));
}

/// Show the clicker what happened to the award
async function inspect(ctx)
{
	await showPrivately(ctx, inspectPages(ctx.award));
}

/// The statuses in which nothing is half done
const SETTLED = [STATUS.PENDING, STATUS.APPROVED, STATUS.REJECTED];

///
/// Action → how it runs. The key is the button's customId part, and the name in the award's history.
///   from       the status(es) it works on
///   marker     the status saved before its side effects start; the action also accepts this one, to resume
///   ask        asks the DM something first → ctx.answer
///   popUp      true = `ask` answers the click with a pop-up
///   view       true = only shows something: no lock, nothing saved
///
const ACTIONS = {
	approve:  { from: [STATUS.PENDING], marker: STATUS.APPLYING, run: approve },
	undo:     { from: [STATUS.APPROVED], marker: STATUS.REVERTING, run: undo },
	reject:   { from: [STATUS.PENDING], run: reject, ask: ctx => ctx.deps.askReason(ctx) },
	reopen:   { from: [STATUS.REJECTED], run: reopen },
	override: { from: [STATUS.PENDING], run: change, ask: ctx => ctx.deps.askOverride(ctx) },
	note:     { from: SETTLED, run: note, ask: ctx => ctx.deps.askNote(ctx), popUp: true },
	calcs:    { from: SETTLED, run: calcs, view: true },
	inspect:  { from: SETTLED, run: inspect, view: true },
};

// ── Saving ──────────────────────────────────────────────────────────────

/// Save the award and redraw the DM message from it
async function save(ctx)
{
	const { award, def, message } = ctx;
	const pages = render.dmPages(await projected(ctx), def.render);
	const last = pages.pop();
	await updatePosts(ctx, award.messages.pages, pages.map(embed => ({ embed })), message.channel);
	const components = [...render.dmComponents(award, def.command), ...(await def.render?.extraComponents?.(ctx) ?? [])];
	await store.write(message, award, { embeds: [last], components });
}

// ── Running an action ───────────────────────────────────────────────────

/// Refuse an action that doesn't fit the award as it is now (the button may be out of date)
function checkAllowed(award, { from, marker }, action)
{
	if (!from.includes(award.status) && award.status !== marker)
		throw new AwardError('WRONG_STATUS', { cancel: true });
	// The button is disabled too. A resumed approval was checked when it started.
	if (action === 'approve' && award.status === STATUS.PENDING && issues.has(award, SEVERITY.BLOCK))
		throw new AwardError('BLOCKED', { cancel: true });
}

/// Clean up after a failed action. `before` is the award as it was read.
async function recover(ctx, marker, before)
{
	const { award } = ctx;
	if (ctx.started)
	{
		// Save how far it got, so the next click carries on from there. If this fails too, the marker saved at the
		// start still lets it resume.
		award.status = marker;
		award.history = before.history;
		await soft(ctx, () => save(ctx));
	}
	else
	{
		// A rejection that couldn't be saved: the award is still pending, so don't leave its log post behind
		if (before.status === STATUS.PENDING)
			await soft(ctx, () => deleteLog(ctx));
		// A note or change that couldn't be saved: show only what was there before, or remove a post that was new
		if (render.notesOf(award).length !== render.notesOf(before).length)
			await updateNotes(ctx, before);
	}
}

/// Read the award from a fresh copy of the DM message (the click carries the message as it was then), and check that
/// the action fits it
async function load(ctx, action)
{
	const { customId, message } = ctx.click;
	const pointer = store.pointer.fromCustomId(customId);
	ctx.message = pointer ? await store.pointer.resolve(ctx.client, pointer) : await store.refresh(message);
	ctx.award = await store.read(ctx.message, { parse: record.parse });
	checkAllowed(ctx.award, action, ctx.action);
}

///
/// Run an action that changes the award: lock the DM message, read the award, do the work and save it.
/// A lock taken here is remembered in ctx.lock, for handle to release.
///
async function runLocked(ctx, action)
{
	const { click, deps } = ctx;
	// Nothing may be awaited between checking the lock and taking it, or two clicks could both pass
	const pointer = store.pointer.fromCustomId(click.customId);
	const id = pointer ? store.pointer.decode(pointer).messageId : click.message.id;
	if (deps.mutex.test(id))
		throw new AwardError('LOCKED', { cancel: true });
	deps.mutex.lock(id);
	ctx.lock = id;

	// Read it now that nobody else can change it, even if it was read before asking something
	await load(ctx, action);
	const { award } = ctx;
	ctx.before = record.clone(award);
	if (action.marker)
	{
		// Write-ahead. The embed is left alone, because its text for this status says the action was interrupted.
		// The button stays enabled: after a restart it is the only way to continue.
		award.status = action.marker;
		await store.write(ctx.message, award, { components: render.dmComponents(award, ctx.def.command) });
		ctx.started = true;
	}
	await action.run(ctx);

	award.history.push({ at: Date.now(), user: click.user.id, action: ctx.action, diff: record.diff(ctx.before, award) });
	await save(ctx);
}

///
/// Handle a click on one of an award's buttons: '<command>.<action>', plus ':<pointer>' when the button isn't on the
/// DM message itself (store.pointer). Whoever can see the button may use it: the DM channel is staff only.
///   name  the registered type (types/index.js), as for pipeline.close
///   deps  replacements for tests, see ctx at the top
/// → { ok, award, error }. Errors have already been reported.
///
async function handle(name, interaction, deps = {})
{
	const def = types.get(name);
	const ledger = deps.ledger ?? createLedger();
	const [button] = interaction.customId.split(':');
	const ctx = {
		def, type: def.type, action: button.slice(button.indexOf('.') + 1), click: interaction, interaction,
		client: interaction.client, channel: interaction.channel,
		message: null, award: null, before: null, answer: null, lock: null, started: false,
		deps: { ...ask, mutex: Mutex, payout: createPayout({ ledger, payer: payerFor() }), ...deps, ledger },
	};
	// report.js shows this as the stage
	ctx.stage = ctx.action;

	let error = null;
	const action = Object.hasOwn(ACTIONS, ctx.action) ? ACTIONS[ctx.action] : null;
	try
	{
		// Discord gives 3 seconds to respond to a click. A pop-up is itself the response, and must be the first.
		if (!action?.popUp)
			await interaction.deferUpdate();
		if (!action)
			throw new TypeError(`Unknown award action ${interaction.customId}`);
		// Check before asking too, so nobody answers questions for nothing. There is no time for it before a pop-up.
		if (action.view || (action.ask && !action.popUp))
			await load(ctx, action);
		ctx.answer = await action.ask?.(ctx) ?? null;
		if (action.view)
			await action.run(ctx);
		else
			await runLocked(ctx, action);
	}
	catch (err)
	{
		// Reported first, so the attached award shows the moment it failed. Quiet, because report.js would answer by
		// editing the reply, and here that is the DM message.
		error = await report(ctx, err, { quiet: true });
		if (ctx.before)
			await recover(ctx, action.marker, ctx.before);
		// Someone who cancelled knows it already
		if (error.code !== 'CANCELED')
			await ctx.interaction.followUp({ content: error.userMessage, flags: MessageFlags.Ephemeral }).catch(console.error);
	}
	finally
	{
		// Only a lock taken here: a refused click must not release someone else's
		if (ctx.lock)
			ctx.deps.mutex.unlock(ctx.lock);
	}
	return { ok: !error, award: ctx.award, error };
}

module.exports = { handle };
