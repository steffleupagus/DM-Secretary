///
/// Gives what was chosen for an NPC in a scene, exp for one of the player's characters or RPP, and takes it back. The questions and the exp log post are in
/// assignNPC.js. Approving a scene again after Undo gives the choices that were made before from here too (approval.js).
///
/// The choice is in the award file, in the NPC's reassign (createSceneCharacter in record.js). These functions change the award they get. The approval post
/// must be locked, and the caller saves the file unless it says otherwise.
///
/// Changing a choice goes in two steps, each with a save of the file: take the old one back, so that the NPC waits again, then give the new one. So
/// a change that is cut off never leaves the file saying that something was given while it was taken back.
///
const { saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { LEVEL, MULT, ROLEPLAY } = require('../../constants.js');
const { forgetRppTakenBack, payAwardRpp, takeBackDecidedRpp, takeBackNotedRpp } = require('../../payout.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcAddedMult } = require('../../rules/reassign.js');
const { calcCappedExp } = require('./calc.js');

/// Whether a player must choose who gets this entry's exp: an NPC that earned something, and doesn't get RPP already (calcSceneRewards in calc.js)
const needsChoice = ({ level, mult, reward }) => level === LEVEL.NPC && mult > 0 && !(reward.rpp.calc > 0);

/// Whether nothing was chosen for an NPC yet
const isWaiting = (p) => p.reassign?.to === null;

/// Whether an NPC's exp went to a character, and not RPP
const wentToCharacter = (p) => p.reassign?.toLevel > LEVEL.NPC;

/// What the cap record and the payments are kept under: the approval post, on the day the scene was closed
const getRecordId = (message, award) => ({ awardId: message.id, type: 'scene', closedAt: award.loggedAt });

///
/// Give a new choice for an NPC that is waiting. Throws if a payment fails. Then the NPC still waits, and it can be tried again.
/// @message: The approval post
/// @npc: The NPC, from the award's list of characters
/// @target: Who gets it: { name, level }, with level LEVEL.NPC for RPP
/// @by: Who chose. If that was Staff, the player's one choice is used just the same
///
async function giveNewChoice(message, award, npc, target, by)
{
	const { user, char } = npc;
	// Clear what an earlier try left that was cut off before the file was saved: exp counted for another character, or RPP
	await createLedger().refundNPCCap({ awardId: message.id, user, npc: char });
	await forgetRppTakenBack({ awardId: message.id, user, char });
	if (target.level > LEVEL.NPC)
		await takeBackNotedRpp({ ...getRecordId(message, award), users: [user], npc: char });

	// Always later than the other choices, because their order says what each one adds (calcMultFor)
	const at = Math.max(Date.now(), ...listChosen(award).map(p => p.reassign.at + 1));
	npc.reassign = { to: target.name, toLevel: target.level, at, by, playerUsed: true };
	try
	{
		await giveReward(message, award, npc);
	}
	catch (error)
	{
		npc.reassign = { to: null };
		throw error;
	}
}

///
/// Take back what was chosen for an NPC, so that it waits again, and save the file. Only this NPC's exp or RPP goes. NPCs given to the same character
/// may get more now, because they only got what they added to it (calcAddedMult), and what fitted under its daily cap. Doing it again after a cut-off takes nothing twice.
/// @message, @npc: As for giveNewChoice
/// @by: Who is changing it
///
async function takeBackChoice(message, award, npc, by)
{
	const { user, char } = npc, { to } = npc.reassign, id = getRecordId(message, award), ledger = createLedger();
	const hadExp = wentToCharacter(npc);
	if (npc.reward.rpp.paid > 0)
	{
		// The amount comes from the file, because the notes in the cap record are cleared after a while
		await takeBackDecidedRpp({ awardId: message.id, by, decidedAt: award.decision.at, entries: [{ user, char, amount: npc.reward.rpp.paid }] });
		await ledger.saveRppPaid({ ...id, user, char, amount: 0 });
		delete npc.reward.rpp.paid;
	}
	await ledger.refundNPCCap({ awardId: message.id, user, npc: char });
	await ledger.saveWaitingNotes({ ...id, entries: [npc] });
	npc.reassign = { to: null };

	// Work out the others of the same character again, in the order they were given: they may add more now, or the cap may have room for more of
	// them. One that adds as much as before, and got all of it, stays as it is
	for (const other of hadExp ? listChosen(award).filter(p => p.user === user && wentToCharacter(p) && p.reassign.to === to) : [])
	{
		const { mult, cap } = other.reassign;
		if (calcMultFor(award, other) === mult && cap.appliedMult === mult)
			continue;
		await ledger.refundNPCCap({ awardId: message.id, user, npc: other.char });
		await giveReward(message, award, other);
	}
	await saveAwardToPost(message, award, {});
}

/// Give everything that was chosen before the scene was undone, when it is approved again. Doing it again changes nothing. @award: A copy, as it
/// will be saved
async function giveKeptChoices(message, award)
{
	for (const npc of listChosen(award))
		await giveReward(message, award, npc);
}

/// The NPCs with a choice, in the order in which they were chosen for
const listChosen = (award) => award.participants.filter(p => p.reassign && !isWaiting(p)).sort((a, b) => a.reassign.at - b.reassign.at);

///
/// Count an NPC's exp against the cap of the character it goes to, or pay the RPP, and put in the award what that gave. What was counted or paid
/// already isn't again.
/// @npc: The NPC, whose reassign says who gets it
///
async function giveReward(message, award, npc)
{
	const { user, char, reassign: { to, toLevel } } = npc, id = getRecordId(message, award);
	if (!wentToCharacter(npc))
	{
		const amount = npc.mult * ROLEPLAY.RPP_MULT;
		await payAwardRpp({ ...id, entries: [{ user, char, amount }] });
		npc.reward.rpp.paid = amount;
		npc.reassign.mult = npc.mult;
		return;
	}
	const mult = calcMultFor(award, npc);
	const [cap] = await createLedger().countAwardAgainstCap({ ...id, entries: [{ user, char: to, earned: mult, pid: `${user}:${char}` }] });
	Object.assign(npc.reassign, { mult, xp: calcCappedExp(toLevel, calcSceneExp(toLevel, mult), mult, cap).xp, cap });
}

/// The multiplier that an NPC adds for the character it goes to, next to what that character already got exp for in this scene: their own roleplay,
/// and that of NPCs given to them earlier
function calcMultFor(award, npc)
{
	const { user, reassign: { to, at } } = npc;
	const isEarlier = (p) => (wentToCharacter(p) ? p.reassign.to === to && p.reassign.at < at : p.char === to && p.level > LEVEL.NPC);
	return calcAddedMult(npc.rp, award.participants.filter(p => p.user === user && isEarlier(p)).map(p => p.rp), MULT.SCENE);
}

module.exports = { needsChoice, isWaiting, wentToCharacter, giveNewChoice, takeBackChoice, giveKeptChoices };
