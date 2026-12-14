///
/// The DM approval message as a whole: its pages (render.dmPages) with the buttons under the last one. Closing a session
/// (pipeline.js) and every DM action (approval.js) build it here, so a new button only has to be added once.
///
/// A type can add rows of its own with the hook render.extraComponents(ctx) → [row] (from its definition in types/*).
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { ButtonStyle, ComponentType } = require('discord.js');
const { STATUS, SEVERITY } = require('./constants.js');
const issues = require('./issues.js');
const { dmPages } = require('./render.js');

///
/// The buttons that fit each status, in rows: the action (see ACTIONS in approval.js), label, icon and style. While an
/// approval or undo is unfinished, its own button is the only one, because it has to be completed first. Void has none.
///
const BUTTONS = (() =>
{
	const approve = { action: 'approve', label: 'Approve', emoji: config.emoji.yes, style: ButtonStyle.Success };
	const reject = { action: 'reject', label: 'Reject', emoji: config.emoji.no, style: ButtonStyle.Danger };
	const undo = { action: 'undo', label: 'Undo', emoji: config.emoji.undo, style: ButtonStyle.Primary };
	const reopen = { action: 'reopen', label: 'Reopen', emoji: config.emoji.redo, style: ButtonStyle.Primary };
	// The ones that don't decide anything are grey and have no icon
	const [note, override, calcs, inspect] = ['Note', 'Override', 'Calcs', 'Inspect']
		.map(label => ({ action: label.toLowerCase(), label, style: ButtonStyle.Secondary }));
	return {
		[STATUS.PENDING]: [[approve, reject], [note, override, calcs, inspect]], [STATUS.APPLYING]: [[approve]],
		[STATUS.APPROVED]: [[undo, note, calcs, inspect]], [STATUS.REVERTING]: [[undo]],
		[STATUS.REJECTED]: [[reopen, note, calcs, inspect]],
	};
})();

///
/// The buttons under the DM approval message. `command` is the command that receives the clicks: interactionCreate
/// reads it from the customId, "<command>.<action>".
/// → [row, …], or [] if nothing can be done
///
function dmComponents(award, command)
{
	return (BUTTONS[award.status] ?? []).map(row => ({
		type: ComponentType.ActionRow,
		components: row.map(({ action, label, emoji, style }) => ({
			type: ComponentType.Button, style, label, ...(emoji && { emoji: { name: emoji } }), custom_id: `${command}.${action}`,
			// A serious problem has to be fixed first. An approval that already started must still be finished.
			disabled: action === 'approve' && award.status === STATUS.PENDING && issues.has(award, SEVERITY.BLOCK),
		})),
	}));
}

///
/// Build the whole message.
///   ctx      { award, def }, and whatever the type's extraComponents hook needs
///   shown    the award to display: ctx.award, or a copy of it with projected daily caps
///   buttons  false = leave out the shared buttons (a dry run, see delivery.hasButtons)
/// → { earlier, view }: the embeds of the earlier pages, one message each, and the payload of the last one, which is also
///   the message that holds award.json
///
async function dmMessage(ctx, shown, { buttons = true } = {})
{
	const { award, def } = ctx;
	const earlier = dmPages(shown, def.render);
	const last = earlier.pop();
	const rows = buttons ? dmComponents(award, def.command) : [];
	return { earlier, view: { embeds: [last], components: [...rows, ...(await def.render?.extraComponents?.(ctx) ?? [])] } };
}

module.exports = { dmComponents, dmMessage };
