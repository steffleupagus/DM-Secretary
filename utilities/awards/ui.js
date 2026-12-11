/// The `ui` object a pipeline run talks to: an interactive wrapper around a deferred interaction,
/// or a headless one for auto-close that never waits and takes every prompt's default.
/// Every prompt component's customId starts with `award:ui:` so the global button router ignores it.

const { MessageFlags } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../config/${mod}_config.json`);
const Session = require('./session.js');

const UI_PREFIX = 'award:ui:';
const PROMPT_TIME = 5 * 60 * 1000;	// 5 minutes
const STAFF_ROLES = [config.role.Helper, config.role.OffDutyHelper, config.role.Staff, config.role.Moderator, config.role.Builder];

class AwardCancelled extends Error {
	constructor(message, { by = null } = {}) {
		super(message);
		this.name = 'AwardCancelled';
		this.by = by;
	}
}

/// customId for a prompt component
function uiId(id) { return `${UI_PREFIX}${id}`; }
function fromUiId(id) { return id?.startsWith(UI_PREFIX) ? id.slice(UI_PREFIX.length) : id; }
function isUiId(id) { return !!id?.startsWith(UI_PREFIX); }

function isStaff(member) {
	return !!member?.roles?.cache && STAFF_ROLES.some(role => role && member.roles.cache.has(role));
}

/// Wait for one component interaction on a message from an allowed user.
/// Returns the raw component interaction (not yet acknowledged), or null on timeout.
/// @users - user ids allowed to answer; empty = anyone. Staff can always answer.
async function awaitComponent(message, { users = [], time = PROMPT_TIME } = {}) {
	const filter = (i) => {
		const ok = users.length === 0 || users.includes(i.user.id) || isStaff(i.member);
		if (!ok) i.reply({ content: 'This prompt is not for you.', flags: MessageFlags.Ephemeral }).catch(() => {});
		return ok;
	};
	try { return await message.awaitMessageComponent({ filter, time }); }
	catch { return null; }
}

/// Interactive ui around a deferred interaction (slash command, context menu, or a DM's button with an ephemeral reply)
function createUi(interaction) {
	return {
		interactive: true,
		interaction,
		user: interaction.user?.id ?? null,
		member: interaction.member ?? null,

		/// Replace the reply's content
		async show(payload) {
			return interaction.editReply({ content: '', components: [], ...payload });
		},

		/// Name the stage being worked on (shown while nothing else is on screen)
		async status(text) {
			return interaction.editReply({ content: `-# ${text}`, embeds: [], components: [] }).catch(() => {});
		},

		/// Show a prompt and wait for an answer.
		/// @payload    - { content, embeds, components } (component ids made with uiId)
		/// @users      - who may answer (staff always can)
		/// @default    - returned values on timeout
		/// @keep       - leave the component interaction unacknowledged (e.g. to show a modal from it)
		/// Returns { id, values, interaction, timeout }: id = the button's id (prefix removed), values = select values
		async ask({ payload, users = [], default: fallback = null, time = PROMPT_TIME, keep = false }) {
			const message = await interaction.editReply({ content: '', ...payload });
			const answer = await awaitComponent(message, { users, time });
			if (!answer) {
				await interaction.editReply({ components: [] }).catch(() => {});
				return { id: null, values: fallback, interaction: null, timeout: true };
			}
			if (!keep) await answer.deferUpdate().catch(() => {});
			const id = fromUiId(answer.customId);
			const values = answer.isAnySelectMenu?.() ? answer.values : [id];
			return { id, values, interaction: answer, timeout: false };
		},

		async followUp(payload) {
			return interaction.followUp(payload);
		},
	};
}

/// Headless ui for auto-close: nothing is shown, every prompt takes its default,
/// and each automatic decision is recorded in the session's history.
function createHeadlessUi(session) {
	return {
		interactive: false,
		interaction: null,
		user: null,
		member: null,
		async show() { return null; },
		async status() { return null; },
		async ask({ key = 'prompt', default: fallback = null, describe = null }) {
			Session.addHistory(session, { action: 'auto_decision',
				detail: { prompt: key, value: describe ?? fallback } });
			return { id: null, values: fallback, interaction: null, timeout: false, auto: true };
		},
		async followUp() { return null; },
	};
}

module.exports = {
	UI_PREFIX,
	PROMPT_TIME,
	STAFF_ROLES,
	AwardCancelled,
	uiId,
	fromUiId,
	isUiId,
	isStaff,
	awaitComponent,
	createUi,
	createHeadlessUi,
};
