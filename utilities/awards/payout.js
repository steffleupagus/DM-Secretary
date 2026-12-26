///
/// Pays the RPP of an award, and takes it back. RPP is cash on the player's UnbelievaBoat balance. It is the only reward the bot hands out itself:
/// players record their exp and gold themselves.
///
/// Right after each payment, it is noted in the cap record (saveRppPaid in capTracker.js). So a click after a cut-off knows what was paid already, and
/// Undo knows what to take back. One gap can't be closed: if a payment went through but couldn't be noted, because the bot stopped right then or the
/// answer was lost, the next click pays again.
///
/// The cap record is cleared after LEDGER.DAYS_KEPT days, and the notes with it. After that, RPP has to be taken back by hand (types/scene/lateUndo.js).
///
/// Only the live bot moves real RPP. In DEV, payments are written to the console and noted in DEV's own cap record, so everything else works the same.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { createLedger } = require('./capTracker.js');

/// The connection to UnbelievaBoat. Made at the first payment, because it can't be made without a key
let unbClient = null;

///
/// Add RPP to a player's balance, or take it off with a negative amount. A balance can go below 0 if it was spent already.
/// Throws an error that says who and how much if it fails.
/// @user: The player's Discord id
///
async function changeBalance(user, amount)
{
	// Both must be right, so that a mistake in a config can't pay anyone. DEV works in the same server, with the same players
	if (!config.PRODUCTION || config.DEV)
		return console.log(`RPP for ${user}, not paid in DEV: ${amount}`);
	try
	{
		const { Client } = require('unb-api');
		unbClient ??= new Client(process.env.UBTOKEN);
		await unbClient.editUserBalance(config.GUILDID, user, { cash: amount });
	}
	catch (error)
	{
		throw new Error(`Changing the RPP of ${user} by ${amount} failed: ${error?.message ?? error}`, { cause: error });
	}
}

///
/// Pay everyone the RPP they earned in an award. What was paid already isn't paid again. If a payment fails, the rest waits for the next try.
/// @awardId: The award's DM approval post
/// @type: The award's kind, such as 'scene'
/// @closedAt: When the session was closed (ms)
/// @entries: [{ user, char, amount }]: who gets RPP, and how much
///
async function payAwardRpp({ awardId, type, closedAt, entries })
{
	const ledger = createLedger();
	const paid = await ledger.getRppPaid({ awardId, users: entries.map(entry => entry.user) });
	for (const { user, char, amount } of entries)
	{
		if (paid.some(p => p.user === user && p.char === char))
			continue;
		await changeBalance(user, amount);
		await ledger.saveRppPaid({ awardId, type, closedAt, user, char, amount });
	}
}

///
/// Take back all the RPP that was paid for an award. Exactly what was paid goes back, once: after that, there is nothing left to take.
/// @awardId, @type, @closedAt: As for payAwardRpp
/// @users: The players in the award
///
async function takeBackAwardRpp({ awardId, type, closedAt, users })
{
	const ledger = createLedger();
	for (const { user, char, amount } of await ledger.getRppPaid({ awardId, users }))
	{
		await changeBalance(user, -amount);
		await ledger.saveRppPaid({ awardId, type, closedAt, user, char, amount: 0 });
	}
}

module.exports = { payAwardRpp, takeBackAwardRpp };
