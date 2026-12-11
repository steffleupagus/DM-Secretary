/// Award ledger: applies and reverses an approved award's daily caps and RPP, exactly once.
///
/// An award counts against the allowance of the day it was logged (session.loggedAt, UTC), not the day
/// the DM approves it. There is no ledger collection. State lives in two places:
/// - dailyExp (Mongo), one record per character, user and type, holding the last DAYS_KEPT logged days:
///   each day's multiplier total and the awards applied to it. The award list makes apply safe to retry
///   after a crash; older days are dropped on the next write, so nothing piles up.
/// - session.applied (in session.json on the DM approval message): what each character got, which is
///   everything undo needs, and the award's lasting record.
///
/// Exp, gold and Loot Points only count toward the cap; the bot never adds them to a character
/// (players log them with !xp, !gold and !loot). RPP is the only reward the bot pays, through UnbelievaBoat.
/// Callers hold the approval message's mutex and save session.json afterwards. Times are Unix seconds.

const { applyDailyCap, scaleAmount } = require('./rules/exp.js');
const { capsFor } = require('./rules/caps.js');

const CAPPED_KINDS = ['xp', 'gp', 'lp'];
const KINDS = [...CAPPED_KINDS, 'rpp'];
const DAY = 24 * 60 * 60;
const DAYS_KEPT = 7;	// Logged days kept per character; older awards are checked against an empty day

class LedgerError extends Error {
	constructor(code, message) {
		super(message);
		this.name = 'LedgerError';
		this.code = code;
	}
}

/// The UTC day a time falls in, as the Unix seconds of its midnight
function dayOf(at) { return Math.floor(at / DAY) * DAY; }

/// The oldest logged day still kept at time `at`
function oldestKept(at) { return dayOf(at) - (DAYS_KEPT - 1) * DAY; }

function charKey(entry) { return `${entry.user}\u0000${entry.char}`; }

/// Collect a session's rewards per character: { user, char, mult, amounts: { xp, gp, lp }, rpp }
/// Capped rewards (xp, gp, lp) must carry the award multiplier in calc.mult.
function awardsFromSession(session) {
	const awards = new Map();
	for (const reward of session.rewards ?? []) {
		if (!KINDS.includes(reward.kind)) throw new LedgerError('BAD_KIND', `Unknown reward kind: ${reward.kind}`);
		const key = charKey(reward);
		if (!awards.has(key))
			awards.set(key, { user: reward.user, char: reward.char, mult: 0, amounts: { xp: 0, gp: 0, lp: 0 }, rpp: 0 });
		const award = awards.get(key);
		const amount = reward.final ?? reward.override ?? reward.calculated ?? 0;
		if (reward.kind === 'rpp') { award.rpp += amount; continue; }
		const mult = reward.calc?.mult;
		if (!(mult >= 0)) throw new LedgerError('NO_MULT', `${reward.char}: ${reward.kind} reward has no calc.mult`);
		award.mult = mult;
		award.amounts[reward.kind] = amount;
	}
	return [...awards.values()];
}

/// dailyExp in Mongo: { days: [{ day, mult, sessions: [{ id, mult, rpp, paid }] }] } per character, user and type.
/// The old exp code's fields (exp, cap, reset) are left alone.
function mongoDaily() {
	const DailyExp = require('../../database/dailyExpSchema.js');
	return {
		async get({ char, user, type }) {
			const record = await DailyExp.findOne({ name: char, user, type }).lean();
			return record?.days ?? [];
		},
		set: ({ char, user, type }, days) =>
			DailyExp.updateOne({ name: char, user, type }, { $set: { days } }, { upsert: true }),
	};
}

/// RPP through UnbelievaBoat, in the bot's one server; a negative amount is a refund
function unbPayer() {
	let client = null, guild = null;
	return {
		async pay(user, amount) {
			if (!client) {
				const unbapi = require('unb-api');
				client = new unbapi.Client(process.env.UBTOKEN);
				guild = require(`../../config/${process.env.mod || ''}_config.json`).GUILDID;
			}
			await client.editUserBalance(guild, user, { cash: amount });
		},
	};
}

