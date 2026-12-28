///
/// Gives what was chosen for the exp of an NPC or a Level 20 in a scene, and takes it back. The exp goes to one of the player's characters, a Level 20
/// can also keep it, or it becomes RPP. Exp that doesn't fit under the character's daily cap becomes RPP too. The questions and the exp log post are in
/// assignExp.js. Approving a scene again after Undo gives the choices that were made before from here too (approval.js).
///
/// The choice is in the award file, in the entry's reassign (createSceneCharacter in record.js). An "entry" here is the NPC or Level 20 whose exp it is, from
/// the award's list of characters. These functions change the award they get. The approval post must be locked, and the caller saves the file unless it says otherwise.
///
/// Changing a choice goes in two steps, each with a save of the file: take the old one back, so that the entry waits again, then give the new one. So
/// a change that is cut off never leaves the file saying that something was given while it was taken back. A reset is only the first step.
///
/// Nothing can be chosen or changed after the deadline (time.getChoiceDeadline). What still waits then becomes RPP (giveRppToWaiting).
///
const { saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { ASSIGN, LEVEL, MULT, ROLEPLAY } = require('../../constants.js');
const { forgetRppTakenBack, setEntryRpp, takeBackDecidedRpp } = require('../../payout.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcAddedMult } = require('../../rules/reassign.js');
const time = require('../../time.js');
const { calcCappedExp, calcOverCapRpp } = require('./calc.js');

/// Whether a player must choose who gets this entry's exp: a Level 20 or an NPC that earned something. Not an NPC that gets RPP already (calcSceneRewards
/// in calc.js)
const needsChoice = ({ level, mult, reward }) => mult > 0 && (level === LEVEL.MAX || (level === LEVEL.NPC && !(reward.rpp.calc > 0)));

/// Whether nothing was chosen for an entry yet
const isWaiting = (p) => p.reassign === null;

/// Whether the time to choose is over for a scene
const isPastDeadline = (award) => Date.now() >= time.getChoiceDeadline(award.loggedAt);

/// Whether an entry became RPP because nobody chose in time
const isAutomatic = (p) => p.reassign?.by === null;

/// Whether an entry's exp was given to a character, also by keeping it, and not RPP
const wentToCharacter = (p) => p.reassign?.level > LEVEL.NPC;

/// The name of the character that an entry's exp was given to: its own for a Level 20 who kept it
const getReceiverName = ({ char, level, reassign }) => (level === LEVEL.MAX && reassign.char === ASSIGN.KEEP ? char : reassign.char);

/// What the cap record and the payments are kept under: the approval post, on the day the scene was closed
const getRecordId = (message, award) => ({ awardId: message.id, type: 'scene', closedAt: award.loggedAt });

/// The RPP that an entry gives instead of exp
const calcEntryRpp = ({ mult }) => mult * ROLEPLAY.RPP_MULT;

/// What an entry's waiting note is made from, for saveWaitingNotes in capTracker.js. @log: The id of the exp log post
const getWaitingNote = (entry, log) => ({ user: entry.user, char: entry.char, rppDue: calcEntryRpp(entry), log });

///
/// Give a new choice for an entry that is waiting. Throws if a payment fails. Then the entry still waits, and it can be tried again.
/// @message: The approval post
/// @entry: The NPC or Level 20
/// @target: Who gets it: { name, level }. The name is ASSIGN.KEEP for a Level 20 who keeps it, and the level is LEVEL.NPC for RPP
/// @by: Who chose, the player or Staff. null if nobody did in time
///
async function giveNewChoice(message, award, entry, target, by)
{
	const { user, char } = entry;
	// Clear what an earlier try left that was cut off before the file was saved: exp counted for another character. giveReward puts its RPP right
	await createLedger().refundEntryCap({ awardId: message.id, user, char });
	await forgetRppTakenBack({ awardId: message.id, user, char });

	// Always later than the other choices, because their order says what each one adds (calcMultFor)
	const at = Math.max(Date.now(), ...listChosen(award).map(p => p.reassign.at + 1));
	entry.reassign = { char: target.name, level: target.level, at, by };
	try
	{
		await giveReward(message, award, entry);
	}
	catch (error)
	{
		entry.reassign = null;
		throw error;
	}
}

///
/// Take back what was chosen for an entry, so that it waits again, and save the file. Only this entry's exp and RPP go. Others given to the same character
/// may get more exp now, because they only got what they added to it (calcAddedMult), and what fitted under its daily cap. Their RPP for what didn't fit
/// changes with it. Doing it again after a cut-off takes nothing twice.
/// @message, @entry: As for giveNewChoice
/// @by: Who is changing it
///
async function takeBackChoice(message, award, entry, by)
{
	const { user, char } = entry, id = getRecordId(message, award), ledger = createLedger();
	// Who had the exp. null after RPP
	const to = wentToCharacter(entry) ? getReceiverName(entry) : null;
	if (entry.reward.rpp.paid > 0)
	{
		// The amount comes from the file, because the notes in the cap record are cleared after a while
		await takeBackDecidedRpp({ awardId: message.id, by, decidedAt: award.decision.at, entries: [{ user, char, amount: entry.reward.rpp.paid }] });
		await ledger.saveRppPaid({ ...id, user, char, amount: 0 });
		delete entry.reward.rpp.paid;
	}
	await ledger.refundEntryCap({ awardId: message.id, user, char });
	await ledger.saveWaitingNotes({ ...id, entries: [getWaitingNote(entry, award.decision.log.id)] });
	entry.reassign = null;

	// Work out the others of the same character again, in the order they were given: they may add more now, or the cap may have room for more of
	// them. One that adds as much as before, and got all of it, stays as it is
	for (const other of listChosen(award).filter(p => p.user === user && wentToCharacter(p) && getReceiverName(p) === to))
	{
		const { mult, cap } = other.reassign;
		if (calcMultFor(award, other) === mult && cap.appliedMult === mult)
			continue;
		await ledger.refundEntryCap({ awardId: message.id, user, char: other.char });
		// It may be on the list from a change of its own that was cut off
		await forgetRppTakenBack({ awardId: message.id, user, char: other.char });
		await giveReward(message, award, other);
	}
	await saveAwardToPost(message, award, {});
}

/// Give everything that was chosen before the scene was undone, when it is approved again. Doing it again changes nothing. @award: A copy, as it
/// will be saved
async function giveKeptChoices(message, award)
{
	for (const entry of listChosen(award))
		await giveReward(message, award, entry);
}

///
/// Give RPP for every entry that still waits, because the deadline has passed. What was paid already, before a cut-off, isn't paid again. Throws if a
/// payment fails. The caller saves the file.
/// @message, @award: As for giveNewChoice
///
async function giveRppToWaiting(message, award)
{
	for (const entry of award.participants.filter(isWaiting))
		await giveNewChoice(message, award, entry, { name: ASSIGN.RPP, level: LEVEL.NPC }, null);
}

/// The entries with a choice, in the order in which they were chosen for
const listChosen = (award) => award.participants.filter(p => p.reassign).sort((a, b) => a.reassign.at - b.reassign.at);

///
/// Count an entry's exp against the cap of the character it goes to and pay RPP for what doesn't fit, or only pay the RPP. Puts in the award what that
/// gave. What was counted or paid already isn't again. RPP from before is changed to the right amount.
/// @entry: The NPC or Level 20, whose reassign says who gets it
///
async function giveReward(message, award, entry)
{
	const { user, char, reward: { rpp }, reassign: { level } } = entry, id = getRecordId(message, award);
	const setRpp = async (amount) =>
	{
		await setEntryRpp({ ...id, user, char, amount, inFile: rpp.paid });
		// Missing if there is none, as for everyone else
		delete rpp.paid;
		if (amount > 0)
			rpp.paid = amount;
	};
	if (!wentToCharacter(entry))
	{
		await setRpp(calcEntryRpp(entry));
		entry.reassign.mult = entry.mult;
		return;
	}
	const mult = calcMultFor(award, entry);
	const [cap] = await createLedger().countAwardAgainstCap({ ...id, entries: [{ user, char: getReceiverName(entry), earned: mult, pid: `${user}:${char}` }] });
	Object.assign(entry.reassign, { mult, xp: calcCappedExp(level, calcSceneExp(level, mult), mult, cap).xp, cap });
	await setRpp(calcOverCapRpp(mult, cap));
}

/// The multiplier that an entry adds for the character it goes to, next to what that character already got exp for in this scene: their own roleplay,
/// and what was given to them earlier. The own roleplay of a Level 20 only counts once they chose to keep it
function calcMultFor(award, entry)
{
	const { user, reassign: { at } } = entry, to = getReceiverName(entry);
	const hasNoChoice = (p) => p.reassign === undefined && p.char === to && p.level > LEVEL.NPC;
	const isEarlier = (p) => wentToCharacter(p) && getReceiverName(p) === to && p.reassign.at < at;
	return calcAddedMult(entry.rp, award.participants.filter(p => p.user === user && (hasNoChoice(p) || isEarlier(p))).map(p => p.rp), MULT.SCENE);
}

module.exports = { needsChoice, getWaitingNote, isWaiting, isPastDeadline, isAutomatic, wentToCharacter, getReceiverName, giveNewChoice, takeBackChoice, giveKeptChoices,
	giveRppToWaiting };
