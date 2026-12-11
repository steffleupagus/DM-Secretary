///
/// AwardError: one error type for the whole pipeline (plan §3.4, §4).
///   code         stable id, e.g. 'STORE_READ' (text in constants TEXT.ERROR)
///   cause        data for the debug report (ids, statuses, validation errors); never shown to players
///   cancel       true when the user cancelled: report quietly, no debug ping
///   userMessage  overrides the TEXT.ERROR text shown to the user
/// report(ctx, err), which posts to config.debug[type] with award.json attached, comes with the pipeline (1f).
///
const { TEXT } = require('./constants.js');

/// The pipeline's error. Throw it with a code from TEXT.ERROR and any debugging data in `cause`.
class AwardError extends Error
{
	constructor(code, { cause, cancel = false, userMessage } = {})
	{
		// The message (for logs) leads with the code, so it can be searched for
		super(`${code}: ${TEXT.ERROR[code] ?? 'Unknown award error'}`, { cause });
		// name shows in stack traces; code is what callers and tests check; cancel marks a user cancel
		this.name = 'AwardError';
		this.code = code;
		this.cancel = cancel;
		// What the user sees: an explicit message, else the catalog text for the code, else the generic text
		this.userMessage = userMessage ?? TEXT.ERROR[code] ?? TEXT.ERROR.UNKNOWN;
	}
}

/// True if err is an AwardError (rather than a crash from somewhere else)
function isAwardError(err)
{
	return err instanceof AwardError;
}

/// Wrap any thrown value as an AwardError with the given code (an AwardError passes through unchanged)
function wrap(err, code = 'UNKNOWN', cause = {})
{
	// Already ours: keep its code and cause rather than burying it inside another error
	if (isAwardError(err))
		return err;
	// Keep the original message and stack in the cause so the debug report still shows where it came from
	return new AwardError(code, { cause: { ...cause, error: err?.message ?? String(err), stack: err?.stack } });
}

/// Plain-text summary for logs and debug embeds: code, message and cause
function describe(err)
{
	// First line: code (or error name) and the best message available
	const lines = [`${err?.code ?? err?.name ?? 'Error'}: ${err?.userMessage ?? err?.message ?? err}`];
	// Then the cause, pretty-printed, if there is one
	if (err?.cause !== undefined)
		lines.push(JSON.stringify(err.cause, null, 2));
	return lines.join('\n');
}

/// Public surface
module.exports = { AwardError, isAwardError, wrap, describe };
