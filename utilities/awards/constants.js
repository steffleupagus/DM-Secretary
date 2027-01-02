///
/// Fixed values: the numbers the duel and scene reward maths is based on, the daily cap record's settings and clock, an award's statuses,
/// how the players in a session's roleplay are recognized, the progress texts, what DMs are asked when deciding or changing an award,
/// the Note, Edit, Calcs and Inspect buttons, the warnings on an approval post, and the picture and spacer on every duel post.
///
const { ButtonStyle, ComponentType } = require('discord.js');

/// What a character can earn, by level (0-20). Levels 0-2 earn nothing.
const CAP =
{
	DUEL:
	{
		/// Exp limit
		//		 0     1     2     3     4     5     6     7     8     9    10    11    12    13    14    15    16    17    18    19    20
		EXP:	[0,    0,    0,  150,  250,  500,  600,  750,  900, 1100, 1200, 1600, 2000, 2200, 2500, 2800, 3200, 3900, 4200, 4900, 5700],
		/// Gold limit. It is worked out and kept in the award file, but no gold is given yet
		GP:		[0,    0,    0,    4,    8,   16,   24,   32,   40,   48,   56,   72,   88,  104,  120,  136,  152,  184,  216,  248,  280],
		/// How much a character can earn from duels in one day, as a part of the limit above: 1 is one full limit
		DAY_MULT: 1,
	},
	SCENE:
	{
		/// Exp for a multiplier of 1. A long scene over several days can earn up to 3 times this
		//		 0     1     2     3     4     5     6     7     8     9    10    11    12    13    14    15    16    17    18    19    20
		EXP:	[0,    0,    0,  150,  250,  500,  600,  750,  900, 1100, 1200, 1600, 2000, 2200, 2500, 2800, 3200, 3900, 4200, 4900, 5700],
		/// Exp is rounded to a multiple of this
		ROUND_TO: 10,
		/// How much a character can earn from scenes in one day, as a part of the exp above
		DAY_MULT: 3,
	},
};

/// How the amount of roleplay becomes a multiplier (rules/mult.js). Amounts are in characters of text
const MULT =
{
	SCENE:
	{
		/// Roleplay over more than one day uses the MULTI_DAY curve from this amount on. Anything else uses SINGLE_DAY
		MULTI_DAY_MIN: 5000,
		/// LENGTH_SCALE, in both curves: how much text the curve is spread over. Doubling it means about twice the text for the same multiplier. It
		/// is not a maximum: one day is full at about 4070 characters, and several days at about 14430
		/// One day: rises quickly, then flattens. MIN_LENGTH or less earns nothing. A and B are the curve's shape and height
		SINGLE_DAY: { A: 1.4, B: 0.8, MIN_LENGTH: 500, LENGTH_SCALE: 10000, ROUND_TO: 0.1 },
		/// Several days: rises slowly, then quickly, then flattens at MAX_MULT. A is how steep it is, and B how late it rises
		MULTI_DAY: { A: 10, B: 3.1, MAX_MULT: 3, LENGTH_SCALE: 20000, ROUND_TO: 0.1 },
	},
};

/// The daily cap record (capTracker.js)
const LEDGER =
{
	/// How many times a save is tried, the first one included, when other approvals change the same record at the same moment
	MAX_SAVE_ATTEMPTS: 5,
	/// How many days of usage a record keeps, counting today. Older days are cleared when the record is saved, and each night.
	/// An award can be approved this late and still be counted against the day it was closed
	DAYS_KEPT: 30,
};

/// Days for the daily cap (time.js)
const TIME =
{
	/// The cap's clock, from UTC (ms): a day ends at midnight on it. 0 is UTC itself, the same for players around the world
	OFFSET: 0,
};

/// What a duel must be to get an award
const DUEL =
{
	/// The most characters it can have, both sides together. A duel with more is refused. It can be lowered freely, but 21 is the most that fits on the
	/// DMs' post: Discord allows 25 fields, and the links, the omitted characters, the note and the decision need one each
	MAX_CHARACTERS: 20,
};

/// Each side's part of what a duel gives, for exp and for gold: the limit for the loser's level is shared out, or with more than two characters, the
/// limits of everyone who lost. PARTIAL takes the place of the other two for a partial victory
const SHARE = { VICTOR: 0.75, PARTIAL: 0.5, DEFEAT: 0.25 };

