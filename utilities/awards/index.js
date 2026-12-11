/// Entry points for the award pipeline, for commands and events.
///
/// Reading map: how one duel moves through these files
///   1. cmd_EndDuel / threadUpdate     → closeFromInteraction / autoClose (this file)
///   2. pipeline.run                   → locks the channels, then runs the stages in order:
///        gather, identify, validate, resolve, calculate   (types/duel/adapter.js; rules/duel.js does the maths)
///        confirm                                          (confirm.js; skipped for auto-close)
///        submit                                           (approval.submit: posts the DM message + session.json)
///   3. A DM presses a button          → interactionCreate → approval.handleButton
///        approve/undo                 → ledger.apply / ledger.reverse (daily caps + RPP), then the log post
///   Everything shown on screen comes from render.js; every flag shown to DMs is defined in warnings.js;
///   every prompt goes through the `ui` object (ui.js), which auto-close replaces with one that never waits.

const Pipeline = require('./pipeline.js');
const Approval = require('./approval.js');

function adapterFor(type) {
	const adapter = require('./types/index.js')[type];
	if (!adapter) throw new Error(`Unknown award type: ${type}`);
	return adapter;
}

/// Close an award from a deferred slash command or context-menu interaction
/// @message - the context-menu target (force close), if any
async function closeFromInteraction(type, interaction, { message = null, ephemeral = false, dryRun = false, debug = {} } = {}) {
	return Pipeline.run(adapterFor(type), {
		interaction, channel: interaction.channel, message,
		trigger: message ? 'context' : 'command', ephemeral, dryRun, debug,
	});
}

/// Auto-close: the thread was archived, so nobody is there to answer prompts
async function autoClose(type, channel, { dryRun = false } = {}) {
	return Pipeline.run(adapterFor(type), { channel, auto: true, trigger: 'archive', dryRun });
}

module.exports = {
	closeFromInteraction,
	autoClose,
	handleButton: Approval.handleButton,
};
