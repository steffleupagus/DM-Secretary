/// Duel outcome detection: pure, no Discord.
/// Moved from the Committed refactor's _autoDetectOutcome and the non-prompt half of _determineOutcome.
/// The winner prompt lives in the adapter's resolve stage.

/// Victors are teams marked as winners, or failing that, teams with HP left; the rest are defeated.
/// The outcome is valid when someone was defeated and their exp caps form a pool.
function autoDetectOutcome(duelData) {
	const hasWinners = duelData.teams.some(t => t.win);
	const victors = duelData.teams.filter(t => hasWinners ?  t.win : t.totalHP >  0);
	const defeats = duelData.teams.filter(t => hasWinners ? !t.win : t.totalHP <= 0);
	const totalCap = defeats.reduce((total, team) => total + team.xpCap, 0);
	return { victors, defeats, totalCap, valid: defeats.length > 0 && totalCap > 0 };
}

/// Mark the named teams as victors and every character's win flag (1 or 0)
function applyOutcome(duelData, victorTeams) {
	const victors = duelData.teams.filter(t => victorTeams.includes(t.team));
	const defeats = duelData.teams.filter(t => !victorTeams.includes(t.team));
	duelData.teams.forEach(t => t.win = victorTeams.includes(t.team));
	const winners = victors.flatMap(t => t.users);
	duelData.chars.forEach(c => c.win = winners.includes(c.user) ? 1 : 0);
	duelData.outcome = { victors: victors.map(t => t.team), defeats: defeats.map(t => t.team) };
	return duelData;
}

module.exports = {
	autoDetectOutcome,
	applyOutcome,
};
