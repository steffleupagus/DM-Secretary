///
/// Award pipeline constants, grouped by concern (plan §13).
/// The cap tables are copies of the expUtils tables, which the old flows still use. test/awards/constants.test.js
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
		GP:		null,	// TBD §16.11: per-level values not decided yet (blocks T2b)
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

/// Duel gold purse shares (stage D1b) and team exp (stage D4b)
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
	// Discord: characters per embed field, per field name or title, and per message's embeds; then customId and modal text length
	FIELD: 1024, NAME: 256, EMBED: 6000, CUSTOM_ID: 100, MODAL: 4000,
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

/// User-facing text: errors by AwardError code, the award views (render.js), and instructions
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
		LOCKED:            'This is already being processed.',
		DECLINED:          'Canceled: a player said something looks wrong.',
		NO_DM_CHANNEL:     'The DM channel couldn\'t be reached.',
		DEBUG_STOP:        'Stopped by the debug settings.',
		WRONG_STATUS:      'This award has changed since, so that can\'t be done now.',
		BLOCKED:           'Fix the problems marked 🛑 before approving.',
		BAD_AMOUNT:        'That isn\'t an amount I can read. Use a mult like 1.5, or a whole number for a reward.',
		// Closing a session. Some types add details below the text.
		WRONG_CHANNEL:     'This can\'t be used in this channel.',
		RP_INSUFFICIENT:   'There isn\'t enough roleplay yet. Add more, then run the command again.',
		DUEL_RP_CHANNEL:   'Please run this in the mechanics channel.',
		DUEL_ACTIVE:       '**Duel active**\nEnd the duel with `!i end` before running this command.\n*If a message is still pinned after ending, please inform a DM on Duty.*',
		DUEL_NONE:         '**No duel found**\nThe most recent duel may have already been processed.\n*If this is an error, please inform a DM on Duty.*',
		DUEL_NO_RP:        '**No roleplay found**\nThere is no RP for this duel.\n*If you need help, please ask a DM on Duty.*',
		DUEL_PARTICIPANTS: 'Only duels between exactly 2 characters, with a player each, are supported.\n*If this is an error, please contact a DM on Duty.*',
	},
	// Wording of the award embeds
	VIEW: {
		LABEL:  { duel: 'Duel', scene: 'Scene', table: 'Table' },
		// What the Approval field says in each state (applying / reverting only show if an action was cut short)
		STATUS: { pending: '*Pending*', applying: '*Approval interrupted: click Approve again*', approved: '✅ Approved',
				  reverting: '*Undo interrupted: click Undo again*', rejected: '❌ Rejected', void: '*Void*' },
		WAIT:   '***Please wait** for the DM staff to confirm this before you add your rewards.*',
		WRONG:  'If any of this looks incorrect, inform a `@DM On Duty`.',
		AUTO:   'This was closed automatically.',
	},
	INSTRUCT: {
		// Under the summary while players confirm it
		CONFIRM: '👍 if this looks correct, 👎 to cancel.\n__If your level looks wrong__, press 👎.',
		CONFIRM_FOOTER: '👍 confirm (all players) / 👎 cancel (any player).\nWill auto-confirm after 30 seconds.',
		// When the HP doesn't show who won a duel (prompts.js)
		WINNER: 'The remaining HP doesn\'t show who won. Who won this duel?',
		WINNER_PICK: 'Select the winner',
		// After a 👎. xpLog is the id of the channel where !xp refreshes a character's level.
		REFRESH: (xpLog) => `Canceled. If a level was wrong:\n• Go to <#${xpLog}> and run \`!xp\`\n• Come back and run the command again.`,
		// The command's reply once everything is posted
		SENT: 'Sent to the DMs for review.',
		// XP log footer: the commands players use to record their own rewards, one line each under TITLE.
		// RPP isn't here because the bot pays it.
		LOG_FOOTER: { TITLE: 'Record your rewards', XP: 'Exp: !xp <#>', GP: 'Gold: !coins <#>', LP: 'Loot: !loot <#>' },
	},
	// The menu a DM gets after clicking Reject (approval.js)
	REJECT: {
		PROMPT: 'Reason for rejection',
		// Title and label of the pop-up for typing a reason
		TITLE: 'Rejection reason', INPUT: 'Why was this rejected?',
		OPTIONS: [
			{ value: 'explain', label: 'Explain', description: 'Write a reason for the players.' },
			{ value: 'none', label: 'None', description: 'Tell the players it was rejected, without a reason.' },
			{ value: 'silent', label: 'Silent', description: 'Reject it without posting to the XP log.' },
			{ value: 'cancel', label: 'Cancel' },
		],
	},
	// The pop-up for a DM's note. Players see notes in the XP log, so it says so.
	NOTE: { TITLE: 'Add a note', INPUT: 'Note (players see it in the XP log)' },
	// Changing an amount by hand (ask.js). VALUE gets the calculated amount. FIELDS and HELP are per thing to change;
	// HELP.kind is for any single reward. The pop-up's labels can't be longer than 45 characters.
	OVERRIDE: {
		WHO: 'Whose award do you want to change?', WHAT: 'What do you want to change?',
		VALUE: (calculated) => `New amount (empty = calculated, ${calculated})`,
		REASON: 'Reason (only DMs see it)',
		FIELDS: { mult: 'Mult', xp: 'Exp', gp: 'Gold', lp: 'Loot', rpp: 'RPP' },
		HELP: { mult: 'Works out every reward again.', kind: 'Changes only this reward, before the daily cap.',
				rpp: 'On top of the RPP for going past the daily cap.' },
	},
	CALCS: { TITLE: 'How the rewards were worked out', PROJECTED: 'Projected: the daily cap can still change before approval.',
			 CHANGED: 'The rules have changed since this was worked out. The award keeps its saved amounts, so the steps may not match them.' },
	INSPECT: { TITLE: 'Award details', FOOTER: 'The full data is in award.json on the approval message.' },
};