///
/// Partial victory, for exp and for gold: whether knocking out someone on the winning side changes what people get. Only in duels with more than two
/// characters. A 1v1 is always 75% and 25%, or a draw.
///
///   ENABLED: true    Winners at 0 HP get less, and losers who took enough of them down get more:
///                      - A winner at 0 HP gets their part at 50% instead of 75%. Nobody else gets the difference.
///                      - If the limits of the winners at 0 HP add up to at least the losers' own, every loser shares in 50% of those limits, instead
///                        of 25% of the losers' own.
///   ENABLED: false   HP doesn't matter. Winners always share 75%, and losers 25%.
///
/// What that does to the exp, with everyone at Level 6 (a limit of 600 each):
///                                             true                                           false
///   2 v 1, one winner at 0 HP                 standing winner 225, other 150, loser 300      winners 225 each, loser 150
///   2 v 2, one winner at 0 HP                 standing winner 450, other 300, losers 150     winners 450 each, losers 150
///   2 v 1 or 2 v 2, both winners standing     the same as false                              75% and 25%
///
/// Set it to false if it is abused, for example by letting an ally fall to get a friend more exp. Only duels that are worked out after the change
/// are different: when they are closed, or changed with Edit.
///
const PARTIAL_VICTORY = { ENABLED: true };

/// A duel that is a draw, for exp and for gold. Either both characters of a 1v1 were at 0 HP, or a DM made it one with Edit
const DRAW =
{
	/// What each side gets half of (rules/pool.js). To change the rule, put another of these here. The examples are the exp for Level 5 and Level 20,
	/// whose limits are 500 and 5700. For comparison, Level 5 gets 500 for winning and 125 for losing, and Level 20 375 and 1425:
	///   'opponent'  the limit for the other side's level: 500 and 250. A draw never gives more than a win. But a side whose opponent has at least
	///               twice its limit gets its full limit, as for a win
	///   'average'   the average of the limits for both levels: 500 and 1550. The higher level can then get more from a draw than from a win
	///   'lower'     the limit for the lower level, for both: 250 and 250. The safest: a draw never gives more than a win, and the lower level gets less than
	///               with 'opponent'
	///   'higher'    the limit for the higher level, for both: 500 and 2850. This can also be more than for a win
	///   'loser'     the limit for the level of whoever was marked as the loser before it became a draw
	/// With more than two characters, it goes by each side's limits added up, instead of by one level's
	/// A draw that was made before a change keeps its amounts
	POOL: 'opponent',
	/// What each side gets of it
	SHARE: 0.5,
};

