///
/// What a DM is told when a button on an approval post didn't do what they clicked: it was refused, something broke, or something else was
/// done instead. Only text: posts.js shows it (sendClickReply). Grouped by button, so that each text has a name that is found with one search.
///
const { LEDGER } = require('./constants.js');

const CLICK_REPLY =
{
	/// For more than one button. `type` is the award's kind, 'duel' or 'scene'
	COMMON:
	{
		BUSY: 'Another click on this post is being handled. Try again in a moment.',
		FAILED: 'Something went wrong, and the debug channel has the details.',
		ALREADY_DECIDED: (type) => `This ${type} has already been decided.`,
		/// Reject was cancelled or not answered
		NOTHING_REJECTED: 'Nothing was rejected.',
		/// Edit was cancelled or not answered
		NOTHING_CHANGED: 'Nothing was changed.',
		/// The note isn't the one that the pop-up showed. @button: The button that was clicked, Reject or Note
		NOTE_CHANGED: (button) => `Someone else changed the note while you were writing. Click ${button} again to see it.`,
		/// Gives back what the DM typed when it wasn't saved, so it isn't lost. @what: What it was, a note or a reason. ``` inside the text
		/// would end the code block early
		RETURN_TYPED_TEXT: (what, text) => `Your ${what} wasn't saved. Here it is, to copy:\n\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\``,
		/// After FAILED, when an Undo stopped part way
		CLICK_UNDO_AGAIN: 'Click Undo again to finish undoing it.',
	},

	/// Approve and Reject on a duel (approval.js). `button` is a button's id
	DUEL_DECISION:
	{
		/// After FAILED, when the decision stopped part way
		CLICK_AGAIN: 'Click any button again to finish it. It carries on with the button that was clicked first.',
		FINISHED_EARLIER_CLICK: (button) => `This duel was already being decided with \`${button}\`, so that was finished instead.`,
		/// After FAILED, when there is no post left to click on
		POST_DELETED: 'The approval post was deleted meanwhile, so this can\'t be finished. Check the exp log for what was already given.',
	},

	/// Edit on a duel (edit.js)
	DUEL_EDIT:
	{
		NOT_ALLOWED: 'Only Staff, Moderators and Builders can edit a duel.',
		/// The duel is decided already
		UNDO_FIRST: 'This duel has already been decided. Undo or reopen it first, then edit it.',
		DECISION_CUT_OFF: 'This duel was cut off while being decided. Click Approve or Reject to finish that first.',
		CHANGED_MEANWHILE: 'Someone else changed this duel while you were answering. Click Edit again to see it.',
		BAD_EXP: 'That isn\'t an amount of exp, so nothing was changed. Type a whole number up to 99,999, such as `450`.',
		BAD_LEVEL: (max) => `That isn't a level, so nothing was changed. Type a whole number from 1 to ${max}.`,
		CANNOT_EARN_EXP: 'That character\'s level can\'t earn exp from duels, so nothing was changed. If the level is wrong, fix it with Level '
			+ 'Correction first.',
		ALREADY_SET: 'That is what it was already, so nothing was changed.',
		/// Recalculate, when the HP can't tell
		WINNER_UNCLEAR: 'The HP doesn\'t show who won, because both or neither are still standing, so nothing was changed. Pick the winner with '
			+ 'Change Outcome instead.',
		NOT_YOUR_CHANGE: 'Cannot reverse someone else\'s change, so nothing was changed. Only Moderators and Builders can do that.',
	},

	/// Undo and Reopen on a duel (undo.js)
	DUEL_UNDO:
	{
		NOT_APPROVED: 'This duel isn\'t approved, so there is nothing to undo.',
		NOT_REJECTED: 'This duel isn\'t rejected, so there is nothing to reopen.',
		/// After FAILED, when a Reopen stopped part way
		CLICK_REOPEN_AGAIN: 'Click Reopen again to finish reopening it.',
	},

	/// The Note button, on duels and scenes (notes.js)
	NOTE:
	{
		UNREADABLE: 'The note couldn\'t be read just now. Try again in a moment.',
		DECISION_CUT_OFF: (type) => `This ${type} was cut off while being decided. Click any of its buttons to finish that, then try again.`,
	},

	/// Approve, Reject and Undo on a scene (types/scene/approval.js)
	SCENE_DECISION:
	{
		NOT_DECIDED: 'This scene isn\'t decided, so there is nothing to undo.',
		/// The click finished an approval that had been cut off
		APPROVAL_FINISHED: 'This scene had already been approved, but the bot was cut off before it could say so here. That is finished now, and nothing was given twice.',
		/// After FAILED, when an approval stopped part way
		CLICK_APPROVE_AGAIN: 'Click Approve again to finish the approval: what was already given isn\'t given again.\n'
			+ 'If it keeps failing, reject the scene, which takes back what was given.',
	},

	/// Undo on a scene that paid RPP and was closed too long ago for the bot to take it back (types/scene/lateUndo.js)
	SCENE_LATE_UNDO:
	{
		BUILDERS_ONLY: `This scene paid RPP and was closed ${LEDGER.DAYS_KEPT} or more days ago, so the bot can't take the RPP back any more. Only a Builder can undo it.`,
		/// @days: How long ago the scene was closed. @paid: [{ user, char, amount }]: the RPP it paid
		MANUAL_STEPS: (days, paid) => `This scene was closed ${days} days ago, so the bot won't take its RPP back. **Please do it by hand:**\n`
			+ paid.map(({ user, char, amount }) => `- Take ${amount.toLocaleString('en-US')} RPP from <@${user}> (${char})\n`).join('')
			+ '\n**Approving the scene again pays this again.**',
		NOTHING_UNDONE: 'Nothing was undone.',
		CHANGED_MEANWHILE: 'Someone else undid this scene meanwhile, so nothing was changed. Look at the post again.',
	},

	/// Edit on a scene (types/scene/edit.js)
	SCENE_EDIT:
	{
		APPROVAL_CUT_OFF: 'This scene was cut off while it was being approved, so it can\'t be changed. Click Approve to finish it, or Reject to take back what was given.',
		CHANGED_MEANWHILE: 'Someone else edited this scene meanwhile, so nothing was changed. Click Edit again to see it as it is now.',
	},
};

module.exports = { CLICK_REPLY };
