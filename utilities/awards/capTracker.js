///
/// The daily cap record: how much of each day's cap a character's awards have used.
///
/// Approving an award adds a "contribution" for each character to that character's record, under the day the session was
/// closed, however late it is approved. A contribution says how much of the character's exp limit for that type the award used
/// (CAP.DUEL.EXP or CAP.SCENE.EXP): 1 is the limit once, which is a day's cap for duels, while scenes can use 3 a day (DAY_MULT). So a
/// level-up later in the day leaves the share already used as it was.
///
/// Usage is never stored as a total: it is added up from the contributions each time (sumDayCapUsed), so it can't drift.
/// Adding a contribution twice changes nothing the second time, so an approval cut off by a restart can be carried on.
/// Undoing an award takes its contributions out again (refundAwardCap), which frees the cap it used.
///
/// A record keeps LEDGER.DAYS_KEPT days. Older ones are cleared when the record is saved, and each night for everyone (clearOldDays), so that
/// characters who stopped playing don't leave any behind.
///
/// An award's contributions are found by the award, whatever day they are under. They keep the day they were saved under, also when the time
/// of the reset (TIME.OFFSET) changes, and then the day worked out from the closing time could be another one.
///
/// RPP that was paid for an award is noted here too (payout.js), so that it is paid once. RPP uses none of the cap, so its note is a contribution of 0,
/// next to the one for exp if there is one. For an NPC, it is in a record under the NPC's own name.
///
/// An NPC or a Level 20 whose player hasn't chosen yet who gets the exp has a contribution of 0 too, marked as waiting: a "waiting note". It says whose
/// choice is still open, without opening every award file. A day with a waiting note is never cleared. The nightly job (types/scene/deadline.js) finds the
/// ones whose time to choose is over by them.
///
const { CAP, LEDGER } = require('./constants.js');
const time = require('./time.js');
// Called through the file, so that tests can swap the database for one in memory
const CapRecordDB = require('./capRecordDB.js');

/// Round away the tiny errors of adding fractions, so that 0.75 + 0.25 is exactly 1 and the cap is reached
function tidyFloat(mult)
{
	return Math.round(mult * 1e9) / 1e9;
}

/// How much of one type's cap a day's awards used. The only place usage is added up. Forgiven ones don't count
function sumDayCapUsed(day, type)
{
	const counted = (day?.awards ?? []).filter(c => c.ledger === type && !c.forgiven);
	return tidyFloat(counted.reduce((sum, c) => sum + c.appliedMult, 0));
}

/// A type's daily cap, as a part of the type's exp limit. Throws for a type without one, so a typo can't give a cap of 0
function getDailyCapMult(type)
{
	const cap = CAP[String(type).toUpperCase()]?.DAY_MULT;
	if (cap === undefined)
		throw new TypeError(`No daily cap for ${type}`);
	return cap;
}

/// Whether a day has a waiting note, so that it must stay
const hasWaitingNote = (day) => day.awards.some(c => c.waiting);

/// Whether a contribution is only the note of RPP that was paid, or was taken back (0)
const isRppNote = (c) => c.rppPaid !== undefined && c.appliedMult === 0;

///
/// What an award counted for a character before, for example before a restart, or undefined. A waiting note or a note of RPP isn't exp that was counted.
/// They can have the same pid, for a Level 20 who keeps their exp, or if an NPC has the name of the character who gets its exp
///
const findCountedExp = (rec, awardId, pid) =>
	Object.values(rec.days).flatMap(day => day.awards).find(c => c.awardId === awardId && c.pid === pid && !c.waiting && !isRppNote(c));

///
/// How much of what someone earned fits in what is left of a day. Never less than nothing, even if the day is already over the cap.
/// @day: The day in the character's record, or undefined if nothing was counted on it
/// → { prevMult, appliedMult }, as countAwardAgainstCap gives them
///
function calcWhatFits(day, type, earned)
{
	const prevMult = sumDayCapUsed(day, type);
	return { prevMult, appliedMult: tidyFloat(Math.min(earned, Math.max(0, getDailyCapMult(type) - prevMult))) };
}

/// Take days that are too old out of a record (not saved yet). `keep` is the day being written, which stays however old
function removeExpiredDays(rec, now, keep)
{
	for (const [key, day] of Object.entries(rec.days))
		if (key !== keep && time.getCapDayAge(key, now) >= LEDGER.DAYS_KEPT && !hasWaitingNote(day))
			delete rec.days[key];
}

