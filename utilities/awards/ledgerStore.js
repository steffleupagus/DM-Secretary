///
/// Mongo storage for the ledger (plan §7). Only loads and saves records; ledger.js holds the rules.
/// Kept apart so the tests can swap in an in-memory store with the same five functions.
///
/// A record is { user, char, rev, days }. `rev` is the revision it was read at, or null for a new record. put and
/// remove succeed only if the record still has that revision: two awards for one character can be approved at the
/// same moment (each award has its own lock), and the second write must not erase the first.
///

/// Mongo's error code for breaking a unique index
const DUPLICATE_KEY = 11000;

/// The rewardLedger collection as a store. Models are loaded on first use, so requiring this never needs Mongo.
function mongoStore()
{
	const model = () => require('../../database/rewardLedgerSchema.js');
	// Reduce a Mongo document to the plain record shape
	const toRecord = ({ user, char, rev, days }) => ({ user, char: char ?? null, rev, days: days ?? {} });

	return {
		/// Every record the player has: one per character, plus the char: null one
		async forUser(user)
		{
			return (await model().find({ user }).lean()).map(toRecord);
		},

		/// Every record (daily reset only)
		async all()
		{
			return (await model().find({}).lean()).map(toRecord);
		},

		/// Save a record. → true, or false if someone else changed or created it since it was read
		async put({ user, char, rev, days })
		{
			if (rev === null)
			{
				// Wait for the unique index: without it, two simultaneous creates would both succeed
				await model().init();
				try
				{
					await model().create({ user, char, rev: 1, days });
					return true;
				}
				catch (err)
				{
					// Another write created the record first: the caller re-reads and tries again
					if (err?.code === DUPLICATE_KEY)
						return false;
					throw err;
				}
			}
			// The rev in the filter makes this match nothing if the record has moved on
			const result = await model().updateOne({ user, char, rev }, { $set: { days }, $inc: { rev: 1 } },
												   { runValidators: true });
			return result.matchedCount === 1;
		},

		/// Delete a record, if it hasn't changed since it was read. → true if deleted
		async remove({ user, char, rev })
		{
			return (await model().deleteOne({ user, char, rev })).deletedCount === 1;
		},

		///
		/// Cutover only (removed in stage Zb): the exp the old dailyExp system counted for a character in the cap period
		/// that ends at `reset` (ms), or 0. A record with another reset time belongs to a finished day.
		///
		async legacyExp(user, char, type, reset)
		{
			const dailyExp = require('../../database/dailyExpSchema.js');
			// The old code stores the command name as the type, which is 'scenedev' etc. in DEV
			const record = await dailyExp.findOne({ user, name: char, type: { $in: [type, `${type}dev`] }, reset }).lean();
			return Math.max(0, record?.exp ?? 0);
		},
	};
}

module.exports = { mongoStore };
