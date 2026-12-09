/// Every reward cap, by award type: CAP.DUEL.EXP, CAP.DUEL.GOLD, CAP.SCENE.EXP, CAP.TABLE.LOOT, CAP.TABLE.DAILY, ...
/// - EXP, GOLD, LOOT: per-level tables (index = level, 0 to 20); LOOT is Loot Points
/// - DAILY: the daily multiplier allowance per character, user and type; one total caps exp, gold and Loot Points together
/// null means not decided yet. Values copied from the live code (utilities/expUtils.js and the Committed duel code);
/// the tests check they agree.

/// Freeze an object and everything inside it, so no code can change a cap at runtime
function deepFreeze(value) {
	if (value && typeof value === 'object') {
		Object.values(value).forEach(deepFreeze);
		Object.freeze(value);
	}
	return value;
}

const CAP = deepFreeze({
	DUEL: {
		/// Exp per level. Separate from the scene table: the plan records a possible future raise for duels only (step 8)
		EXP: [	0,		0,		0,
				150,	250,	500,
				600,	750,	900,
				1100,	1200,	1600,
				2000,	2200,	2500,
				2800,	3200,	3900,
				4200,	4900,	5700	],
		/// Gold per level
		GOLD: [	0,		0,		0,
				4,		8,		16,
				24,		32,		40,
				48,		56,		72,
				88,		104,	120,
				136,	152,	184,
				216,	248,	280		],
		DAILY: 1.0,
	},
	SCENE: {
		/// Roleplay exp per level (the live RP exp cap)
		EXP: [	0,		0,		0,
				150,	250,	500,
				600,	750,	900,
				1100,	1200,	1600,
				2000,	2200,	2500,
				2800,	3200,	3900,
				4200,	4900,	5700	],
		DAILY: 3.0,
	},
	TABLE: {
		// Not decided yet (plan: Phase 5)
		EXP: null,
		GOLD: null,
		LOOT: null,
		DAILY: null,
	},
});

/// The caps for an award type ('duel', 'scene' or 'table'), or undefined for an unknown type
function capsFor(type) { return CAP[String(type).toUpperCase()]; }

/// A per-level value from one of the tables above; 0 when the table isn't set or the level is out of range
function levelCap(table, level) { return table?.[level] ?? 0; }

module.exports = {
	CAP,
	capsFor,
	levelCap,
};
