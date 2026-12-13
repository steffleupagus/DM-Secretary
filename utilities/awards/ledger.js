///
/// Ledger: how much of each daily cap a character has used, per close day (plan §7).
///
/// Approving an award adds one "contribution" per entry to the record of the character who earns it, under the day
/// the session was closed. Undo removes it again. An entry is identified by (awardId, pid), so running apply or
/// revert twice changes nothing the second time.
///
/// A day's usage is always added up from its contributions by usedOn(); no running total is stored, so it can't
/// drift, and pending contributions are skipped in one place.
///
/// Order the actions must use (payout.js):  approve: apply → pay.   undo: reverse → revert.
/// Callers hold the award's lock and save award.json afterwards. All times are ms.
///
const { TYPE, KIND, REWARD_KINDS, ASSIGN, LEVEL, LEDGER, TIME } = require('./constants.js');
const { AwardError } = require('./errors.js');
const record = require('./record.js');
const time = require('./time.js');
const caps = require('./rules/caps.js');
const { tidy } = require('./rules/round.js');
const { mongoStore } = require('./ledgerStore.js');

// ── Reading a record ────────────────────────────────────────────────────

/// True if the contribution is an entry still waiting for a choice. Its appliedMult is a marker, not an amount.
function isPending(contribution)
{
	return contribution?.appliedMult === LEDGER.PENDING;
}

/// Mult used on a day for one award type. The ONLY place usage is added up; pending contributions don't count.
function usedOn(day, type)
{
	// Start from what the old dailyExp system counted on the switch-on day, if anything
	const seed = day?.seed?.[type] ?? 0;
	return tidy((day?.awards ?? [])
		.filter(c => c.ledger === type && !isPending(c))
		.reduce((sum, c) => sum + c.appliedMult, seed));
}

/// Find an entry's contribution among a player's records: { rec, day, contribution }, or null.
/// Looks in every record, because a reassigned entry may be charged to another of the player's characters.
function locate(records, award, pid)
{
	for (const rec of records)
	{
		const day = rec.days[award.dayKey];
		const contribution = day?.awards.find(c => c.awardId === award.id && c.pid === pid);
		if (contribution)
			return { rec, day, contribution };
	}
	return null;
}

/// Delete days past the window from a record (not saved yet). `keep` is a day to leave alone.
/// A day that still holds a pending contribution stays: the daily reset must turn it into RPP first (§16.20).
/// → true if anything was deleted
function pruneRecord(rec, now, keep = null)
{
	let changed = false;
	for (const key of Object.keys(rec.days))
	{
		if (key === keep || time.inWindow(key, TIME.LEDGER_DAYS, now) || rec.days[key].awards?.some(isPending))
			continue;
		delete rec.days[key];
		changed = true;
	}
	return changed;
}

// ── Reading an award ────────────────────────────────────────────────────

///
/// Where an entry counts and how: { kind, char, level }.
///   'charge'   earns exp: uses up the daily cap of `char` at `level`
///   'pending'  an NPC or Level 20 entry with no choice yet: recorded, but not charged or paid
///   'free'     uses no cap (Take RPP, or no level to earn at); recorded so payout has somewhere to mark RPP paid
/// char is null for entries with no character of their own to charge (an NPC).
///
function placeFor(award, p)
{
	// An NPC's name isn't one of the player's characters, so it goes on their char: null record
	const own = p.npc ? null : p.char;
	const choice = p.reassign?.to ?? null;
	// Only scenes and tables can be reassigned; a Level 20 duelist just earns (§16.3).
	// An entry that earned no mult has nothing to assign, so nobody is asked about it.
	if (award.type !== TYPE.DUEL && (p.npc || p.level >= LEVEL.MAX) && record.effectiveMult(p) > 0)
	{
		if (choice === null)
			return { kind: 'pending', char: own, level: p.level };
		if (choice === ASSIGN.RPP)
			return { kind: 'free', char: own, level: p.level };
		if (choice !== ASSIGN.KEEP)
			return { kind: 'charge', char: choice, level: p.reassign.toLevel };
		// Keep: falls through and is charged like any other character
	}
	return { kind: own !== null && p.level ? 'charge' : 'free', char: own, level: p.level };
}

/// Mult an entry earns: what was moved if it was reassigned to a character, else its own (DM override included).
/// The two differ when the target was already in the award, because then only the difference moves (§8.3).
function earnedMult(p)
{
	return p.reassign?.mult ?? record.effectiveMult(p);
}

