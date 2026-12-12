///
/// RPP payouts (plan §7). The bot pays only RPP; players record exp, gold and loot themselves.
///
/// Each payment is marked on the entry's ledger contribution (Mongo) straight after it goes through, and only then
/// in the award. If the bot crashes before award.json is saved, the retry finds the marker and doesn't pay again.
/// (A crash in the instant between the payment and its marker can't be detected.)
///
/// Order: pay runs after ledger.apply; reverse runs BEFORE ledger.revert, which deletes the markers.
/// Only the dry-run payer exists so far, so nothing here can move real RPP.
///
const { AwardError } = require('./errors.js');
const record = require('./record.js');
const { isPending } = require('./ledger.js');

/// A payer that only logs. A payer is { pay(user, amount) }; a negative amount takes RPP back.
function dryRunPayer(log = console.log)
{
	return {
		async pay(user, amount)
		{
			log(`[payout dry run] ${user}: ${amount > 0 ? '+' : ''}${amount} RPP`);
		},
	};
}

/// RPP an entry is owed: its own RPP (Take RPP, or a DM's override) plus the overflow past the daily cap
function owed(p)
{
	return record.effective(p, 'rpp') + (p.reward.rpp.overflow ?? 0);
}

/// Build the payout functions for a ledger (see createLedger) and a payer
function createPayout({ ledger, payer = dryRunPayer() })
{
	/// The award's participants, or only those in `pids`
	const pick = (award, pids) => award.participants.filter(p => !pids || pids.includes(record.pid(p)));

	/// Send one payment, reporting a failure as an AwardError that says who and how much
	async function send(award, p, amount)
	{
		try
		{
			await payer.pay(p.user, amount);
		}
		catch (err)
		{
			throw new AwardError('PAYOUT_FAILED', { cause: { awardId: award.id, pid: record.pid(p), amount,
															 error: err?.message ?? String(err) } });
		}
	}

	/// Pay each entry the RPP it is owed, once. Pending entries are skipped until their choice is made.
	async function pay(award, pids = null)
	{
		for (const p of pick(award, pids))
		{
			// Already paid according to the award
			if (p.reward.rpp.paid !== null)
				continue;
			const contribution = await ledger.find(award, p);
			// Without a contribution there is nowhere to mark the payment, so a retry could pay twice
			if (!contribution)
				throw new AwardError('LEDGER_MISSING', { cause: { awardId: award.id, pid: record.pid(p) } });
			if (isPending(contribution))
				continue;
			// Paid before a crash, but the award wasn't saved: just copy the amount over. ?? null also covers a
			// marker that is missing rather than null.
			const already = contribution.rppPaid ?? null;
			const amount = already ?? owed(p);
			if (already === null && amount > 0)
			{
				await send(award, p, amount);
				await ledger.markPaid(award, p, amount);
			}
			p.reward.rpp.paid = amount;
		}
	}

	/// Take back exactly what each entry was paid, once
	async function reverse(award, pids = null)
	{
		for (const p of pick(award, pids))
		{
			const contribution = await ledger.find(award, p);
			// The marker is the truth while it exists. No contribution: if the day has left the window it was pruned,
			// so use the award's own figure; otherwise an earlier attempt at this undo already finished with it.
			const amount = contribution ? contribution.rppPaid : (ledger.isExpired(award) ? p.reward.rpp.paid : null);
			if (amount > 0)
			{
				await send(award, p, -amount);
				if (contribution)
					await ledger.markPaid(award, p, null);
			}
			p.reward.rpp.paid = null;
		}
	}

	return { pay, reverse };
}

module.exports = { createPayout, dryRunPayer, owed };