///
/// Issue catalog (§11.2): every warning and note an award can carry, as ISSUE.<GROUP>.<NAME>. An award stores only
/// { code: 'GROUP.NAME', data }; the wording lives here, so fixing a text fixes old awards too.
///   severity  info | warn (turns the embed orange) | block (also disables Approve)
///   audience  dm = only DMs see it; all = players see it too
///   types     award types it can appear on
///   name      heading for the group of issues with this code
///   render    data → one line about one occurrence ('' if the name says it all)
///   help      what to do about it (optional)
///   perChar   true = about one character: data has { user, char }, and it is shown with that character's rewards
///             instead of at the top. Its text leaves the character out, because the heading already says who.
///
const SEVERITY = { INFO: 'info', WARN: 'warn', BLOCK: 'block' };
// Shorthands for the catalog below: every type, and the RP-based types
const ALL = Object.values(TYPE), RP_TYPES = [TYPE.SCENE, TYPE.TABLE];
/// One catalog entry
const issue = (severity, name, render, { types = ALL, audience = 'dm', help = null, perChar = false } = {}) =>
	({ severity, types, audience, name, render, help, perChar });
const { INFO, WARN, BLOCK } = SEVERITY;

/// Every issue code. The order here is the display order within a severity.
const ISSUE = {
	// How the session was closed
	CLOSE: {
		AUTO:       issue(WARN, 'Auto-closed', () => 'The thread was archived. Players did not confirm this.'),
		UNINVOLVED: issue(WARN, 'Closed by an outsider', ({ user }) => `Closed by <@${user}>, who did not take part.`),
		FORCED:     issue(INFO, 'Force close', () => 'Closed from the message menu, so the RP minimums were not enforced.'),
	},
	// The channels the RP was read from
	SOURCE: {
		PAIR_MISSING: issue(WARN, 'Paired channel missing', ({ channel }) => `Couldn't read <#${channel}>.`,
							{ types: RP_TYPES, help: 'RP in that channel was not counted.' }),
		SPLIT:        issue(INFO, 'Paired channels', ({ count }) => `Combined from ${count} channels. Rewards are posted per player.`,
							{ types: RP_TYPES }),
		TRUNCATED:    issue(WARN, 'Too many messages', ({ channel }) => `Hit the message limit in <#${channel}>.`,
							{ help: 'Older RP may be missing.' }),
		LONG_SPAN:    issue(INFO, 'Long session', ({ days }) => `Spans ${days} days.`, { types: RP_TYPES }),
		ACTIVE_INIT:  issue(WARN, 'Initiative still active', () => 'The duel may not be finished.', { types: [TYPE.DUEL] }),
	},
	// Identifying participants and their characters
	PART: {
		UNKNOWN_USER: issue(WARN, 'Unknown player', ({ name }) => `Couldn't tell who played **${name}**. Skipped.`, { types: RP_TYPES }),
		NO_LEVEL:     issue(WARN, 'Character not set up', () => '', { perChar: true, help: 'Treated as an NPC. The player should run `!setup`.' }),
		LOW_MATCH:    issue(WARN, 'Unsure character match', ({ name }) => `matched from \`${name}\`.`,
							{ types: RP_TYPES, perChar: true }),
		SOLO:         issue(INFO, 'Only one player', ({ user }) => `Only <@${user}> took part.`, { types: RP_TYPES }),
		MULTI_CHAR:   issue(WARN, 'More than one character', ({ user, chars }) => `<@${user}> played ${chars.join(', ')}.`,
							{ types: [TYPE.TABLE], help: 'Only one character per player earns.' }),
		NO_VSHEET:    issue(WARN, 'No character sheet', () => 'the player never ran `!vsheet`.',
							{ types: [TYPE.TABLE], perChar: true }),
	},
	// Amount of roleplay
	RP: {
		INSUFFICIENT: issue(WARN, 'Not enough RP', ({ posts, length }) => `${posts} posts, ${length} characters.`, { perChar: true }),
	},
	// Rewards: caps, NPC / Level 20 assignment, missing reward tables
	AWARD: {
		CAPPED:          issue(INFO, 'Daily cap reached', ({ rpp }) => `the excess becomes ${rpp} RPP.`, { audience: 'all', perChar: true }),
		PENDING_NPC:     issue(INFO, 'NPC awaiting a choice', () => '',
							   { types: RP_TYPES, audience: 'all', perChar: true, help: 'Assign it to a character, or take RPP.' }),
		PENDING_L20:     issue(INFO, 'Level 20 awaiting a choice', () => '',
							   { types: RP_TYPES, audience: 'all', perChar: true, help: 'Keep it, assign it to another character, or take RPP.' }),
		AUTO_RPP:        issue(INFO, 'Converted to RPP', () => 'no choice was made in time.', { types: RP_TYPES, perChar: true }),
		PLAYER_ASSIGNED: issue(INFO, 'Reassigned by the player', ({ to }) => `to ${to}.`,
							   { types: RP_TYPES, perChar: true, help: 'Staff can reset this to allow another choice.' }),
		NO_REWARD_TABLE: issue(WARN, 'No gold or loot value', ({ level }) => `nothing is defined for level ${level}.`,
							   { types: [TYPE.DUEL, TYPE.TABLE], perChar: true }),
	},
	// Duel-only problems
	DUEL: {
		OUTCOME_UNRESOLVED: issue(BLOCK, 'No clear winner', () => 'The outcome couldn\'t be worked out.',
								  { types: [TYPE.DUEL], help: 'Set the outcome before approving.' }),
		INVALID_OUTCOME: issue(WARN, 'Winner picked by hand', ({ user }) => `The remaining HP didn't show who won, so <@${user}> chose.`,
							   { types: [TYPE.DUEL] }),
		INVALID_CHARS: issue(INFO, 'Omitted', ({ names }) => `${names.join(', ')}: no level on record.`,
							 { types: [TYPE.DUEL], help: 'Normal for companions, summons and monsters.' }),
		// The false start's USER_GROUP and MANUAL_GROUP come with teams (D4)
	},
	// Channel notes
	CHAN: {
		OWNED: issue(INFO, 'Personal channel', () => 'This is a player\'s own channel.', { types: [TYPE.SCENE] }),
	},
	// Cap ledger: the close day is too old to check
	LEDGER: {
		WINDOW: issue(WARN, 'Closed too long ago', ({ dayKey }) => `The daily caps for ${dayKey} are no longer kept, so they couldn't be checked.`),
	},
};

/// Embed settings. COLOR.WARN (orange) marks an award with warnings, COLOR.ERROR (red) a debug report; MARK is the icon per issue severity.
const EMBED = {
	COLOR: { WARN: 0xE67E22, ERROR: 0xE74C3C },
	MARK: { info: 'ℹ️', warn: '⚠️', block: '🛑' },
	THUMBNAIL: { duel: 'https://i.imgur.com/2U90DwW.png', scene: 'https://i.imgur.com/pz8sI6M.png', table: 'https://i.imgur.com/pz8sI6M.png' },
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
	CAP, MULT, SHARE, RPP, ROUND, LEVEL, RP, LIMIT, TIME, LEDGER, STAGE, TEXT, EMBED,
	SEVERITY, ISSUE, issueDef,
});
