///
/// Loads and saves the daily cap records in the database. The rules for what goes in them are in capTracker.js.
/// Kept apart so that the tests can use a store in memory with the same functions.
///
/// A record is { user, char, rev, days }. `rev` is how many times it had been saved when it was read: null for one that
/// isn't saved yet. A save only works if nobody saved the record in between, because two duels of one character can be
/// approved at the same moment, and the second save must not wipe out the first.
///

/// The database's error code for a second record where only one is allowed
const DUPLICATE_KEY_ERROR = 11000;

/// The records in the database. The schema is loaded on first use, so loading this file never needs the database
function awardCapDB()
{
	const model = () => require('../../database/rewardLedgerSchema.js');

	return {
		/// A character's record, or a new empty one if they have none yet
		async loadCapRecord(user, char)
		{
			const doc = await model().findOne({ user, char }).lean();
			return doc ? { user, char, rev: doc.rev, days: doc.days ?? {} } : { user, char, rev: null, days: {} };
		},

		/// Every record a player has, one per character
		async loadPlayerCapRecords(user)
		{
			const docs = await model().find({ user }).lean();
			return docs.map(doc => ({ user, char: doc.char, rev: doc.rev, days: doc.days ?? {} }));
		},

		/// Every record of every player, for the nightly clean-up
		async loadAllCapRecords()
		{
			const docs = await model().find({}).lean();
			return docs.map(doc => ({ user: doc.user, char: doc.char, rev: doc.rev, days: doc.days ?? {} }));
		},

		/// Delete a record. Nothing happens if someone else saved it since it was read, because then it may not be empty any more
		async deleteCapRecord({ user, char, rev })
		{
			await model().deleteOne({ user, char, rev });
		},

		/// Save a record. → true, or false if someone else saved it since it was read
		async saveCapRecord({ user, char, rev, days })
		{
			// A new record
			if (rev === null)
			{
				// Wait until the database knows a character may have only one, or two at once could both be made
				await model().init();
				try
				{
					await model().create({ user, char, rev: 1, days });
					return true;
				}
				catch (error)
				{
					// Another approval made it first. The caller reads it and tries again
					if (error?.code === DUPLICATE_KEY_ERROR)
						return false;
					throw error;
				}
			}
			// The rev makes this find nothing if the record was saved in between
			const result = await model().updateOne({ user, char, rev }, { $set: { days }, $inc: { rev: 1 } }, { runValidators: true });
			return result.matchedCount === 1;
		},
	};
}

module.exports = { awardCapDB };
