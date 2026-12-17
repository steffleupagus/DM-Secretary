///
/// An approval in progress: one record per DM approval post, kept only while a DM's click on it is being carried out.
/// It says what has been done so far, so that a click after a restart can carry on instead of starting again. The award
/// itself stays in the post's award.json, which is edited once, at the end; the record is then deleted.
/// Read and written only through utilities/awards/statusStore.js.
///
const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const mongoose = require('mongoose');
const schemaName = `rewardStatus${config.DEV ? "_dev" : ""}`;

const reqString = { type: String, required: true };

/// A Discord message, by its channel and its own id
const place = new mongoose.Schema({
	channel: reqString,
	id: reqString,
}, { _id: false });

const schema = new mongoose.Schema({
	awardId: reqString,									// The DM approval post
	action: reqString,									// What the first click asked for, which a click after a restart carries on:
														// the button's id after "duel.", such as 'approve', 'decline' or 'winOnly'
	by: reqString,										// Who clicked it
	at: { type: Number, required: true },				// When (ms)
	log: { type: place, default: undefined },			// The exp log post, once it was sent
	reason: { type: String, default: undefined },		// The reason that post shows, saved with it, or for a rejection from the
														// start, as the DM answered. null for none
	silent: { type: Boolean, default: undefined },		// A rejection that posts nothing to the exp log
});
// One record per post, so a post can never have two approvals in progress
schema.index({ awardId: 1 }, { unique: true });

module.exports = mongoose.model(schemaName, schema, schemaName);