/// Where an award is between being posted and being decided by a DM. An award being decided stays PENDING in its file, with a
/// rewardStatus record (statusRecordDB.js) until it is decided. An undone award is PENDING again
const STATUS = { PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected' };

/// A character's level when it isn't a real one: an NPC, or someone who is left out of the award. MAX is the highest real one, at which players
/// choose what happens to their exp from scenes (needsChoice in types/scene/choices.js)
const LEVEL = { NPC: 0, SKIP: -1, MAX: 20 };

/// Who can get the exp of an NPC or a Level 20 (types/scene/assignExp.js)
const ASSIGN =
{
	/// What the award file says instead of a character's name when the player took RPP, and when a Level 20 keeps their own exp
	RPP: 'rpp',
	KEEP: 'keep',
	/// The levels a character must have to get it. The server starts at level 3
	MIN_LEVEL: 3,
	MAX_LEVEL: LEVEL.MAX,
};

/// Recognizing who took part in a session's roleplay (participants/)
const ROLEPLAY =
{
	/// How alike a name and a character's name must be. 1 is exactly the same. SURE: it is that character, and nobody is asked. LIKELY: it is that
	/// character if nobody answers, and the default. Names with the same words, such as "Corin" and "Corin Vale", don't need either,
	/// and neither does part of a name, such as "Des" for "Desdemona" (participants/nameMatch.js)
	NAME_MATCH: { SURE: 0.9, LIKELY: 0.75 },
	/// The most characters to choose from in the question who a name is
	MAX_CHOICES: 10,
	/// The fewest characters of text a name must have written, in all its posts together, to be listed at all
	MIN_TOTAL_LENGTH: 100,
	/// The RPP an NPC earns for a multiplier of 1
	RPP_MULT: 1000,
	/// The invisible character between the names of someone who posted under several (consolidateData in participants/roleplay.js)
	NAME_SEPARATOR: '\u200B',
	/// What stands instead of a player's id, if nobody knows who played someone
	UNKNOWN_PLAYER: 'Unknown',
};

/// The error when someone cancels a question while a scene is being closed
const COMMAND_CANCELED = 'Command cancelled.';

/// What the command's reply says while the bot is busy
const STAGE =
{
	GATHER: 'Gathering the duel and the roleplay…',
	ANSWER: 'Waiting for an answer…',
	CLOSE: 'Closing the duel…',
};

/// The longest text a DM can type in a pop-up (approvalPrompts.js): the note, which is also a rejection's reason. An embed field holds 1024
/// characters, and the writer and the date go in front of the note
const TEXT_LIMIT = { NOTE: 850 };

/// How long a DM has to answer a question about an award (ms, approvalPrompts.js). A click can be answered for 15 minutes, so two menus
/// (Edit's) and then a pop-up must take less than that together. The pop-up gets longer, for typing
const ANSWER_TIME = { MENU: 2 * 60 * 1000, POPUP: 10 * 60 * 1000 };

/// What a DM is asked when rejecting an award (askRejectionReason in approvalPrompts.js). `type` is the award's kind, such as 'duel', so the same
/// words work for scenes and tables. Each option's value is what the menu answers. Explain's reason becomes the award's note; the
/// other choices leave the note as it is
const REJECT_PROMPT =
{
	QUESTION: (type) => `How should this ${type}'s rejection be explained?`,
	PLACEHOLDER: 'Reason for rejection',
	/// The pop-up for typing the reason: its title and the label above the box
	POPUP_TITLE: 'Rejection reason',
	POPUP_LABEL: (type) => `Why was this ${type} rejected?`,
	OPTIONS:
	[
		{ value: 'explain', label: 'Explain', description: () => 'Write a reason for the players, as the note (opens a pop-up)' },
		{ value: 'none', label: 'None', description: (type) => `Reject the ${type} without adding a reason` },
		{ value: 'silent', label: 'Silent', description: (type) => `Reject the ${type} without posting to the exp log` },
		{ value: 'cancel', label: '❌ Cancel', description: (type) => `Leave the ${type} waiting` },
	],
};

/// The Note button, its pop-up, and the field that shows the note (notes.js)
const NOTE =
{
	/// On every approval post, whatever its status. In Discord's own shape, so any code can add it to a row. A scene's is the same but
	/// for its id (types/scene/award.js)
	BUTTON: { type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '📝' }, label: 'Note', custom_id: 'duel.note' },
	/// The pop-up: its title, and the label above the box (45 characters at most each)
	POPUP_TITLE: 'Note',
	POPUP_LABEL: 'For DMs and players. Empty removes it',
	/// The name of the field that shows the note, on the approval post and in the exp log post
	FIELD: '📝 Note',
	/// The fields of a duel's approval post that the note goes after. Posts from before Duel 14 part 4 have the transcript in a field of its own, and
	/// those from before Duel 13 also a Data link after it
	FIELDS_ABOVE: ['Links', 'Transcript', 'Data'],
};

/// The Calcs and Inspect buttons (types/duel/details.js), in a row of their own on every approval post of a duel, whatever its status. In Discord's own
/// shape, as NOTE.BUTTON
const DUEL_DETAILS_ROW = { type: ComponentType.ActionRow, components:
[
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '🧮' }, label: 'Calcs', custom_id: 'duel.calcs' },
	{ type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '🔍' }, label: 'Inspect', custom_id: 'duel.inspect' },
] };