/// @daily - storage for the kept days (see mongoDaily for the shape); defaults to Mongo
/// @payer - { pay(user, amount) }; defaults to UnbelievaBoat
function createLedger({ daily, payer } = {}) {
	daily = daily ?? mongoDaily();
	payer = payer ?? unbPayer();

	/// A character's kept days, without those too old to keep, and the entry for `day` (added if missing)
	async function load(key, day, at) {
		const days = (await daily.get(key)).filter(d => d.day >= oldestKept(at)).map(d => ({ ...d, sessions: [...d.sessions] }));
		let entry = days.find(d => d.day === day);
		if (!entry) {
			entry = { day, mult: 0, sessions: [] };
			days.push(entry);
			days.sort((a, b) => a.day - b.day);
		}
		return { days, entry };
	}

	/// Apply an approved session's rewards against its logged day's caps and pay its RPP.
	/// Sets session.applied (save session.json afterwards) and returns it:
	/// { at, by, day, stale, chars: [{ user, char, mult, allowed, requested, recorded, rpp, rppReward, rppOverflow, capped }] }
	/// stale: the logged day is older than DAYS_KEPT, so earlier awards that day may not have been counted.
	/// A character already in that day's list is not counted again; its unpaid RPP, if any, is paid.
	/// A dry run returns the same result without writing dailyExp, paying, or setting session.applied.
	async function apply(session, { at, by = null, dryRun = false } = {}) {
		if (!session?.id) throw new LedgerError('NO_SESSION_ID', 'The session has no id (it is set when the DM approval message is posted)');
		if (!Number.isInteger(at)) throw new LedgerError('BAD_TIME', 'apply needs `at` in Unix seconds');
		if (!Number.isInteger(session.loggedAt)) throw new LedgerError('BAD_TIME', 'The session has no loggedAt in Unix seconds');
		if (session.applied) throw new LedgerError('ALREADY_APPLIED', 'This award was already applied; undo it first');
		const cap = capsFor(session.type)?.DAILY;	// e.g. CAP.DUEL.DAILY
		const day = dayOf(session.loggedAt);

		const chars = [];
		for (const award of awardsFromSession(session)) {
			const { user, char } = award;
			const key = { char, user, type: session.type };
			const hasCapped = CAPPED_KINDS.some(kind => award.amounts[kind] > 0);
			if (hasCapped && cap == null) throw new LedgerError('NO_DAILY_CAP', `No daily cap is set for ${session.type} awards`);

			const { days, entry } = await load(key, day, at);
			let mine = entry.sessions.find(s => s.id === session.id);
			let allowed, rppOverflow;
			if (mine) {
				// Applied before a crash or a failed save: reuse what was recorded
				allowed = mine.mult;
				rppOverflow = mine.rpp - award.rpp;
			}
			else {
				const result = hasCapped ? applyDailyCap(award.mult, entry.mult, cap) : { allowed: 0, rpp: 0 };
				allowed = result.allowed;
				rppOverflow = result.rpp;
				mine = { id: session.id, mult: allowed, rpp: award.rpp + rppOverflow, paid: false };
				if (!dryRun) {
					entry.mult += allowed;
					entry.sessions.push(mine);
					await daily.set(key, days);
				}
			}

			if (!dryRun && !mine.paid && mine.rpp > 0) {
				await payer.pay(user, mine.rpp);
				mine.paid = true;
				await daily.set(key, days);
			}

			const recorded = {};
			for (const kind of CAPPED_KINDS) recorded[kind] = scaleAmount(award.amounts[kind], award.mult, allowed);
			chars.push({ user, char, mult: award.mult, allowed, requested: award.amounts, recorded,
						 rpp: mine.rpp, rppReward: award.rpp, rppOverflow, capped: rppOverflow > 0 });
		}

		const applied = { at, by, day, stale: day < oldestKept(at), chars };
		if (!dryRun) session.applied = applied;
		return applied;
	}

	/// Undo an applied session: take it out of its logged day's totals (if that day is still kept) and refund its RPP.
	/// Clears session.applied (save session.json afterwards) and returns { at, by, chars: [{ user, char, restored, refunded }] }
	/// If it fails partway, save session.json anyway: each refund is marked as it is made, so a retry won't repeat it.
	async function reverse(session, { at, by = null } = {}) {
		if (!Number.isInteger(at)) throw new LedgerError('BAD_TIME', 'reverse needs `at` in Unix seconds');
		if (!session?.applied) return { at, by, chars: [] };
		const { day } = session.applied;

		const chars = [];
		for (const applied of session.applied.chars) {
			const { user, char } = applied;
			const key = { char, user, type: session.type };
			// Remove it from the day's list first, so a retry after a failed refund can't subtract twice
			const days = await daily.get(key);
			const entry = days.find(d => d.day === day);
			const mine = entry?.sessions.find(s => s.id === session.id);
			let restored = 0;
			if (mine) {
				restored = Math.min(mine.mult, entry.mult);
				const kept = days.filter(d => d.day >= oldestKept(at))
					.map(d => d !== entry ? d : { day, mult: Math.max(0, entry.mult - mine.mult), sessions: entry.sessions.filter(s => s !== mine) });
				await daily.set(key, kept);
			}
			let refunded = 0;
			if (applied.rpp > 0 && !applied.refundedAt) {
				await payer.pay(user, -applied.rpp);
				applied.refundedAt = at;
				refunded = applied.rpp;
			}
			chars.push({ user, char, restored, refunded });
		}

		session.applied = null;
		return { at, by, chars };
	}

	/// Testing only: forget everything counted on the session's logged day for its characters.
	/// Pays and refunds nothing. Returns [{ user, char, cleared }] (cleared = the multiplier dropped)
	async function resetDaily(session) {
		const day = dayOf(session.loggedAt);
		const seen = new Set();
		const chars = [];
		for (const { user, char } of session.participants ?? []) {
			if (!user || !char || seen.has(charKey({ user, char }))) continue;
			seen.add(charKey({ user, char }));
			const key = { char, user, type: session.type };
			const days = await daily.get(key);
			const entry = days.find(d => d.day === day);
			if (entry) await daily.set(key, days.filter(d => d !== entry));
			chars.push({ user, char, cleared: entry?.mult ?? 0 });
		}
		return chars;
	}

	return { apply, reverse, resetDaily };
}

module.exports = {
	KINDS,
	DAYS_KEPT,
	LedgerError,
	dayOf,
	awardsFromSession,
	createLedger,
};
