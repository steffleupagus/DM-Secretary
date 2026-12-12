///
/// What the DMs' buttons do to a posted award (plan §9): approve, reject, reopen and undo.
///
/// Every action runs the same way (handle): lock the DM message, read award.json from a fresh copy of it, check that
/// the action fits the award's status, do the work, then save the award and its embed together. The lock and the
/// status check are what make a double click harmless.
///
/// Approve and undo have side effects that can't be rolled back (daily caps, RPP, log posts), so they first save the
/// award as 'applying' / 'reverting'. If they are cut short, by an error or a restart, the award stays that way and
/// the same button carries on from there. Every step can be repeated without doing anything twice.
///
/// `ctx` is the state of one click:
///   def, type      the type definition and its award type
///   action         the action's key in ACTIONS
///   interaction, client, channel
///   message        the DM message that holds award.json
///   award          the award, changed in place by the action
///   answer         what the DM chose (reject only): { reason, silent }
///   deps           { ledger, payout, mutex, askReason }
///
const { MessageFlags, ModalBuilder, RESTJSONErrorCodes, TextInputStyle } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { STATUS, SEVERITY, TEXT } = require('./constants.js');
const { AwardError } = require('./errors.js');
const { createLedger } = require('./ledger.js');
const { clip } = require('./layout.js');
const { createPayout } = require('./payout.js');
const { report } = require('./report.js');
const issues = require('./issues.js');
const record = require('./record.js');
const render = require('./render.js');
const store = require('./store.js');
const types = require('./types/index.js');
const Mutex = require('../mutexUtils.js');
const Prompt = require('../promptUtils.js');

/// How long a DM has for the reject menu, and again for typing the reason (ms). Together they must stay under the
/// 15 minutes Discord lets us respond to one click.
const ASK_TIME = 5 * 60_000;
/// Discord's errors for something that is already deleted
const GONE = [RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel];
/// Where the players' reward posts go. DEV has its own channel.
const LOG_CHANNEL = config.DEV ? config.debug.xpLog : config.chan.xpLog;

// ── Helpers ─────────────────────────────────────────────────────────────

/// Do something that isn't worth failing the action for. A problem only goes to the debug channel.
async function soft(ctx, run)
{
	try { await run(); }
	catch (err) { await report(ctx, err, { quiet: true }); }
}

/// Delete one of our messages by its saved { channel, id }. Already gone counts as done; other errors are thrown.
async function deleteMessage(client, ref)
{
	try
	{
		const channel = await client.channels.fetch(ref.channel);
		await channel.messages.delete(ref.id);
	}
	catch (err)
	{
		if (!GONE.includes(err?.code))
			throw err;
	}
}

/// Post the result in the XP log. The ids are kept in award.messages.log so it can be deleted again.
async function postLog(ctx)
{
	const { award, def, client } = ctx;
	const posts = render.logPosts(award, def.render).flatMap(({ user, embeds }) => embeds.map(embed => ({ user, embed })));
	const channel = await client.channels.fetch(LOG_CHANNEL);
	// The order is always the same, so a resumed approval skips as many as were already sent
	for (const { user, embed } of posts.slice(award.messages.log.length))
	{
		const { id } = await channel.send({ embeds: [embed] });
		award.messages.log.push({ channel: LOG_CHANNEL, id, user });
	}
}

/// Delete the award's XP log posts, forgetting each one as it goes so a retry doesn't start over
async function deleteLog({ award, client })
{
	while (award.messages.log.length)
	{
		await deleteMessage(client, award.messages.log.at(-1));
		award.messages.log.pop();
	}
}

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

// ── Asking for a reject reason ──────────────────────────────────────────