/// The Edit button, what it asks, and the line that shows a duel was changed by hand (edit.js, reverse.js, askDuelEditDetails in approvalPrompts.js)
const EDIT =
{
	/// On every waiting approval post. In Discord's own shape, as NOTE.BUTTON
	BUTTON: { type: ComponentType.Button, style: ButtonStyle.Secondary, emoji: { name: '✏️' }, label: 'Edit', custom_id: 'duel.edit' },
	/// The first menu: what kind of change. The first three kinds have the words above the second menu, which asks for the character.
	/// PLACEHOLDER is what a menu says before anything is picked, unless its kind has its own
	QUESTION: 'What should change?',
	PLACEHOLDER: 'Pick one',
	OUTCOME: { value: 'outcome', label: 'Change Outcome', description: 'Pick who won, or a draw', emoji: '👑',
			   question: 'Who won? Both sides\' exp is worked out again, and any exp set by hand is cleared.', placeholder: 'Select the Winner' },
	/// The same menu with more than two characters, where several can be picked
	OUTCOME_TEAMS: { question: 'Who won? Pick everyone on the winning side. All others lost. Everyone\'s exp is worked out again, and any exp set by hand is cleared.',
					 placeholder: 'Select the Winner(s)' },
	EXP: { value: 'xp', label: 'Set Exp', description: 'Set one character\'s exp by hand', emoji: '🔢',
		   question: 'Whose exp should change?' },
	LEVEL: { value: 'level', label: 'Level Correction', description: 'Fix a character\'s level, for this duel only', emoji: '🎚️',
			 question: 'Whose level was wrong? Both sides\' exp is worked out again, and any exp set by hand is cleared.\n'
				+ '*This only corrects this duel. The player still has to run `!xp` before their next one.*' },
	/// The first menu also has these two once a duel was changed. Their descriptions say what the duel would go back to
	REVERSE: { value: 'reverse', label: 'Reverse Last Change', emoji: '↩️' },
	/// Reverse's description (reverse.js): what taking back the latest change does. A name is cut, so that it fits in the 100
	/// characters Discord allows
	REVERSE_TEXT:
	{
		/// A change of winner, a draw or Recalculate. It doesn't name anyone
		OUTCOME: 'Undo winner override',
		/// Set Exp. @from, @to: the exp, or null for the calculated one, which is @calc
		EXP: (char, from, to, calc) =>
		{
			const amount = (exp) => (exp === null ? `${calc} (calculated)` : exp);
			return `${char.slice(0, 25)}'s exp back to ${amount(from)}, not ${amount(to)}.`;
		},
		/// Level Correction. @from, @to: the levels
		LEVEL: (char, from, to) => `${char.slice(0, 25)}'s level back to ${from}, not ${to}.`,
	},
	CLEAR: { value: 'clear', label: 'Clear All Changes', emoji: '🧹' },
	/// Clear All's description. "change" for one, "changes" for more
	CLEAR_TEXT: (count) => `Back to how the duel was closed. Reverses ${count} change${count === 1 ? '' : 's'}`,
	/// The second menu's options: one for each character. Discord allows 100 characters in a label, so a long name is cut
	/// @won: true, false, or null while nobody knows who won
	/// @draw: Whether the duel is a draw now
	WINNER_OPTION: (char, won, draw) => ({ label: char.slice(0, 100), description: `Currently: ${draw ? 'draw' : won === null ? 'undecided' : won ? 'winner' : 'loser'}` }),
	/// Change Outcome also has a draw, below the characters
	DRAW_OPTION: { value: 'draw', label: 'Draw', description: 'Nobody won', emoji: '⚖️' },
	/// Draw's descriptions with more than two characters. Who is on which side decides the exp, also in a draw, so that has to be known first
	DRAW_TEAMS: 'Nobody won. The two sides stay as they are',
	DRAW_UNAVAILABLE: 'Not possible yet: pick one side as the winners first',
	/// @calc, @override: The calculated exp, and the one set by hand, or undefined
	EXP_OPTION: (char, calc, override) => ({ label: char.slice(0, 100),
		description: override === undefined ? `Currently: ${calc} (calculated)` : `Currently: ${override} (set by hand, calculated: ${calc})` }),
	/// Set Exp's option for a character whose level can't earn exp from duels
	EXP_UNAVAILABLE: (level) => `Not possible: level ${level} can't earn exp from duels`,
	/// Level Correction's options, one for each character
	LEVEL_OPTION: (char, level) => ({ label: char.slice(0, 100), description: `Currently: level ${level}` }),
	/// Change Outcome's and Set Exp's menus can also start the duel over, below the characters
	/// @winners: The names of who won by the HP, or undefined if it doesn't show that
	RECALCULATE: (winners) => ({ value: 'recalculate', label: 'Recalculate', emoji: '🔄',
		description: winners ? `${winners.join(', ').slice(0, 40)} won by HP. Clears exp set by hand` : 'Not possible: the HP doesn\'t show who won' }),
	/// The last option of every menu
	CANCEL: { value: 'cancel', label: 'Cancel', description: 'Change nothing', emoji: '❌' },
	/// The pop-up: its title, and the labels above its boxes (45 characters at most each). Only an exp or a level change
	/// has the box for a number
	POPUP_TITLE: 'Edit the duel',
	EXP_LABEL: (calc) => `New exp (empty: as calculated, ${calc})`,
	LEVEL_LABEL: (max) => `Correct level (1 to ${max})`,
	REASON_LABEL: 'Why? Only DMs see it, with Inspect',
	/// Above the spacer on the approval post and in the exp log post. It never says why, so that the posts stay short
	EDITED_MARK: '✏️ *Manually updated by a DM*',
	/// In the exp log post, under the exp of a character whose level was corrected.
	/// @channel: The id of the channel where Avrae's level posts update the bot's own record
	LEVEL_REMINDER: (channel) => `- Level overridden. Run \`!xp\` in <#${channel}>`,
};

