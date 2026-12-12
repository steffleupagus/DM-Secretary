///
/// Award pipeline constants, grouped by concern (plan §13).
/// The cap tables are copies of today's expUtils tables (Phase 1 adds new files only). test/awards/constants.test.js
/// checks they still match expUtils until expUtils is switched to read them from here.
///

/// Award types. The value is also the ledger key and the config.debug channel key.
const TYPE   = { DUEL: 'duel', SCENE: 'scene', TABLE: 'table' };
/// Award lifecycle (§5, §9). APPLYING / REVERTING are write-ahead markers: an approve or undo was started but not
/// finished (e.g. a crash), so the next click resumes it.
const STATUS = { PENDING: 'pending', APPLYING: 'applying', APPROVED: 'approved', REVERTING: 'reverting',
				 REJECTED: 'rejected', VOID: 'void' };
/// Reward kinds: experience, RP points (the only kind the bot pays), gold and loot points
const KIND   = { XP: 'xp', RPP: 'rpp', GP: 'gp', LP: 'lp' };
/// How a session was closed (§11.1): slash command, context menu, thread archive, or the table's close button
const CLOSURE = { COMMAND: 'command', CONTEXT: 'context', ARCHIVE: 'archive', TABLE_CLOSE: 'tableClose' };

/// Per-level tables are indexed by level (0-20). DAY_MULT is the daily cap in mult units (§8.1).
const CAP =
{
	DUEL:
	{
		/// Duel exp unit by level (getDuelExpCap): 1 mult = this much exp
		//		 0     1     2     3     4     5     6     7     8     9    10    11    12    13    14    15    16    17    18    19    20
		EXP:	[0,    0,    0,  150,  250,  500,  600,  750,  900, 1100, 1200, 1600, 2000, 2200, 2500, 2800, 3200, 3900, 4200, 4900, 5700],
		/// 1v1 parity exp by the loser's level: [winner, loser] (getDuelExp)
		PARITY:	[[0, 0], [0, 0], [0, 0], [113, 37], [188, 62], [375, 125], [450, 150], [563, 187], [675, 225],
				 [825, 275], [900, 300], [1200, 400], [1500, 500], [1650, 550], [1875, 625], [2100, 700], [2400, 800],
				 [2925, 975], [3150, 1050], [3675, 1125], [4275, 1425]],
		/// Gold cap by level (goldPerLevel, §8.4)
		GP:		[0,    0,    0,    4,    8,   16,   24,   32,   40,   48,   56,   72,   88,  104,  120,  136,  152,  184,  216,  248,  280],
		/// At most 1 mult of duel rewards per character per day; the excess is paid as RPP
		DAY_MULT: 1,
	},
	SCENE:
	{
		/// Scene exp unit by level (getRPExpCap): exp = unit × RP mult
		EXP:	[0,    0,    0,  150,  250,  500,  600,  750,  900, 1100, 1200, 1600, 2000, 2200, 2500, 2800, 3200, 3900, 4200, 4900, 5700],
		/// Up to 3 mult of scene rewards per character per day
		DAY_MULT: 3,
	},
	TABLE:
	{
		/// Table exp unit by level (getTableExpCap)
		EXP:	[0,    0,    0,  500,  500, 1000, 1000, 1000, 1000, 1000, 1000, 1500, 1500, 1500, 1500, 1500, 1500, 2000, 2000, 2000, 2000],
		GP:		null,	// TBD §16.11: per-level values not decided yet (blocks 7b)
		LP:		null,	// TBD §16.11
		/// At most 1 mult of table rewards per character per day
		DAY_MULT: 1,
	},
};

/// Hybrid RP mult settings (today's calculateHybridRPMult numbers). Table has its own copy (§16.1).
/// A function, so each call returns a fresh object and scene and table can be retuned independently.
const MULT_SETTINGS = () => ({
	SWITCH: { CHARS: 5000 },	// Multi-day curve once total ≥ CHARS and days > 1
	// Single-day curve (calculateSingleDayRPMult): A, B shape the curve; RP below LOW earns 0; HIGH scales length
	SINGLE: { A: 1.4, B: 0.8, LOW: 500, HIGH: 10000, ROUND: 0.1 },
	// Multi-day curve (calculateMultiDayRPMult): a sigmoid that tops out at CAP mult
	MULTI:  { A: 10, B: 3.1, CAP: 3, HIGH: 20000, ROUND: 0.1 },
});
/// RP mult settings per type that earns from RP length
const MULT = { SCENE: MULT_SETTINGS(), TABLE: MULT_SETTINGS() };

