const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const mongoose = require('mongoose')
const schemaName = `dailyExp${config.DEV ? "_dev" : ""}`

const reqString = { type:String, required:true }
const schema = new mongoose.Schema({
	name: reqString,
	user: reqString,
	type: reqString,
	exp: Number,
	cap: Number,
	reset: Number,	// Old exp code only (milliseconds)

	// Award ledger (utilities/awards/ledger.js); unset on records from the old exp code.
	// The last 7 logged days (UTC); older ones are dropped on the next write.
	days: [{
		_id: false,
		day: Number,		// Unix seconds of the day's midnight UTC; awards count against the day they were logged
		mult: Number,		// Multiplier used that day; caps exp, gold and Loot Points together
		sessions: [{		// Awards applied to that day, so a retried Approve can't count twice
			_id: false,
			id: String,		// DM approval message id
			mult: Number,	// Multiplier this award used
			rpp: Number,	// RPP this award pays
			paid: Boolean,	// Whether that RPP has been paid
		}],
	}],
})

module.exports = mongoose.model(schemaName, schema, schemaName)