/// What Edit asks on a scene (types/scene/edit.js, askSceneEditDetails in approvalPrompts.js). Its Cancel is EDIT.CANCEL
const SCENE_EDIT =
{
	/// Above the first menu: everyone in it, in the same order, with their player. @entries: [{ name, user }]. user is null if nobody
	/// knows who played them
	WHICH_ENTRY: (entries) => `Who should change?\n${entries.map(({ name, user }) => ` • \`${name}\` ${user ? `<@${user}>` : '*unknown player*'}`).join('\n')}`,
	/// Above the menu with the player's characters: the second one, and the last one of Split Merged and Change Player
	/// @names: The names they were played as, or undefined if it was only their own
	/// @buttons: The buttons below the menu. Those with a description are explained here, because Discord shows none on a button
	WHAT_BECOMES: (name, names, buttons) => `Who should \`${name}\` be?${names ? `\n*${names}*` : ''}\n\n`
		+ buttons.filter(({ description }) => description).map(({ label, description }) => ` • \`${label}\` ${description}\n`).join('')
		+ '\n*If a character is missing, they may not have been `!setup`.*',
	/// The buttons below that menu. row is the row they are in: first what the entry can become, with Cancel behind it, then what else can be done.
	/// Split Merged and Change Player have no description, because each asks something next, which says what it is for
	/// @character: The closest one, as in the menu
	DEFAULT: (character) => ({ label: 'Default', description: `\`${character}\`, the closest match`, emoji: '☑️', row: 1 }),
	/// @hasCharacters: Whether the player has a character who could get the exp
	NPC: (hasCharacters) => ({ label: 'NPC', description: hasCharacters ? 'No level. The player chooses who gets the exp' : 'No level. The player gets RPP', emoji: '👥', row: 1 }),
	SKIP: { label: 'Skip', description: 'Leave them out of the scene\'s awards', emoji: '⏭️', row: 1 },
	SPLIT: { label: 'Split Merged', emoji: '✂️', row: 2 },
	PLAYER: { label: 'Change Player', emoji: '👤', row: 2 },
	RESET: { label: 'Reset', description: 'Undo all edits, and forget who the exp was assigned to', emoji: '🔄', row: 2 },
	/// Under a character. @rating: How close the name is to the one that was played, from 0 to 1
	MATCH: (rating) => `${Math.round(rating * 100)}% match`,
	MERGES: 'Already in this scene, so both are merged',
	/// Split Merged: above the menu with the names, and under each name in it
	WHICH_NAME: (name) => `Which name should be taken out of \`${name}\`? The rest stays as it is.\n\n`,
	WROTE: (posts, length) => `${posts} ${posts === 1 ? 'post' : 'posts'}, ${length} letters`,
	/// Discord allows 25 options in a menu. The one with the names also has Cancel in it
	MAX_CHARACTERS: 25,
	MAX_NAMES: 24,
};

