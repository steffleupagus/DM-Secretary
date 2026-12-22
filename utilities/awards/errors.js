///
/// Two things can stop an award from being worked out:
///   a refusal   the session breaks a rule, like a duel with three characters. Nothing is broken. Throw a Refusal
///   a fault     something broke. Any other error counts as one, and report.js posts it to the debug channel
///
class Refusal extends Error
{
	/// @code: Short name for the reason, like 'DUEL_PARTICIPANTS', for tests and reports
	/// @message: The reason in plain words
	/// @award: Optionally, the award as far as it got, for the debug channel
	constructor(code, message, award = null)
	{
		super(message);
		this.name = 'Refusal';
		this.code = code;
		this.award = award;
	}
}

module.exports = { Refusal };