///
/// Ask the DM how to reject: with a typed reason, without one, or without telling the players. The menu is visible
/// only to them, and nothing is locked while they decide. Cancelling or not answering stops the action.
/// → { reason, silent }
///
async function askReason({ interaction })
{
	const { TITLE, PROMPT, INPUT, OPTIONS } = TEXT.REJECT;
	const menu = await interaction.followUp({
		content: PROMPT,
		// No dot in the id: interactionCreate would take the part before it for a command name
		components: [Prompt.createSelectRow('rejectReason', [...OPTIONS], 1, 1, PROMPT)],
		flags: MessageFlags.Ephemeral,
	});
	try
	{
		const choice = await menu.awaitMessageComponent({ time: ASK_TIME }).catch(() => null);
		const value = choice?.values[0] ?? 'cancel';
		if (value !== 'explain')
		{
			await choice?.deferUpdate();
			if (value === 'cancel')
				throw new AwardError('CANCELED', { cancel: true });
			return { reason: null, silent: value === 'silent' };
		}

		// The id is unique to this click, so an abandoned pop-up from an earlier one can't answer for it
		const customId = `rejectReason-${choice.id}`;
		const input = Prompt.createTextInput({ customId: 'reason', label: INPUT, style: TextInputStyle.Paragraph,
											   required: true, min: 1, max: 900 });
		await choice.showModal(new ModalBuilder().setCustomId(customId).setTitle(TITLE).addComponents(input));
		// Closing the pop-up sends nothing, so that ends up here as a timeout
		const answer = await choice.awaitModalSubmit({ time: ASK_TIME, filter: i => i.customId === customId }).catch(() => null);
		if (!answer)
			throw new AwardError('CANCELED', { cancel: true });
		await answer.deferUpdate();
		return { reason: answer.fields.getTextInputValue('reason'), silent: false };
	}
	finally
	{
		// Remove the menu whatever the answer was
		await interaction.deleteReply(menu.id).catch(console.error);
	}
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
	await def.calculate(award);
	award.comments = award.comments.filter(c => !c.reject);
	award.status = STATUS.PENDING;
	updateIssues(award);
	record.validate(award);
	// Last, so that a problem above leaves the rejection as it was
	await deleteLog(ctx);
}

///
/// Action → how it runs. The key is the button's customId part, and the name in the award's history.
///   from    the status it works on
///   marker  the status saved before its side effects start; the action also accepts this one, to resume
///   ask     asks the DM something first → ctx.answer
///
const ACTIONS = {
	approve: { from: STATUS.PENDING, marker: STATUS.APPLYING, run: approve },
	undo:    { from: STATUS.APPROVED, marker: STATUS.REVERTING, run: undo },
	reject:  { from: STATUS.PENDING, run: reject, ask: ctx => ctx.deps.askReason(ctx) },
	reopen:  { from: STATUS.REJECTED, run: reopen },
};

// ── Saving ──────────────────────────────────────────────────────────────

/// Show the earlier pages of a large award, whose last page is the DM message itself. The number of pages can change.
async function updatePages(ctx, embeds)
{
	const { award, client, message } = ctx;
	const refs = award.messages.pages;
	for (const [i, embed] of embeds.entries())
		await soft(ctx, async () =>
		{
			if (refs[i])
				await (await store.pointer.resolve(client, store.pointer.fromIds(refs[i].channel, refs[i].id))).edit({ embeds: [embed] });
			else
				// Discord can't insert a message above, so an extra page ends up below; its title has the page number
				refs.push({ channel: message.channelId, id: (await message.channel.send({ embeds: [embed] })).id });
		});
	for (const ref of refs.splice(embeds.length))
		await soft(ctx, () => deleteMessage(client, ref));
}

/// Save the award and redraw the DM message from it
async function save(ctx)
{
	const { award, def, deps, message } = ctx;
	// While it waits for approval, DMs see the projected caps. They are only shown, never saved.
	let shown = award;
	if (award.status === STATUS.PENDING)
	{
		const preview = await deps.ledger.preview(award);
		shown = preview.award;
		updateIssues(shown, preview.issues);
	}
	const pages = render.dmPages(shown, def.render);
	const last = pages.pop();
	await updatePages(ctx, pages);
	const components = [...render.dmComponents(award, def.command), ...(await def.render?.extraComponents?.(ctx) ?? [])];
	await store.write(message, award, { embeds: [last], components });
}