/// Write an entry's cap result into the award: p.cap, each kind's `applied` amount, and the overflow RPP.
/// Works from the stored contribution, so a resumed approval gets the same numbers as the first attempt.
function writeResult(award, p, place, contribution)
{
	const charged = place.kind === 'charge';
	const { appliedMult, dayBefore } = contribution;
	const earned = earnedMult(p);
	const overflowMult = charged ? tidy(earned - appliedMult) : 0;
	const ratio = earned > 0 ? appliedMult / earned : 1;

	p.cap = charged ? { dayBefore, dayCap: caps.dayMultCap(award.type), appliedMult, overflowMult, ratio } : null;
	for (const kind of REWARD_KINDS[award.type])
	{
		if (kind === KIND.RPP)
			p.reward.rpp.overflow = caps.rppFromMult(overflowMult);
		else if (charged)
			p.reward[kind].applied = caps.scale(award.type, kind, record.effective(p, kind), ratio);
		else
			// Pending: not decided yet (null). Free: no exp, gold or loot (0).
			p.reward[kind].applied = place.kind === 'pending' ? null : 0;
	}
}

/// Remove an entry's cap result from the award (undo)
function clearResult(award, p)
{
	p.cap = null;
	for (const kind of REWARD_KINDS[award.type])
	{
		if (kind === KIND.RPP)
			p.reward.rpp.overflow = 0;
		else
			p.reward[kind].applied = null;
	}
}

// ── Ledger ──────────────────────────────────────────────────────────────

