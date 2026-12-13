///
/// Cap usage by close day: one record per character (plan §7). Read and written only through
/// utilities/awards/ledgerStore.js; the rules for what goes in it are in utilities/awards/ledger.js.
///
const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const mongoose = require('mongoose');
const { LEDGER } = require('../utilities/awards/constants.js');
const schemaName = `rewardLedger${config.DEV ? "_dev" : ""}`;

const reqString = { type: String, required: true };

/// One award entry's share of a character's day. (awardId, pid) identifies it.
const contribution = new mongoose.Schema({
	awardId: reqString,									// DM approval message id
	pid: reqString,										// The entry in that award it came from ('user:char')
	ledger: reqString,									// Award type whose cap it counts against: duel, scene or table
	appliedMult: { type: Number, required: true, min: LEDGER.PENDING },	// LEDGER.PENDING = waiting for a choice
	dayBefore: { type: Number, default: 0 },			// Mult already used when it was applied (shown to DMs)
	rppPaid: { type: Number, default: null },			// RPP paid for this entry; stops a retry paying twice
	at: { type: Number, required: true },				// When it was applied (ms)
}, { _id: false });

/// One close day
const day = new mongoose.Schema({
	// Mult already earned under the old dailyExp system on the switch-on day, per type (removed in stage Zb)
	seed: { duel: Number, scene: Number, table: Number },
	awards: [contribution],
}, { _id: false });

const schema = new mongoose.Schema({
	user: reqString,
	char: { type: String, default: null },				// null = the player's record for unassigned NPC entries
	rev: { type: Number, required: true },				// Goes up on every write, so a stale write is detected
	days: { type: Map, of: day, default: {} },			// 'YYYY-MM-DD' (close day) → day
});
// One record per character; also stops two first-time writes from creating it twice
schema.index({ user: 1, char: 1 }, { unique: true });

module.exports = mongoose.model(schemaName, schema, schemaName);
