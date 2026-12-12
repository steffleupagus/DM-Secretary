///
/// The daily ledger clean-up (plan §7): at the host's local midnight, delete cap usage that has left the window.
/// Caps don't depend on it. Usage is kept per close day, so a new day starts at zero even if this runs late or not at
/// all. handlers/timers/awardReset.js starts it with the bot; kept here, free of Discord, so it can be tested.
///
const time = require('./time.js');

///
/// Build the job.
///   ledger   see createLedger
///   onError  called with any error from a run; the next run is already planned by then
///   clock, setTimer, clearTimer   replacements for tests
///
function createResetJob({ ledger, onError, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout })
{
	let timer = null;

	/// Clean up once, now. Never throws.
	async function run()
	{
		try { await ledger.prune(); }
		catch (err) { await onError(err); }
	}

	/// Plan the next run. One timeout per night, worked out from the calendar: a fixed 24-hour interval would drift off
	/// midnight on the days the clocks change.
	function plan()
	{
		const now = clock();
		timer = setTimer(() =>
		{
			// Plan first, so that nothing that happens in this run can stop the later ones
			plan();
			return run();
		}, time.nextReset(now) - now);
	}

	/// Run now, to catch up on a midnight the bot was down for, and then every midnight. Starting it again (Discord can
	/// report "ready" more than once) replaces the timer instead of adding a second one.
	function start()
	{
		stop();
		plan();
		return run();
	}

	/// Stop running at midnight
	function stop()
	{
		clearTimer(timer);
		timer = null;
	}

	return { start, stop, run };
}

module.exports = { createResetJob };
