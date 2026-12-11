/// Stage runner: locks the channels, runs the adapter's stages in order, traces them,
/// and records failures. Knows nothing about duels, scenes or tables.
///
/// Stages: gather → identify → validate → resolve → calculate → confirm → submit
/// The adapter supplies the first five (skipped if missing); confirm and submit are shared.
/// Before submit the session lives in memory; submit posts it as session.json on the DM approval message.
///
/// Adapter hooks used here:
///   channels(ctx)              - async; resolve and check the channels. Returns { lock: [ids], ... } (stored on ctx.work)
///   onCancel(session, ctx, e)  - optional; tidy up after a cancel (e.g. post a scene break)

const { MessageFlags } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../config/${mod}_config.json`);
const Session = require('./session.js');
const Mutex = require('../mutexUtils.js');
const { AwardCancelled, createUi, createHeadlessUi } = require('./ui.js');
const { confirmPlayers } = require('./confirm.js');

const STAGES = ['gather', 'identify', 'validate', 'resolve', 'calculate', 'confirm', 'submit'];

/// What each stage is doing, for the progress line and traces
const STAGE = Object.freeze({
	GATHER:		'Gathering roleplay and session data.',
	IDENTIFY:	'Identifying players, characters and levels.',
	VALIDATE:	'Checking participation.',
	RESOLVE:	'Settling the outcome.',
	CALCULATE:	'Calculating rewards.',
	CONFIRM:	'Awaiting player confirmation.',
	SUBMIT:		'Sending to the DMs for approval.',
});

const ALREADY_RUNNING = 'Already processing this. Wait for it to finish.';

function debugChannelId(type) { return config.debug?.[type] ?? config.debug?.misc; }

/// Post the session as a file to the type's debug channel (on failure, or at a breakpoint)
async function snapshot(session, ctx, note) {
	try {
		const channel = ctx.guild?.channels?.resolve(debugChannelId(session.type));
		if (!channel) return;
		await channel.send({ content: `\`${session.type}\` ${note}`.slice(0, 2000), files: [Session.toFile(session)] });
	}
	catch (e) { console.error('Award snapshot failed:', e); }
}

function errorText(error) { return error?.message ?? String(error); }

/// Run one award from start to Submit.
/// @adapter     - the type adapter (types/index.js)
/// @interaction - the deferred interaction, unless auto
/// @channel     - where it was started (or the archived thread)
/// @message     - optional message it was started from (context menu force-close)
/// @auto        - auto-close: headless ui, no player confirmation
/// @trigger     - 'command' | 'context' | 'archive'
/// @dryRun      - posts go to debug channels; the ledger writes nothing
/// @ephemeral   - the interaction's reply is ephemeral
/// @debug       - { breakAt: '<stage>' } stops after that stage and posts the session
/// Returns { ok, session, cancelled, error }
async function run(adapter, { interaction = null, channel, message = null, auto = false, trigger = 'command',
							  dryRun = false, ephemeral = false, debug = {} } = {}) {
	const session = Session.createSession({
		type: adapter.type,
		channel: channel?.id ?? null,
		sourceMessage: message?.id ?? null,
		startedBy: interaction?.user?.id ?? null,
		trigger,
		auto,
	});
	if (dryRun) session.dryRun = true;

	const ui = auto || !interaction ? createHeadlessUi(session) : createUi(interaction);
	const ctx = {
		ui, channel, message, config, dryRun, ephemeral, debug,
		guild: channel?.guild ?? interaction?.guild ?? null,
		member: interaction?.member ?? null,
		log: (...args) => console.log(`[award:${session.type}]`, ...args),
		work: {},	// In-memory data for this run only (raw events, resolved channels); never saved
	};

	const locked = [];
	let stage = null;
	try {
		// Resolve the channels and lock them all, in id order so two closes can't deadlock
		const channels = adapter.channels ? await adapter.channels(session, ctx) : { lock: [channel.id] };
		ctx.work.channels = channels;
		for (const id of [...new Set(channels.lock)].sort()) {
			if (Mutex.test(id)) throw new AwardCancelled(ALREADY_RUNNING);
			Mutex.lock(id);
			locked.push(id);
		}

		// The stage loop. Three stages are handled here rather than by the adapter:
		// - validate: the adapter returns { blocking, message }; blocking ends the run as "cancelled"
		// - confirm:  shared player confirmation (confirm.js), skipped by auto-close
		// - submit:   shared DM approval post (approval.js); from here the session lives in session.json
		// Every other stage just calls adapter[stage] if the adapter has one.
		for (stage of STAGES) {
			await ui.status(STAGE[stage.toUpperCase()]);
			if (stage === 'validate') {
				const result = adapter.validate ? await adapter.validate(session, ctx) : { blocking: false };
				if (result?.blocking) throw new AwardCancelled(result.message ?? 'This award cannot be processed.');
			}
			else if (stage === 'confirm') {
				if (!auto) Session.transition(session, 'awaiting_players', session.startedBy);
				await confirmPlayers(session, ctx, adapter);
			}
			else if (stage === 'submit') {
				await require('./approval.js').submit(session, adapter, ctx);
			}
			else if (adapter[stage]) {
				await adapter[stage](session, ctx);
			}
			session.stage = stage;
			ctx.log(`stage ${stage} done`);

			if (debug?.breakAt === stage && stage !== 'submit') {
				await snapshot(session, ctx, `stopped at \`${stage}\` (breakAt)`);
				throw new AwardCancelled(`Stopped after \`${stage}\` (debug breakAt). The session was posted to the debug channel.`);
			}
		}
		return { ok: true, session };
	}
	catch (error) {
		// Two kinds of ending:
		// - AwardCancelled: expected (no duel found, a player pressed Cancel, too little RP). Status "cancelled",
		//   the message goes back to the user as-is, nothing is posted to the debug channel.
		// - anything else: a bug or a Discord error. Status "failed", and session.json is posted to the
		//   type's debug channel so the run can be inspected.
		const cancelled = error instanceof AwardCancelled;
		const to = cancelled ? 'cancelled' : 'failed';
		if (Session.canTransition(session, to))
			Session.transition(session, to, error?.by ?? session.startedBy, { detail: { stage, error: errorText(error) } });
		else
			Session.addHistory(session, { action: 'error', detail: { stage, error: errorText(error) } });

		if (!cancelled) {
			console.error(`[award:${session.type}] failed at ${stage}:`, error);
			await snapshot(session, ctx, `failed at \`${stage}\`: ${errorText(error)}`);
		}
		if (adapter.onCancel) await Promise.resolve(adapter.onCancel(session, ctx, error)).catch(e => console.error(e));
		if (ui.interactive) {
			const text = cancelled ? errorText(error) : `Something went wrong at \`${stage}\`: ${errorText(error)}`;
			await interaction.editReply({ content: text.slice(0, 2000), embeds: [], components: [] })
				.catch(() => interaction.followUp({ content: text.slice(0, 2000), flags: MessageFlags.Ephemeral }).catch(() => {}));
		}
		return { ok: false, session, cancelled, error };
	}
	finally {
		locked.forEach(id => Mutex.unlock(id));
	}
}

module.exports = {
	STAGES,
	STAGE,
	snapshot,
	run,
};
