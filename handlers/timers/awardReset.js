///
/// Timer: the daily clean-up of the award ledger, at start-up and every midnight (utilities/awards/resetJob.js).
/// Runs in DEV too, which has its own ledger collection.
///
const { createLedger } = require('../../utilities/awards/ledger.js');
const { report } = require('../../utilities/awards/report.js');
const { createResetJob } = require('../../utilities/awards/resetJob.js');
const time = require('../../utilities/awards/time.js');

/// The running job, or null before the first start
let job = null;

/// Start the job. bot.js calls this once the database is connected.
async function startTimer(client)
{
	// Stop the one from an earlier start, which would otherwise carry on next to the new one
	stopTimer();
	// The reset follows the host's clock (§16.7), so show which time zone that is in case the host ever changes
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	console.log(`        • Starting timer: awardReset (next ${new Date(time.nextReset()).toString()}, ${zone})`);
	job = createResetJob({ ledger: createLedger(), onError: err => report({ client, stage: 'RESET' }, err) });
	await job.start();
}

/// Stop the job
function stopTimer()
{
	job?.stop();
}

/// Clean up right now, without changing the next run
async function triggerTimer()
{
	await job?.run();
}

module.exports = { name: 'awardReset', startTimer, stopTimer, triggerTimer };
