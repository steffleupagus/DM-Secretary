/// Tests for /testnames, which shows what the name matching makes of the names that players posted as through Tupperbox. All names are made up.
const test = require('node:test');
const assert = require('node:assert/strict');

// charUtils.js reads every character from the database as soon as it is loaded. The tests have none, and set the characters themselves
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => [];

const { role } = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/testcmd_TestNames.js');
const CharUtils = require('../../utilities/charUtils.js');
const { ISSUE } = require('../../utilities/awards/constants.js');
const { processCharData } = require('../../utilities/awards/participants/roleplay.js');
const { findCharacterIssues } = require('../../utilities/awards/types/scene/award.js');
const tupperSchema = require('../../database/tupperSchema.js');

/// A player with two characters, one with a single character, and one without any
const CORIN = '100000000000000002', ALDER = '100000000000000001', DORAN = '100000000000000004';
/// Who runs the command. They have no names on record
const RUNNER = '100000000000000009';

const CHARACTERS = [{ name: 'Corin Vale', user: CORIN, level: 6 }, { name: 'Brann', user: CORIN, level: 3 }, { name: 'Alder', user: ALDER, level: 5 }];
/// The names posted, one of them twice
const POSTED = [['Corin Vale', CORIN], ['Corin', CORIN], ['Corin', CORIN], ['Zyx', CORIN], ['Innkeeper', ALDER], ['Stranger', DORAN]];

/// The top of the reply: how many names there are of each result
const countText = (unsure, only, npc, sure) => ['When a scene is closed and nobody answers:', `- Unsure match: ${unsure}`,
	`- Matched user's only character: ${only}`, `- No close match: ${npc}`, `- Without a note: ${sure}`].join('\n');

/// Run the command. @user: The player picked, or null. @isRunBy: Who runs it. @file: The file option. @roles: The roles of who runs it. @posted: [name, player] of each post
/// → { embed, reply }: the embed, or the message with the file
async function runCommand(t, { user = null, isRunBy = RUNNER, file = null, roles = [], posted = POSTED, characters = CHARACTERS })
{
	t.mock.method(console, 'log', () => {});
	t.mock.method(tupperSchema, 'find', async () => posted.map(([name, player]) => ({ t: name, aId: player })));
	const before = CharUtils.charCache;
	CharUtils.charCache = characters;
	t.after(() => CharUtils.charCache = before);

	const sent = {};
	await command.execute({
		member: { roles: { cache: new Map(roles.map(id => [id, {}])) } }, user: { id: isRunBy },
		options: { getUser: () => user && { id: user }, getBoolean: () => file },
		deferReply: async () => {}, editReply: async (reply) => sent.reply = reply, followUp: async ({ embeds }) => sent.embed = embeds[0].data,
	});
	return sent;
}

