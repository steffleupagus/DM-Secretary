/// Table rewards: exp, gold and Loot Points scaled per level.
/// Stub: the per-level amounts (CAP.TABLE.EXP / GOLD / LOOT) and Table's daily multiplier cap (CAP.TABLE.DAILY)
/// are still open (plan: Phase 5). expUtils.getTableExpCap exists in the live code but has not been
/// confirmed as the Table amounts.

const { CAP } = require('./caps.js');

/// Exp, gold and Loot Points for a level: { xp, gp, lp }
function getTableRewards(level) {
	const { EXP, GOLD, LOOT } = CAP.TABLE;
	if (!EXP || !GOLD || !LOOT)
		throw new Error(`Table reward amounts are not set yet (level ${level}); see the award plan, Phase 5`);
	return { xp: EXP[level] ?? 0, gp: GOLD[level] ?? 0, lp: LOOT[level] ?? 0 };
}

module.exports = {
	getTableRewards,
};