/// Duel gold purse shares (Phase 3) and team exp (Phase 8)
const SHARE = { VICTOR: 0.75, PARTIAL: 0.5, DEFEAT: 0.25 };

/// RPP paid per mult: NPC "Take RPP" and cap overflow (§8.2)
const RPP = { PER_MULT: 1000 };

/// Rounding step per reward kind (§8.2). LP may change with §16.19.
/// A type group (DUEL) overrides a kind for that type only: duel exp keeps today's exact values, like 563,
/// rounded to whole exp instead of to 10 (§16.21). rules/caps.roundStep(type, kind) picks the right one.
const ROUND = { XP: 10, RPP: 10, GP: 1, LP: 1, DUEL: { XP: 1 } };

/// Level markers. Assign targets are MIN_TARGET..MAX_TARGET, Level 20 included (§16.18).
/// In scenes and tables, an entry at MAX waits for a choice like an NPC entry (keep, assign or take RPP).
/// NPC and SKIP are the special "level" values the RP identify step uses for NPC posts and ignored users.
const LEVEL = { MAX: 20, MIN_TARGET: 3, MAX_TARGET: 20, NPC: 0, SKIP: -1 };

/// Special values of participant.reassign.to (otherwise it is a character name, §8.3).
/// KEEP is for Level 20 entries only: take the award on the Level 20 character itself.
const ASSIGN = { KEEP: 'keep', RPP: 'rpp' };

/// Minimum RP to earn (DEV overrides will come from config, not ternaries)
const RP = { MIN: { CHARS: 750, POSTS: 3, SCENE_CHARS: 100 } };

/// Discord and matching limits
const LIMIT = {
	// Discord: characters per embed field, characters per message's embeds, customId length, modal text length
	FIELD: 1024, EMBED: 6000, CUSTOM_ID: 100, MODAL: 4000,
	// Character-name matching: ≥ OK is accepted without asking; below MIN is never auto-picked
	MATCH: { OK: 0.9, MIN: 0.15 },
	// A session spanning more days than this gets the SOURCE.LONG_SPAN note
	SPAN_DAYS: 14,
};

/// Time settings: reset at host-local midnight (§16.7); the ledger keeps the last LEDGER_DAYS close days.
/// PROMPT is how long (ms) a player prompt waits for an answer.
const TIME = { ZONE: 'local', LEDGER_DAYS: 7, PROMPT: 30_000 };

/// Ledger values (§7). PENDING is the appliedMult of an NPC / Level 20 entry still waiting for a choice: never a real
/// amount, so test it with ledger.isPending and never add it up. RETRIES: attempts when another write got in first.
const LEDGER = { PENDING: -1, RETRIES: 5 };

/// Closing stages (§4.2): key → status text shown while the stage runs
const STAGE = {
	RESOLVE:     'Verifying channels…',
	SOURCES:     'Finding paired channels…',
	LOCK:        'Locking channels…',
	GATHER:      'Gathering roleplay…',
	IDENTIFY:    'Identifying participants…',
	VALIDATE:    'Checking for problems…',
	OUTCOME:     'Working out the outcome…',
	CALCULATE:   'Calculating rewards…',
	PREVIEW:     'Checking daily caps…',
	CONFIRM:     'Waiting for confirmation…',
	POST_DM:     'Sending to the DMs…',
	POST_PLAYER: 'Posting the summary…',
	CLOSE:       'Closing the session…',
};

/// Text skeleton: user-facing error text by AwardError code, and instructions (more added by 1e/1f)
const TEXT = {
	// AwardError code → message shown to the user (see errors.js)
	ERROR: {
		UNKNOWN:           'Something went wrong. The DMs have been notified.',
		CANCELED:          'Canceled.',
		STORE_NO_DATA:     'This message has no award data.',
		STORE_READ:        'Couldn\'t read the award data. Try again in a moment.',
		STORE_BAD_POINTER: 'This button points to an invalid message.',
		STORE_NO_MESSAGE:  'The approval message couldn\'t be found.',
		RECORD_INVALID:    'The award data is invalid.',
		RECORD_VERSION:    'The award data is from a newer version of the bot.',
		LEDGER_BUSY:       'The daily cap record is busy. Try again in a moment.',
		LEDGER_MISMATCH:   'The daily cap record doesn\'t match this award.',
		LEDGER_MISSING:    'This award hasn\'t been added to the daily caps yet.',
		LEDGER_PAID:       'This award\'s RPP must be taken back first.',
		PAYOUT_FAILED:     'The RPP payment didn\'t go through.',
	},
	INSTRUCT: {
		// XP log footer: the commands players use to record their own gold and loot
		LOG_FOOTER: { GP: '!coins <#>', LP: '!loot <#>' },
	},
};

