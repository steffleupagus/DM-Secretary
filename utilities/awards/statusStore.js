///
/// Loads and saves the records of approvals in progress (rewardStatus) in the database. approval.js decides what goes in
/// them. Kept apart so that the tests can use a store in memory with the same four functions.
///
/// A record is { awardId, action, by, at, log?, reason? }: the click that started the approval, then the exp log post once it
/// is sent ({ channel, id }) and the reason it shows. Both are missing until then.
///

/// The fields a record can have, so that a record read back has nothing of the database's own (_id, __v)
const FIELDS = ['awardId', 'action', 'by', 'at', 'log', 'reason'];

/// The records in the database. The schema is loaded on first use, so loading this file never needs the database
function mongoStatus()
{
	const model = () => require('../../database/rewardStatusSchema.js');

	return {
		/// The record of a post's approval in progress, or null if none is
		async get(awardId)
		{
			const doc = await model().findOne({ awardId }).lean();
			if (!doc)
				return null;
			// Only the fields that are there: a step not done yet stays missing
			return Object.fromEntries(FIELDS.filter(field => doc[field] !== undefined).map(field => [field, doc[field]]));
		},

		/// Start a record for a post, from the first click. Throws if it already has one, which the per-post lock in approval.js
		/// should never allow. → the record, as get would read it back
		async start({ awardId, action, by, at })
		{
			// Wait until the database knows a post may have only one, or two at once could both be made
			await model().init();
			await model().create({ awardId, action, by, at });
			return { awardId, action, by, at };
		},

		/// Save what a step has done, such as { log: { channel, id }, reason }, without touching the rest of the record
		async note(awardId, fields)
		{
			await model().updateOne({ awardId }, { $set: fields }, { runValidators: true });
		},

		/// Delete a post's record once its approval has finished. Nothing happens if it has none
		async remove(awardId)
		{
			await model().deleteOne({ awardId });
		},
	};
}

module.exports = { mongoStatus };