///
/// Build a ledger.
///   store  where records live (default: Mongo; tests pass an in-memory one)
///   clock  returns the current time in ms (tests pass a fixed one)
///
function createLedger({ store = mongoStore(), clock = Date.now } = {})
{
	///
	/// Read a player's records, let `change` edit them, and save. If another award saved the same record in the
	/// meantime, start again from fresh data. `change(records)` returns { rec, result }; no rec = nothing to save.
	///
	async function update(user, change)
	{
		for (let attempt = 0; attempt < LEDGER.RETRIES; attempt++)
		{
			const { rec, result } = await change(await store.forUser(user));
			if (!rec || await store.put(rec))
				return result;
		}
		throw new AwardError('LEDGER_BUSY', { cause: { user } });
	}

	/// The award's participants, or only those in `pids`. An unsaved award has no id to record against.
	function pick(award, pids)
	{
		if (!award.id)
			throw new TypeError('The award has no id yet; save it before using the ledger');
		return pids ? award.participants.filter(p => pids.includes(record.pid(p))) : award.participants;
	}

	/// True if the award's close day has left the window, so other awards on that day may be forgotten already
	function isExpired(award)
	{
		return !time.inWindow(award.dayKey, TIME.LEDGER_DAYS, clock());
	}

	/// The issues apply and revert report, for the caller to add to the award
	function issuesFor(award)
	{
		return isExpired(award) ? [{ code: 'LEDGER.WINDOW', data: { dayKey: award.dayKey } }] : [];
	}

	/// Cutover (removed in stage Zb): the first charge of a type today starts from what dailyExp already counted, so
	/// switching a type over mid-day doesn't give anyone a second daily cap
	async function seedDay(day, award, user, place)
	{
		const now = clock();
		// Already seeded, or not today: dailyExp only ever knows about the current day
		if (day.seed[award.type] !== undefined || award.dayKey !== time.dayKey(now))
			return;
		const unit = caps.unitCap(award.type, place.level);
		const exp = unit > 0 ? await store.legacyExp(user, place.char, award.type, time.nextReset(now)) : 0;
		// Stored even when 0, so it is only looked up once
		day.seed[award.type] = unit > 0 ? tidy(exp / unit) : 0;
	}

	/// Apply one entry; returns its contribution (the existing one if it was already applied)
	function applyOne(award, p)
	{
		const pid = record.pid(p);
		const place = placeFor(award, p);
		return update(p.user, async (records) =>
		{
			const found = locate(records, award, pid);
			if (found)
			{
				// Already applied. It must match the current choice; if not, a caller changed the choice without
				// reverting first, and carrying on would leave the old charge in place.
				const { rec, contribution } = found;
				const same = rec.char === place.char && isPending(contribution) === (place.kind === 'pending')
							 && !(place.kind === 'free' && contribution.appliedMult > 0);
				if (!same)
					throw new AwardError('LEDGER_MISMATCH', { cause: { awardId: award.id, pid, place, contribution } });
				return { result: contribution };
			}

			// The character's record and day, created if this is their first
			const rec = records.find(r => r.char === place.char) ?? { user: p.user, char: place.char, rev: null, days: {} };
			// Tidy up old days on the way, but keep the one being written even if it is old
			pruneRecord(rec, clock(), award.dayKey);
			const day = rec.days[award.dayKey] ??= { awards: [] };
			day.seed ??= {};

			let dayBefore = 0, appliedMult = place.kind === 'pending' ? LEDGER.PENDING : 0;
			if (place.kind === 'charge')
			{
				await seedDay(day, award, p.user, place);
				dayBefore = usedOn(day, award.type);
				({ appliedMult } = caps.split(earnedMult(p), dayBefore, caps.dayMultCap(award.type)));
			}
			const contribution = { awardId: award.id, pid, ledger: award.type, appliedMult, dayBefore,
								   rppPaid: null, at: clock() };
			day.awards.push(contribution);
			return { rec, result: contribution };
		});
	}

	///
	/// Charge an award's entries to their characters' caps on its close day, and write the results into the award.
	/// `pids` limits it to some entries (an assign after approval). Safe to repeat.
	/// → { issues }: LEDGER.WINDOW if the close day is too old for the cap to be checked properly
	///
	async function apply(award, pids = null)
	{
		// One at a time: two entries can be charged to the same character, and the second must see the first
		for (const p of pick(award, pids))
			writeResult(award, p, placeFor(award, p), await applyOne(award, p));
		return { issues: issuesFor(award) };
	}

	///
	/// Take an award's entries back out of the caps and clear their results. Safe to repeat.
	/// Refuses while RPP is still marked paid: the marker is deleted with the contribution, and without it the
	/// payment could no longer be taken back exactly once.
	///
	async function revert(award, pids = null)
	{
		for (const p of pick(award, pids))
		{
			const pid = record.pid(p);
			await update(p.user, (records) =>
			{
				const found = locate(records, award, pid);
				// Already removed, or pruned long ago: nothing to do
				if (!found)
					return {};
				if (found.contribution.rppPaid)
					throw new AwardError('LEDGER_PAID', { cause: { awardId: award.id, pid, contribution: found.contribution } });
				found.day.awards = found.day.awards.filter(c => c !== found.contribution);
				return { rec: found.rec };
			});
			clearResult(award, p);
		}
		return { issues: issuesFor(award) };
	}

	///
	/// What the award would look like if it were approved now: a copy with the cap results filled in. Saves nothing.
	/// An award that isn't posted yet has no id, so it gets a stand-in.
	///
	async function preview(award)
	{
		const copy = record.clone(award);
		copy.id ??= 'preview';
		// Run the real apply on a store that keeps its writes in memory, so later entries still see earlier ones
		const players = new Map();
		const overlay = {
			...store,
			async forUser(user)
			{
				if (!players.has(user))
					players.set(user, await store.forUser(user));
				return structuredClone(players.get(user));
			},
			async put(rec)
			{
				const others = players.get(rec.user).filter(r => r.char !== rec.char);
				players.set(rec.user, [...others, structuredClone(rec)]);
				return true;
			},
		};
		const { issues } = await createLedger({ store: overlay, clock }).apply(copy);
		return { award: copy, issues };
	}

	/// An entry's contribution, or null if it isn't applied
	async function find(award, p)
	{
		return locate(await store.forUser(p.user), award, record.pid(p))?.contribution ?? null;
	}

	/// Record the RPP paid for an entry (null = taken back). payout.js calls this right after each payment.
	async function markPaid(award, p, amount)
	{
		await update(p.user, (records) =>
		{
			const found = locate(records, award, record.pid(p));
			if (!found)
				throw new AwardError('LEDGER_MISSING', { cause: { awardId: award.id, pid: record.pid(p) } });
			found.contribution.rppPaid = amount;
			return { rec: found.rec };
		});
	}

	/// A record's pending contributions on the days `test` accepts: [{ user, char, dayKey, awardId, pid }]
	function pendingIn(rec, test)
	{
		return Object.keys(rec.days).filter(test).flatMap(dayKey => (rec.days[dayKey].awards ?? []).filter(isPending)
			.map(({ awardId, pid }) => ({ user: rec.user, char: rec.char, dayKey, awardId, pid })));
	}

	/// Every entry still waiting for a choice on one close day
	async function pendingOn(dayKey)
	{
		return (await store.all()).flatMap(rec => pendingIn(rec, key => key === dayKey));
	}

	///
	/// Daily reset: delete days past the window, and records left empty.
	/// → { overdue }: pending entries past their deadline. Their days are kept, so the caller can convert them to
	/// RPP and prune again. It covers every expired day, so a reset missed while the bot was down is caught up.
	///
	async function prune()
	{
		const now = clock();
		const overdue = [];
		for (const rec of await store.all())
		{
			overdue.push(...pendingIn(rec, key => !time.inWindow(key, TIME.LEDGER_DAYS, now)));
			if (!pruneRecord(rec, now))
				continue;
			// If an award saved this record in the meantime, both do nothing and the next reset prunes it
			if (Object.keys(rec.days).length)
				await store.put(rec);
			else
				await store.remove(rec);
		}
		return { overdue };
	}

	return { apply, revert, preview, find, markPaid, isExpired, pendingOn, prune };
}

module.exports = { createLedger, isPending, usedOn, placeFor, earnedMult };
