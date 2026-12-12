/// Shared by ledger.test.js and payout.test.js: an in-memory ledger store and a short way to build awards.
/// (`node --test` also runs this file by itself; it has no tests, so it just passes.)
const record = require('../../../utilities/awards/record.js');
const { usedOn } = require('../../../utilities/awards/ledger.js');
const { expFromMult } = require('../../../utilities/awards/rules/exp.js');

///
/// Same functions as ledgerStore.mongoStore, backed by a Map. Records are copied in and out, so (as with Mongo)
/// editing one has no effect until it is put, and a put from an old revision is refused.
///   legacy  { exp: { 'user:char:type': exp }, reset }: what the old dailyExp collection holds
///
function memoryStore({ legacy = { exp: {}, reset: 0 } } = {})
{
	const records = new Map();
	const keyOf = (rec) => JSON.stringify([rec.user, rec.char]);
	const all = () => structuredClone([...records.values()]);
	return {
		forUser: async (user) => all().filter(r => r.user === user),
		all: async () => all(),
		put: async (rec) =>
		{
			// A new record (rev null) must not exist yet; an existing one must be unchanged since it was read
			if ((records.get(keyOf(rec))?.rev ?? null) !== rec.rev)
				return false;
			records.set(keyOf(rec), structuredClone({ ...rec, rev: (rec.rev ?? 0) + 1 }));
			return true;
		},
		remove: async (rec) => records.get(keyOf(rec))?.rev === rec.rev && records.delete(keyOf(rec)),
		legacyExp: async (user, char, type, reset) =>
			(reset === legacy.reset && legacy.exp[`${user}:${char}:${type}`]) || 0,
		/// Test-only: a character's stored day, or undefined
		day: (user, char, key) => records.get(JSON.stringify([user, char]))?.days[key],
		/// Test-only: mult a character has used on a day
		used: (user, char, key, type) => usedOn(records.get(JSON.stringify([user, char]))?.days[key], type),
	};
}

/// An award closed at `loggedAt`, with exp worked out from each entry's mult.
/// entries: [{ user, char, level, mult, npc? }]
function makeAward(type, id, loggedAt, entries)
{
	const award = record.createAward({ type, loggedAt });
	award.id = id;
	award.participants = entries.map((entry) =>
	{
		const p = record.createParticipant(type, entry);
		p.reward.xp.calc = expFromMult(type, entry.level ?? 0, entry.mult);
		return p;
	});
	return award;
}

/// Set an entry's choice the way the assign action will: the mult that moves, with exp priced at the target's level
function assign(type, p, to, { toLevel = p.level, mult = p.mult } = {})
{
	p.reassign = { to, toLevel, mult };
	// Take RPP pays 1000 per mult; every other choice pays exp
	p.reward.rpp.calc = to === 'rpp' ? 1000 * mult : 0;
	p.reward.xp.calc = to === 'rpp' ? 0 : expFromMult(type, toLevel, mult);
}

module.exports = { memoryStore, makeAward, assign };