/// The question who played someone, with Discord's own menu of the server's members (askPlayer in participants/prompts.js)
const PLAYER_PROMPT =
{
	QUESTION: (name) => `Who played \`${name}\`?\n*Type a name in the menu to search for it.*`,
	PLACEHOLDER: 'Select Player...',
	NO_BOTS: '**A bot can\'t be a player. Pick someone else.**',
	/// Below the menu while a scene is being closed. Edit only has Cancel
	CLOSING_BUTTONS: [{ value: 'skip', label: 'Skip', emoji: '⏭️' }, { value: 'cancel', label: 'Cancel', emoji: '❌' }],
	/// What the channel is shown after that, and for how long (ms). @answer: From askPlayer: { user, by }, { button, by } for Skip, or null for no answer
	ANSWERED: (name, answer) => (answer?.user ? `${name}: <@${answer.user}>\n-# - Selected by <@${answer.by}>`
		: `${answer ? `<@${answer.by}> skipped \`${name}\`` : `Nobody said who played \`${name}\``}, so they get nothing for now. A DM can still change that.`),
	ANSWER_SHOWN: 60 * 1000,
};

///
/// The warnings and notes that DMs can see on an approval post (issues.js). The award file only has a code, such as 'CLOSE.UNINVOLVED', and data.
///   isWarning    true for a warning, which turns the post orange. false for a note, which is only worth knowing
///   isPersonal   true if it is about one character: data then has their user and char, and it is shown in their field
///   lines        only if it is about one character: what the line in their field can start with that it goes behind. Without that line, it gets its own
///   text         what it says, from the data. As short as possible, because an embed has limited room. It goes in one of the
///                two lists in the description, or in the field
///   field        only if it has a field of its own, below the characters: the field's name
/// Don't rename a code, because files that were saved before have the old one
///
const ISSUE =
{
	/// How the session was closed. @user: Whoever closed it
	CLOSE:
	{
		/// It closed by itself, when its thread was archived. Nobody was asked, neither who someone is nor whether it is right
		AUTO: { isWarning: true, isPersonal: false, text: () => 'Auto-closed (unconfirmed)' },
		/// Only for the commands: from the message menu it is staff, who usually weren't in it
		UNINVOLVED: { isWarning: true, isPersonal: false, text: ({ user }) => `Closed by non-participant <@${user}>` },
		FORCED: { isWarning: false, isPersonal: false, text: ({ user }) => `Force close by <@${user}>` },
	},
	/// What was read
	SOURCE:
	{
		/// From the message menu, or if the duel closed by itself: /duel refuses it
		ACTIVE_INIT: { isWarning: true, isPersonal: false, text: () => 'Initiative still pinned' },
		/// The combat ended, but Avrae never marked its post, as when the player who ended it has their DMs closed. Only from the message menu
		UNMARKED_END: { isWarning: true, isPersonal: false, text: () => 'Initiative not marked as ended' },
		/// Too many messages to read them all. @parts: What wasn't read to the end: 'RP', 'duel' or both
		TRUNCATED: { isWarning: true, isPersonal: false, text: ({ parts }) => `Only partly read: ${parts.join(', ')}` },
		/// Only for scenes. @count: How many channels the roleplay is from
		SPLIT: { isWarning: false, isPersonal: false, text: ({ count }) => `From ${count} paired channels` },
		/// Only for scenes. The paired channel couldn't be read, so its roleplay isn't in the award
		PAIR_MISSING: { isWarning: true, isPersonal: false, text: () => 'Paired channel not read' },
	},
	/// How much was written
	RP:
	{
		/// The line with the posts and characters starts with the first on a duel's post, and with the second on a scene's
		INSUFFICIENT: { isWarning: true, isPersonal: true, lines: ['RP: ', '**Days:** '], text: () => 'Low RP' },
	},
	/// Who took part
	PART:
	{
		/// Only for scenes, which can't be approved then (isSoloScene in types/scene/award.js)
		SOLO: { isWarning: true, isPersonal: false, text: () => 'Only one participant' },
		/// Nobody knows who played them, so they get nothing. Edit can set the player
		UNKNOWN_USER: { isWarning: true, isPersonal: true, text: () => 'Unknown player' },
		/// The player left the server, or their account was deleted
		NOT_IN_SERVER: { isWarning: false, isPersonal: true, text: () => 'Not in server' },
		/// The bot chose who someone is, because the name wasn't clear and nobody picked. @names: What a character was posted as. Without it, it became
		/// an NPC, because no character's name is close. @isOnly: true if the player has only one character.
		/// @others: For each of names, another character it could be, or null. Left out if there is none for any
		LOW_MATCH: { isWarning: false, isPersonal: true, text: ({ names, isOnly, others }) => isOnly ? 'Matched user\'s only character' :
			(names ? `Unsure match: ${names.slice(0, 3).map((name, i) =>
				`\`${name.slice(0, 50)}\`${others?.[i] ? ` (or \`${others[i].slice(0, 50)}\`)` : ''}`).join(', ')}` : 'No close match') },
		/// Nobody was asked who someone is, because the name has the same words as the character's, such as "Corin" and "Corin Vale".
		/// @names: What they were posted as
		PARTIAL_MATCH: { isWarning: false, isPersonal: true, text: ({ names }) =>
			`Partial Match: ${names.slice(0, 3).map(name => `\`${name.slice(0, 50)}\``).join(', ')}` },
		/// An NPC whose player has none of the roles for playing one (npcRoles and legacyRoles in the config)
		NO_NPC_ROLE: { isWarning: true, isPersonal: true, text: () => 'No NPC role' },
	},
	DUEL:
	{
		/// Only if it closed by itself: both were still standing, and nobody could be asked. Approve is greyed out until Edit sets the outcome.
		/// It stays on the post after that
		OUTCOME_UNRESOLVED: { isWarning: true, isPersonal: false, text: () => 'No clear winner by HP' },
		/// @user: Whoever picked the winner, or that it was a draw
		/// @draw: true if it was a draw
		PICKED_WINNER: { isWarning: true, isPersonal: false, text: ({ user, draw }) => `${draw ? 'Draw' : 'Winner'} manually selected by <@${user}>` },
		/// @names: Everyone in the initiative without a level, each on a line of their own. Only the first 5 are listed
		LEFT_OUT: { isWarning: false, isPersonal: false, field: '🚫 Omitted (No Level)', text: ({ names }) =>
			[...names.slice(0, 5).map(name => `\`${name.slice(0, 50)}\``), ...(names.length > 5 ? [`+${names.length - 5}`] : [])].map(line => `${ISSUE_STYLE.ITEM}${line}`).join('\n') },
	},
};

