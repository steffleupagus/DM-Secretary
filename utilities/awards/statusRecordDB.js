///
/// Loads and saves the records of approvals in progress (rewardStatus) in the database. approval.js decides what goes in
/// them. Kept apart so that the tests can use a store in memory with the same four functions.
///
/// A record is { awardId, action, by, at, log?, reason?, silent?, rppTaken? }: the click that started the approval, then the exp log post
/// once it is sent ({ channel, id }), missing until then. A rejection starts with the DM's answer to the reject menu already in it:
/// the reason, which becomes the note (null for none), and silent when nothing goes to the exp log.
/// An Undo that takes RPP back has one too, with whose RPP was taken back (rppTaken). payout.js decides what goes in that.
///

/// The fields a record can have, so that a record read back has nothing of the database's own (_id, __v)
const STATUS_FIELDS = ['awardId', 'action', 'by', 'at', 'log', 'reason', 'silent', 'rppTaken'];

/// The records in the database. The schema is loaded on first use, so loading this file never needs the database
function awardStatusDB()
{
	const model = () => require('../../database/rewardStatusSchema.js');

	return {
		/// The record of a post's approval in progress, or null if none is
		async loadStatus(awardId)
		{
			const doc = await model().findOne({ awardId }).lean();
			if (!doc)
				return null;
			// Only the fields that are there: a step not done yet stays missing
			return Object.fromEntries(STATUS_FIELDS.filter(field => doc[field] !== undefined).map(field => [field, doc[field]]));
		},

		/// Start a record for a post, from the first click, and for a rejection the DM's answer (reason, silent). Throws if it
		/// already has one, which the per-post lock in approval.js should never allow. → the record, as loadStatus would read it back
		async startStatus({ awardId, action, by, at, reason, silent })
		{
			// Only what was given: a reason not known yet stays missing, while null is a known "none"
			const fields = Object.fromEntries(Object.entries({ awardId, action, by, at, reason, silent }).filter(([, v]) => v !== undefined));
			// Wait until the database knows a post may have only one, or two at once could both be made
			await model().init();
			await model().create(fields);
			return fields;
		},

		/// Save what a step has done, such as { log: { channel, id } }, without touching the rest of the record
		async updateStatus(awardId, fields)
		{
			await model().updateOne({ awardId }, { $set: fields }, { runValidators: true });
		},

		/// Delete a post's record, once its approval has finished or the post is deleted. Nothing happens if it has none
		async deleteStatus(awardId)
		{
			await model().deleteOne({ awardId });
		},
	};
}

module.exports = { awardStatusDB };