/// Post what the action changed to the debug channel, with a copy of award.json in case the DM message is ever
/// deleted (§16.10)
async function logAction(ctx, entry)
{
	const { award, action, client, message, type } = ctx;
	const changes = entry.diff.map(({ path, from, to }) => `${path}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`).join('\n');
	const channel = await client.channels.fetch(config.debug[type]);
	await channel.send({
		embeds: [{
			title: `${config.emoji.gear} ${TEXT.VIEW.LABEL[type]}: ${action}`,
			// ``` in a name or note would end the code block early
			description: `${render.link(message.channelId, message.id)} by <@${entry.user}>\n`
						 + `\`\`\`\n${clip(changes.replaceAll('```', '\'\'\''), 3500) || 'No changes'}\n\`\`\``,
		}],
		files: [store.toFile(award)],
		allowedMentions: { parse: [] },		// The name is for reading: don't ping anyone
	});
}

// ── Running an action ───────────────────────────────────────────────────

/// Refuse an action that doesn't fit the award as it is now (the button may be out of date)
function checkAllowed(award, { from, marker }, action)
{
	if (award.status !== from && award.status !== marker)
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
	else if (before?.status === STATUS.PENDING)
		// A rejection that couldn't be saved: the award is still pending, so don't leave its log post behind
		await soft(ctx, () => deleteLog(ctx));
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
	const pointer = store.pointer.fromCustomId(interaction.customId);
	const ctx = {
		def, type: def.type, action: button.slice(button.indexOf('.') + 1), interaction,
		client: interaction.client, channel: interaction.channel,
		message: null, award: null, answer: null, started: false,
		deps: { ledger, payout: deps.payout ?? createPayout({ ledger }), mutex: deps.mutex ?? Mutex,
				askReason: deps.askReason ?? askReason },
	};
	// report.js shows this as the stage
	ctx.stage = ctx.action;

	let lock = null, before = null, error = null;
	const action = Object.hasOwn(ACTIONS, ctx.action) ? ACTIONS[ctx.action] : null;
	try
	{
		// Discord gives 3 seconds to respond to a click
		await interaction.deferUpdate();
		if (!action)
			throw new TypeError(`Unknown award action ${interaction.customId}`);
		ctx.answer = await action.ask?.(ctx) ?? null;

		// Nothing may be awaited between checking the lock and taking it, or two clicks could both pass
		const id = pointer ? store.pointer.decode(pointer).messageId : interaction.message.id;
		if (ctx.deps.mutex.test(id))
			throw new AwardError('LOCKED', { cancel: true });
		ctx.deps.mutex.lock(id);
		lock = id;

		// The click carries the message as it was then, so fetch it again now that nobody else can change it
		ctx.message = pointer ? await store.pointer.resolve(ctx.client, pointer) : await store.refresh(interaction.message);
		ctx.award = await store.read(ctx.message, { parse: record.parse });
		checkAllowed(ctx.award, action, ctx.action);
		before = record.clone(ctx.award);

		if (action.marker)
		{
			// Write-ahead. The embed is left alone, because its text for this status says the action was interrupted.
			// The button stays enabled: after a restart it is the only way to continue.
			ctx.award.status = action.marker;
			await store.write(ctx.message, ctx.award, { components: render.dmComponents(ctx.award, def.command) });
			ctx.started = true;
		}
		await action.run(ctx);

		const entry = { at: Date.now(), user: interaction.user.id, action: ctx.action, diff: record.diff(before, ctx.award) };
		ctx.award.history.push(entry);
		await save(ctx);
		await soft(ctx, () => logAction(ctx, entry));
	}
	catch (err)
	{
		// Reported first, so the attached award shows the moment it failed. Quiet, because report.js would answer by
		// editing the reply, and here that is the DM message.
		error = await report(ctx, err, { quiet: true });
		if (before)
			await recover(ctx, action.marker, before);
		// Someone who cancelled knows it already
		if (error.code !== 'CANCELED')
			await interaction.followUp({ content: error.userMessage, flags: MessageFlags.Ephemeral }).catch(console.error);
	}
	finally
	{
		// Only a lock taken here: a refused click must not release someone else's
		if (lock)
			ctx.deps.mutex.unlock(lock);
	}
	return { ok: !error, award: ctx.award, error };
}

module.exports = { handle };
