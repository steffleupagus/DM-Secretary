///
/// An approval in progress: one record per DM approval post, kept only while a DM's click on it is being carried out.
/// It says what has been done so far, so that a click after a restart can carry on instead of starting again. The award
/// itself stays in the post's award.json, which is edited once, at the end; the record is then deleted.
/// Assign NPC XP on a scene's exp log post keeps one too, only to notice that it was cut off (assignNPC in funcsScene.js).
/// Undo keeps one while it takes RPP back, under an id of its own (payout.js).
/// Read and written only through utilities/awards/statusRecordDB.js.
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
	awardId: reqString,									// The DM approval post, or the exp log post for 'npc'. 'undo-' and the approval post for 'undo'
	action: reqString,									// What the first click asked for, which a click after a restart carries on:
														// the button's id after "duel.", 'approve' or 'decline'. Or 'npc' or 'undo'
	by: reqString,										// Who clicked it
	at: { type: Number, required: true },				// When (ms). For 'undo', when the award was approved
	log: { type: place, default: undefined },			// The exp log post, once it was sent
	reason: { type: String, default: undefined },		// Why it was rejected, as the DM answered. null for none
	silent: { type: Boolean, default: undefined },		// A rejection that posts nothing to the exp log
	rppTaken: { type: [String], default: undefined },	// Whose RPP an Undo has taken back so far: 'user:char'
});
// One record per post, so a post can never have two approvals in progress
schema.index({ awardId: 1 }, { unique: true });

module.exports = mongoose.model(schemaName, schema, schemaName);
