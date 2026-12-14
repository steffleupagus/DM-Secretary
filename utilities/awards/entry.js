///
/// Reading one entry (participant) of an award: where it counts, what it earns, the RPP it is owed, and whether its
/// player should hear about it.
/// Pure, and shared by the ledger, payouts and every view. Kept apart from ledger.js and payout.js, so that showing an
/// award never loads the code that stores or pays it.
///
const { TYPE, KIND, ASSIGN, LEVEL } = require('./constants.js');
const record = require('./record.js');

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

/// RPP an entry is owed: its own RPP (Take RPP, or a DM's override) plus the overflow past the daily cap
function owed(p)
{
	return record.effective(p, KIND.RPP) + (p.reward.rpp.overflow ?? 0);
}

/// True if the player should be pinged about an approved entry: it got exp, gold, loot or RPP, or it is an NPC or Level 20
/// waiting for their choice, which they can only make if they know about it.
function needsPing(award, p)
{
	return placeFor(award, p).kind === 'pending' || owed(p) > 0 || Object.values(p.reward).some(reward => reward.applied > 0);
}

module.exports = { placeFor, earnedMult, owed, needsPing };