// What has to be looked at comes first: the unsure ones, then the NPCs, and last who is clear and has no note
test('a player sees who each name becomes when a scene is closed, and with which note', async (t) =>
{
	const { embed } = await runCommand(t, { isRunBy: CORIN });
	assert.equal(embed.description, countText(1, 0, 1, 1));
	const starts = [
		['Corin', '**Closing a scene**: `Corin Vale` (67%)\nℹ️ Unsure match: `Corin`\n'],
		['Zyx', '**Closing a scene**: NPC (closest: `Corin Vale`, 0%)\nℹ️ No close match\n'],
		['Corin Vale', '**Closing a scene**: `Corin Vale` (100%)\n- Corin Vale (Match'],
	];
	assert.deepEqual(embed.fields.map(({ name, value }, i) => [name, value.slice(0, starts[i][1].length)]), starts);
	// The two methods it already compared are still there
	assert.match(embed.fields[2].value, /- Corin Vale \(Match: 100\.00%\)\n-# \*\*Closest match\*\*: Corin Vale \(100\.00%\)/);
});

test('a player\'s only character has a note of its own, because any name becomes them', async (t) =>
{
	const { embed } = await runCommand(t, { user: ALDER });
	assert.match(embed.fields[0].value, /^\*\*Closing a scene\*\*: `Alder` \(\d+%\)\nℹ️ Matched user's only character\n/);
});

// The command works the note out by itself, so this closes each name for real, without anyone to ask, and compares the two
test('each note is the one that closing a scene gives', async (t) =>
{
	const { reply } = await runCommand(t, { file: true, roles: [role.Builder] });
	for (const { tupper, userId, note } of JSON.parse(reply.files[0].attachment))
	{
		const { isGuess, isOnly, char, level } = await processCharData(null, { name: tupper, user: userId, rp: {} });
		const [issue] = findCharacterIssues({ participants: [{ user: userId, char, level, names: [tupper], mult: 1 }],
			closure: { guesses: isGuess ? [{ user: userId, name: tupper, char, isOnly }] : [] } });
		assert.equal(note, issue ? ISSUE.PART.LOW_MATCH.text(issue.data) : null, tupper);
	}
});

// Discord refuses an embed of more than 6000 characters, or with more than 25 fields
test('many long names still fit in the embed', async (t) =>
{
	const long = (text, i) => `${text} ${i} `.padEnd(80, 'x');
	const posted = Array.from({ length: 40 }, (_, i) => [long('Corin', i), CORIN]);
	const characters = Array.from({ length: 30 }, (_, i) => ({ name: long('Vale', i), user: CORIN, level: 1 }));
	const { embed } = await runCommand(t, { user: CORIN, posted, characters });
	const length = [embed.title, embed.description, ...embed.fields.flatMap(({ name, value }) => [name, value])].join('').length;
	assert.ok(embed.fields.length > 0 && embed.fields.length <= 25 && length <= 6000, `${embed.fields.length} fields, ${length} characters`);
});

test('a player without names on record gets an empty list', async (t) =>
{
	const { embed } = await runCommand(t, { user: DORAN });
	assert.deepEqual([embed.description, embed.fields ?? []], [countText(0, 0, 0, 0), []]);
});

// Real names must not end up in the project's folder, so the list is only attached to the reply
test('the file has the names of every player', async (t) =>
{
	const { reply, embed } = await runCommand(t, { file: true, roles: [role.Builder] });
	assert.equal(embed, undefined);
	assert.equal(reply.content, countText(1, 1, 1, 1));
	const [file] = reply.files;
	assert.equal(file.name, 'names.json');
	const names = JSON.parse(file.attachment);
	assert.deepEqual(names.map(({ tupper }) => tupper), ['Corin', 'Innkeeper', 'Zyx', 'Corin Vale']);
	assert.deepEqual(names[0], { tupper: 'Corin', userId: CORIN, closing: '`Corin Vale` (67%)', note: 'Unsure match: `Corin`', closestMatch: '`Corin Vale` (67%)' });
	assert.equal(names[3].note, null);
	// Too different for findClosestMatch, which goes by 15%
	assert.equal(names[2].closestMatch, 'No match (closest: `Corin Vale`, 0%)');
});

test('the file has one player if a user is picked', async (t) =>
{
	const { reply } = await runCommand(t, { user: ALDER, file: true, roles: [role.Staff] });
	assert.deepEqual(JSON.parse(reply.files[0].attachment).map(({ tupper }) => tupper), ['Innkeeper']);
});

// It has names and ids of other players
test('only Staff, Moderators and Builders get the file', async (t) =>
{
	assert.deepEqual(await runCommand(t, { file: true, roles: [role.Helper] }), { reply: 'Only Staff, Moderators and Builders can make the file.' });
});

test('without the file option, Staff get an embed too', async (t) =>
{
	const { reply, embed } = await runCommand(t, { user: CORIN, file: false, roles: [role.Staff] });
	assert.equal(reply, undefined);
	assert.equal(embed.fields.length, 3);
});