/// Take contributions out of a record (not saved yet). @shouldRemove: Says for a contribution whether it goes
/// → what updateCapRecord needs: how many there were, and whether to save
function removeContributions(rec, shouldRemove)
{
	let removed = 0;
	for (const [key, day] of Object.entries(rec.days))
	{
		const kept = day.awards.filter(c => !shouldRemove(c));
		removed += day.awards.length - kept.length;
		// An emptied day is dropped, so the record doesn't keep days with nothing in them
		if (kept.length)
			day.awards = kept;
		else
			delete rec.days[key];
	}
	return { save: removed > 0, removed };
}

///
/// The cap record.
///   store   where records are kept: the database, unless a test passes one in memory
///   clock   the time now in ms, for tests that need a fixed one
///
function createLedger({ store = CapRecordDB.awardCapDB(), clock = Date.now } = {})
{
	///
	/// Read a character's record, let `change` edit it, then save it. If another approval saved it in between, start again
	/// with the new copy, so that neither is lost.
	/// `change(rec)` returns what the caller gets back, and sets `save` to false if there is nothing to save
	///
	async function updateCapRecord(user, char, change)
	{
		for (let attempt = 0; attempt < LEDGER.MAX_SAVE_ATTEMPTS; attempt++)
		{
			const rec = await store.loadCapRecord(user, char);
			const result = change(rec);
			if (result.save === false || await store.saveCapRecord(rec))
				return result;
		}
		throw new Error(`The cap record of ${char} kept changing while it was saved. Try again`);
	}

	///
	/// Count an award against each character's cap, on the day it was closed.
	/// Characters are done one after the other, and the same award can never be counted twice for a character: a second
	/// call gets back what the first one counted.
	/// @awardId: The award's DM approval post
	/// @type: Whose cap it uses: 'duel' or 'scene'
	/// @closedAt: When the session was closed (ms). Its day is the one that is used
	/// @entries: [{ user, char, earned, pid }]: what each character earned, as a part of the type's exp limit. pid is only given for exp that a player
	///   chose to give to this character: 'user:name', with the name of the NPC or Level 20 who earned it. It is counted next to what the character
	///   earned in the same award
	/// → for each entry, in the same order: { prevMult, appliedMult }
	///     prevMult      how much of that day's cap was already used before this award
	///     appliedMult   how much of `earned` fitted under the cap. Scale the exp by appliedMult / earned
	///
	async function countAwardAgainstCap({ awardId, type, closedAt, entries })
	{
		const key = time.getDayKey(closedAt);
		const results = [];
		for (const { user, char, earned, pid = `${user}:${char}` } of entries)
		{
			results.push(await updateCapRecord(user, char, (rec) =>
			{
				// Counted already: give back the same as then
				const old = findCountedExp(rec, awardId, pid);
				if (old)
					return { save: false, prevMult: old.prevMult, appliedMult: old.appliedMult };

				// Clear out old days on the way
				removeExpiredDays(rec, clock(), key);
				const day = rec.days[key] ??= { awards: [] };
				const { prevMult, appliedMult } = calcWhatFits(day, type, earned);
				day.awards.push({ awardId, pid, ledger: type, appliedMult, prevMult, forgiven: false, at: clock() });
				return { prevMult, appliedMult };
			}));
		}
		// Only the amounts go back to the caller
		return results.map(({ prevMult, appliedMult }) => ({ prevMult, appliedMult }));
	}

	///
	/// What countAwardAgainstCap would give back, without counting or saving anything (Calcs on a duel, types/duel/details.js).
	/// @award: As for countAwardAgainstCap, with { user, char, earned } as entries
	/// → for each entry, in the same order: { prevMult, appliedMult, isCounted }. isCounted says that the award was counted for them already, and the
	///   amounts are from then
	///
	async function previewAwardCap({ awardId, type, closedAt, entries })
	{
		const key = time.getDayKey(closedAt);
		return await Promise.all(entries.map(async ({ user, char, earned }) =>
		{
			const rec = await store.loadCapRecord(user, char);
			const old = findCountedExp(rec, awardId, `${user}:${char}`);
			const { prevMult, appliedMult } = old ?? calcWhatFits(rec.days[key], type, earned);
			return { prevMult, appliedMult, isCounted: old !== undefined };
		}));
	}

	///
	/// Take an award back out of its characters' caps (Undo), so that the cap it used is free again. Only this award's own
	/// contributions are removed: awards approved after it keep the share they got. All records of its players are looked through, because
	/// the exp of an NPC may be counted on a character who wasn't in the scene.
	/// Taking out one that isn't there changes nothing, so an Undo cut off by a restart can be carried on. A forgiven one is
	/// taken out too: it no longer counted, so that frees nothing more.
	/// @awardId: The award's DM approval post
	/// @users: The players in the award. One who is in it more than once may be given more than once
	/// RPP that was paid must be taken back first (payout.js), because its note goes with the contribution.
	/// → how many contributions were taken out. A day older than the record keeps (LEDGER.DAYS_KEPT) was cleared already, so its awards are no
	///   longer there to take out
	///
	async function refundAwardCap({ awardId, users })
	{
		let removed = 0;
		for (const user of new Set(users))
			for (const { char } of await store.loadPlayerCapRecords(user))
				removed += (await updateCapRecord(user, char, (rec) => removeContributions(rec, c => c.awardId === awardId))).removed;
		return removed;
	}

	///
	/// Take back the exp that was counted for one NPC or Level 20 of an award, whichever of the player's characters got it. Everything else stays: the
	/// rest of the award, their waiting note, and the note of RPP that was paid.
	/// @awardId: The award's DM approval post
	/// @user, @char: The player, and the name of the NPC or Level 20 who earned it
	///
	async function refundEntryCap({ awardId, user, char })
	{
		const isItsExp = (c) => c.awardId === awardId && c.pid === `${user}:${char}` && !c.waiting && !isRppNote(c);
		for (const { char: receiver } of await store.loadPlayerCapRecords(user))
			await updateCapRecord(user, receiver, (rec) => removeContributions(rec, isItsExp));
	}

	///
	/// Write a waiting note for each NPC or Level 20 whose player still has to choose, under their own name. One that has a contribution already keeps it,
	/// but a note of RPP that was taken back becomes the waiting note.
	/// @awardId, @type, @closedAt: As for countAwardAgainstCap
	/// @entries: [{ user, char, rppDue, log }]: the NPCs and Level 20s, the RPP each becomes if nobody chooses in time, and the id of the exp log post. The last
	///   two are kept on the note in case the award file is deleted (types/scene/deadline.js)
	///
	async function saveWaitingNotes({ awardId, type, closedAt, entries })
	{
		const key = time.getDayKey(closedAt);
		for (const { user, char, rppDue, log } of entries)
			await updateCapRecord(user, char, (rec) =>
			{
				const pid = `${user}:${char}`;
				const old = Object.values(rec.days).flatMap(day => day.awards).find(c => c.awardId === awardId && c.pid === pid);
				if (old?.rppPaid === 0 && !old.waiting)
				{
					Object.assign(old, { waiting: true, rppDue, log });
					return { save: true };
				}
				if (old)
					return { save: false };
				removeExpiredDays(rec, clock(), key);
				const day = rec.days[key] ??= { awards: [] };
				day.awards.push({ awardId, pid, ledger: type, appliedMult: 0, prevMult: 0, forgiven: false, waiting: true, rppDue, log, at: clock() });
				return { save: true };
			});
	}

	///
	/// Remove a waiting note, once the choice is saved in the award file. If RPP was paid for the choice, or taken back, that stays
	/// noted, and only the mark goes: the file may still say that it was paid, if a change was cut off.
	/// Nothing happens if there is no note.
	/// @awardId, @user, @char: As for refundEntryCap
	///
	async function removeWaitingNote({ awardId, user, char })
	{
		await updateCapRecord(user, char, (rec) =>
		{
			const isNote = (c) => c.awardId === awardId && c.waiting;
			const noted = Object.values(rec.days).flatMap(day => day.awards).filter(c => isNote(c) && c.rppPaid !== undefined);
			noted.forEach(c => { delete c.waiting; delete c.rppDue; delete c.log; });
			const { removed } = removeContributions(rec, isNote);
			return { save: removed > 0 || noted.length > 0 };
		});
	}

	///
	/// The waiting notes of days that are too old, for the nightly job: the time to choose is over.
	/// @type: The kind of award, such as 'scene'
	/// → [{ awardId, user, char, day, rppDue, log, isPaid }]: day is the one the session was closed on, rppDue and log are undefined on notes from before they
	///   were kept, and isPaid says that RPP was paid, but not saved in the file yet
	///
	async function getExpiredWaitingNotes(type)
	{
		const notes = [];
		for (const { user, char, days } of await store.loadAllCapRecords())
			for (const [day, { awards }] of Object.entries(days))
				if (time.getCapDayAge(day, clock()) >= LEDGER.DAYS_KEPT)
					for (const { awardId, rppDue, log, rppPaid } of awards.filter(c => c.waiting && c.ledger === type))
						notes.push({ awardId, user, char, day, rppDue, log, isPaid: rppPaid > 0 });
		return notes;
	}

	///
	/// Note how much RPP was paid to a character's player for an award, right after it was paid.
	/// @type, @closedAt: As for countAwardAgainstCap
	/// It goes on their waiting note if they have one, or else on a note of its own.
	/// @amount: The RPP. 0 when it was taken back
	///
	async function saveRppPaid({ awardId, type, closedAt, user, char, amount })
	{
		const pid = `${user}:${char}`;
		await updateCapRecord(user, char, (rec) =>
		{
			const old = Object.values(rec.days).flatMap(day => day.awards).find(c => c.awardId === awardId && c.pid === pid && (c.waiting || c.rppPaid !== undefined));
			if (old)
				old.rppPaid = amount;
			else
			{
				// It uses none of the cap
				const key = time.getDayKey(closedAt);
				removeExpiredDays(rec, clock(), key);
				const day = rec.days[key] ??= { awards: [] };
				day.awards.push({ awardId, pid, ledger: type, appliedMult: 0, prevMult: 0, forgiven: false, rppPaid: amount, at: clock() });
			}
			return { save: true };
		});
	}

	///
	/// The RPP that was paid for an award, and not taken back. A note is cleared with its day, as everything in the record.
	/// @awardId, @users: As for refundAwardCap
	/// @withTakenBack: Also give the notes that say it was taken back, with an amount of 0
	/// → [{ user, char, amount }]
	///
	async function getRppPaid({ awardId, users, withTakenBack = false })
	{
		const paid = [];
		for (const user of new Set(users))
			for (const { char, days } of await store.loadPlayerCapRecords(user))
				for (const { awardId: id, rppPaid } of Object.values(days).flatMap(day => day.awards))
					if (id === awardId && (rppPaid > 0 || (withTakenBack && rppPaid === 0)))
						paid.push({ user, char, amount: rppPaid });
		return paid;
	}

	///
	/// How much of one type's cap each of a player's characters used on a day, as a part of the type's exp limit (for /expcap).
	/// Read in one go, because /expcap shows every character at once
	/// @key: The day, as time.getDayKey gives it. Today if not given. Staff can look at the days the record still keeps
	/// → { char: mult }. Characters with no record are left out
	///
	async function getCharCapUsed(user, type, key = time.getDayKey(clock()))
	{
		const used = {};
		for (const rec of await store.loadPlayerCapRecords(user))
			used[rec.char] = sumDayCapUsed(rec.days[key], type);
		return used;
	}

	///
	/// Give a character their full cap back for today (Staff's Reset Daily Exp in /expcap). Today's contributions are kept,
	/// only marked as forgiven, so that undoing one of those awards later still finds it
	/// @types: Whose cap to give back: 'duel', 'scene' or both, in a list
	///
	async function resetDayCap(user, char, types)
	{
		const key = time.getDayKey(clock());
		await updateCapRecord(user, char, (rec) =>
		{
			const awards = rec.days[key]?.awards ?? [];
			const open = awards.filter(c => types.includes(c.ledger) && !c.forgiven);
			open.forEach(c => { c.forgiven = true; });
			return { save: open.length > 0 };
		});
	}

	///
	/// The nightly clean-up (handlers/timers/capReset.js): take the days that are too old out of every record, and delete records with no days left.
	/// A day stays while something was added to it in the last LEDGER.DAYS_KEPT days. That is an old award that was approved late: if the bot stops
	/// halfway through that, the next click needs the notes of what was counted and paid, or it would pay the RPP again. A day with a waiting note
	/// stays too, however old.
	/// A record that an approval saves at the same moment is left for the next night. Doing this twice changes nothing more.
	///
	async function clearOldDays()
	{
		const now = clock();
		const isOld = ([key, day]) => time.getCapDayAge(key, now) >= LEDGER.DAYS_KEPT && !hasWaitingNote(day)
			&& day.awards.every(c => now - c.at >= LEDGER.DAYS_KEPT * time.DAY_MS);
		for (const rec of await store.loadAllCapRecords())
		{
			const days = Object.entries(rec.days), kept = days.filter(day => !isOld(day));
			if (kept.length === 0)
				await store.deleteCapRecord(rec);
			else if (kept.length < days.length)
				await store.saveCapRecord({ ...rec, days: Object.fromEntries(kept) });
		}
	}

	return { countAwardAgainstCap, previewAwardCap, refundAwardCap, refundEntryCap, saveWaitingNotes, removeWaitingNote, getExpiredWaitingNotes, saveRppPaid, getRppPaid,
		getCharCapUsed, resetDayCap, clearOldDays };
}

module.exports = { createLedger, sumDayCapUsed };