///
/// Issue catalog skeleton (§11.2): code → { severity, audience, types }. Text, render() and help come in 1e.
/// severity: info | warn | block (block disables Approve). audience: dm | all.
///
const SEVERITY = { INFO: 'info', WARN: 'warn', BLOCK: 'block' };
// Shorthands for the catalog below: every type, and the RP-based types
const ALL = Object.values(TYPE), RP_TYPES = [TYPE.SCENE, TYPE.TABLE];
/// One catalog entry: how serious it is, which award types it can appear on, and who sees it (DMs only or all)
const issue = (severity, types = ALL, audience = 'dm') => ({ severity, types, audience });
const { INFO, WARN, BLOCK } = SEVERITY;

/// Every issue code, grouped as ISSUE.<GROUP>.<NAME>; an award stores the code as 'GROUP.NAME'
const ISSUE = {
	// How the session was closed
	CLOSE: {
		AUTO:       issue(WARN),
		UNINVOLVED: issue(WARN),
		FORCED:     issue(INFO),
	},
	// The channels the RP was read from
	SOURCE: {
		PAIR_MISSING: issue(WARN, RP_TYPES),
		SPLIT:        issue(INFO, RP_TYPES),
		TRUNCATED:    issue(WARN),
		LONG_SPAN:    issue(INFO, RP_TYPES),
		ACTIVE_INIT:  issue(WARN, [TYPE.DUEL]),
	},
	// Identifying participants and their characters
	PART: {
		UNKNOWN_USER: issue(WARN, RP_TYPES),
		NO_LEVEL:     issue(WARN),
		LOW_MATCH:    issue(WARN, RP_TYPES),
		SOLO:         issue(INFO, RP_TYPES),
		MULTI_CHAR:   issue(WARN, [TYPE.TABLE]),
		NO_VSHEET:    issue(WARN, [TYPE.TABLE]),
	},
	// Amount of roleplay
	RP: {
		INSUFFICIENT: issue(WARN),
	},
	// Rewards: caps, NPC / Level 20 assignment, missing reward tables
	AWARD: {
		CAPPED:           issue(INFO, ALL, 'all'),
		PENDING_NPC:      issue(INFO, RP_TYPES, 'all'),
		PENDING_L20:      issue(INFO, RP_TYPES, 'all'),
		PLAYER_ASSIGNED:  issue(INFO, RP_TYPES),
		NO_REWARD_TABLE:  issue(WARN, [TYPE.DUEL, TYPE.TABLE]),
	},
	// Duel-only problems
	DUEL: {
		OUTCOME_UNRESOLVED: issue(BLOCK, [TYPE.DUEL]),
		// Ported from the false start in Phase 3: USER_GROUP, MANUAL_GROUP, INVALID_OUTCOME, NO_PLAYER, …
	},
	// Channel notes
	CHAN: {
		OWNED: issue(INFO, [TYPE.SCENE]),
	},
	// Cap ledger: the close day is too old to check
	LEDGER: {
		WINDOW: issue(WARN),
	},
};

/// 'GROUP.NAME' → catalog entry, or undefined
function issueDef(code)
{
	// Exactly two parts: anything with more dots (or none) is not a code
	const [group, name, ...rest] = String(code).split('.');
	return rest.length ? undefined : ISSUE[group]?.[name];
}

/// Reward kinds each type awards (§8.4). The bot pays only rpp; gp and lp are logged for players to record.
const REWARD_KINDS = {
	[TYPE.DUEL]:  [KIND.XP, KIND.GP, KIND.RPP],
	[TYPE.SCENE]: [KIND.XP, KIND.RPP],
	[TYPE.TABLE]: [KIND.XP, KIND.GP, KIND.LP, KIND.RPP],
};

/// Freeze nested objects so a stray assignment can't change a cap for the whole process
function deepFreeze(obj)
{
	// Freeze children first (arrays too), then the object itself
	for (const value of Object.values(obj))
		if (value && typeof value === 'object')
			deepFreeze(value);
	return Object.freeze(obj);
}

/// Everything is exported frozen: reading works as normal, assigning throws in strict mode
module.exports = deepFreeze({
	TYPE, STATUS, KIND, CLOSURE, REWARD_KINDS,
	ASSIGN,
	CAP, MULT, SHARE, RPP, ROUND, LEVEL, RP, LIMIT, TIME, LEDGER, STAGE, TEXT,
	SEVERITY, ISSUE, issueDef,
});
