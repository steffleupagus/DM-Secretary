///
/// Pays the RPP of an award, and takes it back. RPP is cash on the player's UnbelievaBoat balance. It is the only reward the bot hands out itself:
/// players record their exp and gold themselves.
///
/// The award file is only saved once, at the end of a click. Until then the database says what was done, so that a click after a cut-off doesn't do it
/// again:
///   Approve   notes each payment in the cap record (saveRppPaid in capTracker.js). So does RPP that a player chose (types/scene/choices.js)
///   Undo      reads what was paid from those notes, or from the file once they are cleared, and keeps a list of whose RPP was taken back in a rewardStatus record (statusRecordDB.js). The file has no
///             time limit, so neither has Undo, while the notes in the cap record are cleared after LEDGER.DAYS_KEPT days
/// One gap can't be closed: if a payment went through but couldn't be noted, because the bot stopped right then or the answer was lost, the next click
/// makes it again.
///
/// Only the live bot moves real RPP. In DEV, payments are written to the console and noted in DEV's own cap record, so everything else works the same.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { createLedger } = require('./capTracker.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('./statusRecordDB.js');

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
/// Make the RPP that one NPC or Level 20 got for an award the right amount: pay what is missing, or take back what is too much. Doing it again changes
/// nothing. So it also puts right what an earlier try left that was cut off.
/// @awardId, @type, @closedAt: As for payAwardRpp
/// @user, @char: The player, and the name of the NPC or Level 20
/// @amount: The RPP they should have in the end. Can be 0
/// @inFile: What the award file says was paid. Only used if the cap record has no note of it, because the file may not be saved yet
///
async function setEntryRpp({ awardId, type, closedAt, user, char, amount, inFile = 0 })
{
	const ledger = createLedger();
	const notes = await ledger.getRppPaid({ awardId, users: [user], withTakenBack: true });
	const now = notes.find(note => note.char === char)?.amount ?? inFile;
	if (now === amount)
		return;
	await changeBalance(user, amount - now);
	await ledger.saveRppPaid({ awardId, type, closedAt, user, char, amount });
}

///
/// Take back the RPP of an approval that was cut off, so that the award can be rejected. The file doesn't say yet what was paid, but the notes in the
/// cap record do. Exactly that goes back, once: after that, there is nothing left to take.
/// @awardId, @type, @closedAt: As for payAwardRpp
/// @users: The players in the award
///
async function takeBackNotedRpp({ awardId, type, closedAt, users })
{
	const ledger = createLedger();
	for (const { user, char, amount } of await ledger.getRppPaid({ awardId, users }))
	{
		await changeBalance(user, -amount);
		await ledger.saveRppPaid({ awardId, type, closedAt, user, char, amount: 0 });
	}
}

///
/// Take back the RPP of an approved award (Undo, or a choice that is changed), however long ago it was paid. Everyone whose RPP was taken back is put on a list right away, so that
/// an Undo after a cut-off skips them. The caller deletes the list (getRppUndoId) once the file no longer says that the RPP was paid.
/// @awardId: The award's DM approval post
/// @by: Who clicked Undo, or changes the choice
/// @decidedAt: When the award was approved (ms). An award can be approved and undone again, so this says which approval a list is for
/// @entries: [{ user, char, amount }]: what was paid. With 0, they only go on the list, so that a later click doesn't take back what the file still says
///
async function takeBackDecidedRpp({ awardId, by, decidedAt, entries })
{
	if (!entries.length)
		return;
	const status = StatusRecordDB.awardStatusDB(), id = getRppUndoId(awardId);
	let progress = await status.loadStatus(id);
	// Left over from the Undo of an earlier approval: this one's RPP is still to be taken back
	if (progress && progress.at !== decidedAt)
	{
		await status.deleteStatus(id);
		progress = null;
	}
	progress ??= await status.startStatus({ awardId: id, action: 'undo', by, at: decidedAt });

	const taken = progress.rppTaken ?? [];
	for (const { user, char, amount } of entries)
	{
		const pid = `${user}:${char}`;
		if (taken.includes(pid))
			continue;
		if (amount > 0)
			await changeBalance(user, -amount);
		taken.push(pid);
		await status.updateStatus(id, { rppTaken: taken });
	}
}

///
/// Take someone off the list of takeBackDecidedRpp, once the file no longer says that their RPP was paid. For a choice that is changed
/// (types/scene/choices.js): the scene stays approved, and RPP that is paid for the same one after this must be taken back again by an Undo.
/// @awardId: The award's DM approval post
///
async function forgetRppTakenBack({ awardId, user, char })
{
	const status = StatusRecordDB.awardStatusDB(), id = getRppUndoId(awardId);
	const taken = (await status.loadStatus(id))?.rppTaken ?? [], left = taken.filter(pid => pid !== `${user}:${char}`);
	if (left.length === taken.length)
		return;
	await (left.length ? status.updateStatus(id, { rppTaken: left }) : status.deleteStatus(id));
}

/// What an Undo's rewardStatus record is kept under. Not the post itself, because a record there means that an approval is in progress
const getRppUndoId = (awardId) => `undo-${awardId}`;

module.exports = { forgetRppTakenBack, getRppUndoId, payAwardRpp, setEntryRpp, takeBackDecidedRpp, takeBackNotedRpp };
