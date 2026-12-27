///
/// The daily cap record: one per character, with how much of each day's cap their awards used.
/// Read and written only through utilities/awards/capRecordDB.js. What goes in it is decided in utilities/awards/capTracker.js.
///
const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const mongoose = require('mongoose');
const schemaName = `rewardLedger${config.DEV ? "_dev" : ""}`;

const reqString = { type: String, required: true };

/// One award's share of a character's day. The award and the character together say which one it is
const contribution = new mongoose.Schema({
	awardId: reqString,									// The award's DM approval post
	pid: reqString,										// Who earned it in that award: 'user:char', or an NPC whose exp went to this character
	ledger: reqString,									// Whose cap it uses: 'duel' or 'scene'
	appliedMult: { type: Number, required: true, min: 0 },	// How much of the day's cap it used (1 = the type's exp limit once)
	prevMult: { type: Number, default: 0 },				// How much was already used that day when it was added
	forgiven: { type: Boolean, default: false },		// Staff reset the cap afterwards, so it no longer counts
	rppPaid: { type: Number, default: undefined, min: 0 },	// The RPP this character's player was paid for the award (payout.js). 0 once it was taken back
	waiting: { type: Boolean, default: undefined },		// A waiting note: this NPC's player still has to choose who gets the exp. Missing otherwise
	rppDue: { type: Number, default: undefined, min: 0 },	// On a waiting note: the RPP it becomes if nobody chooses in time
	log: { type: String, default: undefined },			// On a waiting note: the exp log post that says who waits
	at: { type: Number, required: true },				// When it was added (ms)
}, { _id: false });

/// One day: every award that used some of its cap
const day = new mongoose.Schema({
	awards: [contribution],
}, { _id: false });

const schema = new mongoose.Schema({
	user: reqString,
	char: reqString,
	rev: { type: Number, required: true },				// Goes up with every save, so that a save from an old copy is noticed
	days: { type: Map, of: day, default: {} },			// The day the session was closed, 'YYYY-MM-DD' → that day
});
// One record per character. It also stops two approvals at once from each making one
schema.index({ user: 1, char: 1 }, { unique: true });

module.exports = mongoose.model(schemaName, schema, schemaName);