/// How issues look on a post
const ISSUE_STYLE =
{
	/// What is above the warnings and above the notes, in the description. Edit goes by them to see that the lists are there. The notes matter less, so
	/// theirs is only bold. "Info", because "Note" is the DMs' own (NOTE.FIELD)
	WARNING_TITLE: '### ⚠️ Warnings', NOTE_TITLE: '**ℹ️ Info**',
	/// What a line starts with: in a list, and in a character's field, where nothing else says it is a warning
	ITEM: '- ', PERSONAL: { WARNING: '⚠️ ', NOTE: 'ℹ️ ' },
	/// The orange of a post with a warning
	WARNING_COLOR: 0xE67E22,
};

/// What the id of every button on an approval post starts with. The part before the dot is the command that gets the click
const PREFIX = { DUEL: 'duel.', SCENE: 'scene.' };

/// The small picture in the corner of an embed
const THUMB = { DUEL: 'https://i.imgur.com/2U90DwW.png', SCENE: 'https://i.imgur.com/pz8sI6M.png' };

/// How embeds are laid out
const LAYOUT =
{
	/// A blank line of inline code, put last in an embed's description so that every duel embed is as wide as the widest.
	/// Discord drops runs of plain spaces in embed text, but keeps them inside inline code. 69 fills a desktop embed
	SPACER: `\`${' '.repeat(69)}\``,
};

module.exports = { ANSWER_TIME, ASSIGN, CAP, COMMAND_CANCELED, DRAW, DUEL, DUEL_DETAILS_ROW, EDIT, ISSUE, ISSUE_STYLE, LAYOUT, LEDGER, LEVEL, MULT, NOTE, PARTIAL_VICTORY, PLAYER_PROMPT, PREFIX, REJECT_PROMPT, ROLEPLAY, SCENE_EDIT, SHARE, STAGE, STATUS, TEXT_LIMIT, THUMB,
	TIME };
