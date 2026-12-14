/// render.js tests (stage 1e): the exact embeds for small awards, and the rules for large, split and rejected ones.
// Pin the time zone before anything uses Date, so the cap day is the same on every machine
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');

// The same config render.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { link } = require('../../utilities/awards/format.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const issues = require('../../utilities/awards/issues.js');
const record = require('../../utilities/awards/record.js');
const render = require('../../utilities/awards/render.js');
const { memoryStore, makeAward, assign } = require('./helpers/ledgerHelpers.js');
const pcData = require('../../data/tests/scene_pc_Data.json');

// Noon on 11 December
const NOW = Date.parse('2026-12-11T18:00:00Z');
const { xp: XP, gp: GP, rpp: RPP, edit: EDIT, group: GROUP } = config.emoji;

const ARIA = { user: 'u1', char: 'Aria', level: 10, mult: 1, rp: { posts: 4, length: 5000, days: 1 } };
const NPC  = { user: 'u2', char: 'Innkeeper', level: 0, npc: true, mult: 0.8, rp: { posts: 3, length: 4000, days: 1 } };

/// A scene award from one channel (id 111, starting at message 222)
function scene(...entries)
{
	const award = makeAward('scene', 'a1', NOW, entries);
	award.sources = [{ channel: '111', start: '222' }];
	return award;
}

/// A ledger where Aria has already used 2.5 of today's 3 scene mult
async function busyLedger()
{
	const ledger = createLedger({ store: memoryStore(), clock: () => NOW });
	await ledger.apply(makeAward('scene', 'earlier', NOW, [{ ...ARIA, mult: 2.5 }]));
	return ledger;
}

// ── DM embed ────────────────────────────────────────────────────────────

test('DM embed: projected cap, NPC waiting, warning colour and tail', async () => {
	const award = scene({ ...ARIA, aliases: ['Aria', 'Ari`s'] }, NPC);
	award.comments.push({ user: 'dm1', text: 'Nice scene', at: NOW });
	issues.add(award, 'CLOSE.AUTO');
	award.closure = { mode: 'archive', by: null, at: NOW, involved: false };
	// The projected split comes from a preview; the award itself isn't applied
	const { award: preview } = await (await busyLedger()).preview(award);
	assert.deepEqual(render.dmPages(preview), [{
		title: `${XP} Scene Auto-Closed`,
		thumbnail: { url: 'https://i.imgur.com/pz8sI6M.png' },
		footer: { text: 'This was closed automatically.\nCap day: 2026-12-11' },
		timestamp: '2026-12-11T18:00:00.000Z',
		color: 0xE67E22,
		fields: [
			{ name: '⚠️ Auto-closed', value: 'The thread was archived. Players did not confirm this.' },
			// Half of her 1 mult fits the cap. The alias equal to her name is dropped; the ` in the other is made safe.
			{ name: 'Aria (10)', value: [
				'*RP as `Ari\'s`*',
				'<@u1> · `1x` cap',
				'**Days:** `1` | **Posts:** `4` | **Length:** `5000`',
				`Projected: ${XP} \`600\` xp · ${RPP} \`500\` RPP`,
				'Daily cap: ||`3600` / `3600`||',
			].join('\n') },
			// The NPC shows no reward yet
			{ name: 'Innkeeper (NPC)', value: [
				'<@u2> · `0.8x` cap',
				'**Days:** `1` | **Posts:** `3` | **Length:** `4000`',
				'⏳ Waiting for a choice: assign it or take RPP',
			].join('\n') },
			// Only how many notes there are; the text is in the notes post
			{ name: 'Notes and changes', value: '`1`' },
			{ name: 'Channel', value: `<#111> · [Start](https://discord.com/channels/${config.GUILDID}/111/222)` },
			{ name: 'Approval', value: '*Pending*' },
		],
	}]);
});

test('notes: the DM message stays the same size however many there are', () => {
	const award = scene(ARIA);
	award.messages.notes = [{ channel: '333', id: '444' }, { channel: '333', id: '555' }];
	// 50 notes of the longest length a pop-up accepts
	award.comments = Array.from({ length: 50 }, (_, i) => ({ user: '1'.repeat(19), text: `${i} `.padEnd(850, 'x'), at: NOW }));
	const pages = render.dmPages(award);
	assert.equal(pages.length, 1);
	// A count, and a link to the newest page
	assert.deepEqual(pages[0].fields.find(f => f.name === 'Notes and changes').value, `\`50\` - [Link](${link('333', '555')})`);

	// The notes post has all of them in full, spread over pages that fit Discord's limits and all link back
	const notes = render.notePages(award, 'https://approval');
	assert.ok(notes.length > 1);
	for (const page of notes)
	{
		const size = page.title.length + (page.description?.length ?? 0) + page.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
		assert.ok(page.url === 'https://approval' && page.fields.length <= 25 && size <= 6000);
	}
	const text = notes.flatMap(page => page.fields).map(f => f.value).join('\n');
	for (const { text: note } of award.comments)
		assert.ok(text.includes(note));
	// No notes, no post
	assert.deepEqual(render.notePages(scene(ARIA), 'https://approval'), []);
});

test('DM embed: no colour without warnings, and it names who approved', () => {
	const award = scene(ARIA);
	// An info note isn't a reason to turn orange
	issues.add(award, 'PART.SOLO', { user: 'u1' });
	assert.equal(render.dmPages(award)[0].color, undefined);
	// Approved, undone and approved again: the latest approval counts
	award.status = 'approved';
	award.history.push({ action: 'approve', user: 'dm1' }, { action: 'undo', user: 'dm1' }, { action: 'approve', user: 'dm2' });
	assert.equal(render.dmPages(award)[0].fields.at(-1).value, '✅ Approved by <@dm2>');
});

test('the approval line links to the XP log post', () => {
	const award = scene(ARIA);
	award.status = 'approved';
	award.history.push({ action: 'approve', user: 'dm1' });
	const approval = () => render.dmPages(award)[0].fields.at(-1);
	// One shared post: on the same line
	award.messages.log = [{ channel: '333', id: '444', user: null }];
	assert.deepEqual(approval(), { name: 'Approval', value: `✅ Approved by <@dm1> - [Link](${link('333', '444')})` });
	// Paired sessions: one line per player
	award.messages.log = [{ channel: '333', id: '444', user: 'u1' }, { channel: '333', id: '555', user: 'u2' }];
	assert.equal(approval().value, ['✅ Approved by <@dm1>', `<@u1> - [Link](${link('333', '444')})`,
									`<@u2> - [Link](${link('333', '555')})`].join('\n'));
	// A rejection links to its post the same way
	award.status = 'rejected';
	award.history.push({ action: 'reject', user: 'dm2' });
	award.messages.log = [{ channel: '333', id: '444', user: null }];
	assert.equal(approval().value, `❌ Rejected by <@dm2> - [Link](${link('333', '444')})`);
});

test('manual overrides are shown to DMs with the original value', () => {
	const award = scene(ARIA);
	const [p] = award.participants;
	p.multOverride = 2;
	p.reward.xp.override = 900;
	const value = render.participantField(award, p, { dm: true }).value;
	assert.ok(value.includes(`${EDIT} Manual override: \`2x\` (was \`1x\`)`));
	assert.ok(value.includes(`${EDIT} Manual override: ${XP} \`900\` xp (was \`1200\`)`));
	// Players see the new amount without the note
	const shown = render.participantField(award, p).value;
	assert.equal(shown, `<@u1>\n${XP} \`900\` xp`);
});

test('a character\'s own problems are shown in their field, and still turn the embed orange', () => {
	const award = scene(ARIA);
	issues.add(award, 'RP.INSUFFICIENT', { user: 'u1', char: 'Aria', posts: 1, length: 112 });
	const [page] = render.dmPages(award);
	assert.equal(page.color, 0xE67E22);
	// No separate field at the top; the warning sits right under the player's name
	assert.deepEqual(page.fields.map(f => f.name), ['Aria (10)', 'Channel', 'Approval']);
	assert.equal(page.fields[0].value.split('\n')[1], '⚠️ **Not enough RP**: 1 posts, 112 characters.');
});

test('errors and warnings go above the characters, info notes below them', () => {
	const award = makeAward('duel', 'a1', NOW, [ARIA]);
	// Added in the opposite order
	issues.add(award, 'DUEL.INVALID_CHARS', { names: ['Wolf'] });
	issues.add(award, 'CLOSE.FORCED');
	issues.add(award, 'CLOSE.AUTO');
	issues.add(award, 'DUEL.OUTCOME_UNRESOLVED');
	assert.deepEqual(render.dmPages(award)[0].fields.map(f => f.name),
					 ['🛑 No clear winner', '⚠️ Auto-closed', 'Aria (10)', 'ℹ️ Force close', 'ℹ️ Omitted', 'Approval']);
});

test('duel headings show who won', () => {
	const award = makeAward('duel', 'a1', NOW, [{ ...ARIA, win: true }, { ...ARIA, char: 'Bram', win: false }, { ...ARIA, char: 'Cleo' }]);
	// Cleo's result isn't decided yet, so there is no icon
	assert.deepEqual(award.participants.map(p => render.participantField(award, p).name),
					 ['👑 Win: Aria (10)', '💀 Loss: Bram (10)', 'Cleo (10)']);
});

test('mults are shown with at most 3 decimals, but stay exact in the award', () => {
	const mult = 0.8366666666666667;
	const award = makeAward('scene', 'a1', NOW, [{ ...ARIA, mult }]);
	const [p] = award.participants;
	assert.ok(render.participantField(award, p, { dm: true }).value.includes('`0.837x` cap'));
	// The same goes for both numbers of a manual override
	p.multOverride = 2 / 3;
	assert.ok(render.participantField(award, p, { dm: true }).value.includes('`0.667x` (was `0.837x`)'));
	assert.equal(p.mult, mult);
});

test('the share of the reward pool is for DMs, and only with a reward', () => {
	const award = makeAward('duel', 'a1', NOW, [ARIA, { ...ARIA, char: 'Bram', mult: 0 }]);
	const [aria, bram] = award.participants;
	const hooks = { poolShare: () => 0.75 };
	assert.ok(render.participantField(award, aria, { dm: true, hooks }).value.includes('\nReward (75%): '));
	// Before approval, with the projected cap
	aria.cap = { prevMult: 0, dayCap: 1, appliedMult: 1, overflowMult: 0, ratio: 1 };
	assert.ok(render.participantField(award, aria, { dm: true, hooks }).value.includes('\nProjected (75%): '));
	// Players don't see it, and 75% of nothing says nothing
	assert.ok(!render.participantField(award, aria, { hooks }).value.includes('%'));
	assert.ok(!render.participantField(award, bram, { dm: true, hooks }).value.includes('%'));
	// Not known yet, or a type without a pool
	assert.ok(!render.participantField(award, aria, { dm: true, hooks: { poolShare: () => null } }).value.includes('%'));
	assert.ok(!render.participantField(award, aria, { dm: true }).value.includes('%'));
});

/// Duel entry: Aria's numbers with her name, team, result and HP replaced
const fighter = (char, team, win, cur) => ({ ...ARIA, char, team, win, hp: { cur, max: 40 } });

test('a 1v1 shows HP, but no team or defeated list', () => {
	const award = makeAward('duel', 'a1', NOW, [fighter('Aria', 0, true, 12), fighter('Bram', 1, false, 0)]);
	const [page] = render.playerPages(award);
	assert.ok(page.title.endsWith('Duel Complete (1 v 1)'));
	assert.deepEqual(page.fields.map(f => f.value), ['<@u1> · HP: <`12`/`40`>', '<@u1> · HP: <`0`/`40`>']);
});

test('a group duel lists teams and who was knocked out', () => {
	const award = makeAward('duel', 'a1', NOW,
		[fighter('Aria', 0, true, 12), fighter('Cleo', 0, true, 0), fighter('Bram', 1, false, 0)]);
	const [page] = render.playerPages(award);
	assert.ok(page.title.endsWith('(2 v 1)'));
	assert.deepEqual(page.fields.map(f => f.value), [
		'<@u1> · HP: <`12`/`40`>\n-# *Team:* `Aria` | `Cleo`\n-# *Defeated:* `Bram`',
		'<@u1> · HP: <`0`/`40`>\n-# *Team:* `Aria` | `Cleo`\n-# *Defeated:* `Bram`',
		// Bram fought alone, so he has no team line. He knocked out Cleo, but not Aria.
		'<@u1> · HP: <`0`/`40`>\n-# *Defeated:* `Cleo`',
	]);
	// DMs see the same lines. The mult is left out: in a duel the result decides the reward.
	assert.ok(render.participantField(award, award.participants[0], { dm: true }).value
		.startsWith('<@u1> · HP: <`12`/`40`>\n-# *Team:*'));
});

test('a group duel without an outcome credits nobody, and unreadable HP is not a knockout', () => {
	const award = makeAward('duel', 'a1', NOW,
		[fighter('Aria', 0, null, 12), fighter('Cleo', 1, null, 0), fighter('Bram', 2, null, 0)]);
	const text = () => JSON.stringify(render.playerPages(award));
	assert.ok(!text().includes('Defeated'));
	// Set the outcome, but with no max HP for either loser
	award.participants.forEach((p, i) => { p.win = i === 0; if (i) p.hp.max = 0; });
	assert.ok(!text().includes('Defeated'));
});

test('each choice is named on the entry', () => {
	const award = scene({ user: 'u1', char: 'Vex', level: 20, mult: 1 });
	const [p] = award.participants;
	// Waiting: a Level 20 entry has three options
	assert.equal(render.participantField(award, p).value, '<@u1>\n⏳ Waiting for a choice: keep it, assign it or take RPP');
	assign('scene', p, 'keep');
	assert.equal(render.participantField(award, p).value, `<@u1>\n${XP} \`5700\` xp\n${GROUP} Kept on this character`);
	// Assigned: exp at the target's level
	assign('scene', p, 'Aria', { toLevel: 10 });
	assert.equal(render.participantField(award, p).value, `<@u1>\n${XP} \`1200\` xp\n${GROUP} Assigned to **Aria** (10)`);
	assign('scene', p, 'rpp');
	assert.equal(render.participantField(award, p).value, `<@u1>\n${RPP} \`1000\` RPP\n${GROUP} Taken as RPP`);
});

test('the scene fixture renders: one field per character, nothing missing', () => {
	// The fixture's level -1 characters were never matched to a player: show them as NPCs
	const award = scene(...pcData.map(c => ({ user: c.user, char: c.char, aliases: [c.name], level: Math.max(0, c.level),
											  npc: c.level < 1, mult: c.xp, rp: c.rp })));
	issues.refresh(award);
	const fields = render.dmPages(award).flatMap(page => page.fields);
	for (const c of pcData)
		assert.equal(fields.filter(f => f.name.startsWith(`${c.char} (`)).length, 1, c.char);
	// No gap in the data shows up as text, and no field is empty (Discord refuses those)
	for (const { name, value } of fields)
	{
		assert.doesNotMatch(name + value, /undefined|null|NaN/);
		assert.ok(name && value);
	}
	// Vera Wick wrote too little to earn anything, so nobody is asked about her
	assert.ok(fields.find(f => f.name.startsWith('Vera Wick')).value.includes('*No reward*'));
});

test('a large scene is paginated, with the approval state on the last page', () => {
	// 60 characters with long extra lines, added through the type hook
	const award = scene(...Array.from({ length: 60 }, (_, i) => ({ ...ARIA, char: `Char ${i}` })));
	const pages = render.dmPages(award, { participantExtras: () => ['x'.repeat(300)] });
	assert.ok(pages.length > 1);
	for (const page of pages)
	{
		// Discord's limits: 25 fields, 1024 per value, 6000 for the whole embed
		const size = page.title.length + page.footer.text.length + page.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
		assert.ok(page.fields.length <= 25 && size <= 6000);
		assert.ok(page.fields.every(f => f.value.length <= 1024));
	}
	// Everyone is shown exactly once
	const names = pages.flatMap(p => p.fields).map(f => f.name).filter(n => n.startsWith('Char '));
	assert.equal(new Set(names).size, 60);
	assert.equal(names.length, 60);
	assert.equal(pages.at(-1).fields.at(-1).name, 'Approval');
});

test('rendering never changes the award', async () => {
	const { award } = await (await busyLedger()).preview(scene(ARIA, NPC));
	const before = record.clone(award);
	render.dmPages(award);
	render.playerPages(award);
	render.logPosts(award);
	assert.deepEqual(award, before);
});

// ── Player summary ──────────────────────────────────────────────────────

test('player summary hides DM details and DM-only issues', () => {
	const award = scene(ARIA, NPC);
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Pip' });
	issues.refresh(award);
	const [page] = render.playerPages(award);
	// Tells players to wait, and where the result will appear
	assert.ok(page.description.includes('Please wait') && page.description.includes(`<#${config.chan.xpLog}>`));
	// No warning colour, no unknown-player warning, no mult or RP length
	assert.equal(page.color, undefined);
	assert.deepEqual(page.fields.map(f => f.name), ['Aria (10)', 'Innkeeper (NPC)']);
	// Only who she is: amounts can still change before approval
	assert.equal(page.fields[0].value, '<@u1>');
	// The NPC's player can't choose until the award is approved, so the summary doesn't mention it
	assert.equal(page.fields[1].value, '<@u2>');
	// Nor does it name a choice a DM has already made: the XP log post does that
	assign('scene', award.participants[1], 'Aria', { toLevel: 10 });
	assert.equal(render.playerPages(award)[0].fields[1].value, '<@u2>');
});

test('player summary shows no amounts or caps, even from a preview', async () => {
	// The pipeline passes the projected award, which has the numbers filled in
	const { award } = await (await busyLedger()).preview(scene(ARIA));
	const [page] = render.playerPages(award);
	assert.deepEqual(page.fields, [{ name: 'Aria (10)', value: '<@u1>' }]);
});

// ── XP log posts ────────────────────────────────────────────────────────

test('log post: one for everyone, with the amounts that were applied', async () => {
	const award = scene(ARIA);
	await (await busyLedger()).apply(award);
	award.status = 'approved';
	const posts = render.logPosts(award);
	assert.equal(posts.length, 1);
	assert.equal(posts[0].user, null);
	const [embed] = posts[0].embeds;
	assert.equal(embed.description, '✅ Scene Approved');
	// No longer "Projected"
	assert.equal(embed.fields[0].value, ['<@u1>', `${XP} \`600\` xp · ${RPP} \`500\` RPP`,
										 'Daily cap: ||`3600` / `3600`||'].join('\n'));
	// Scenes pay no gold or loot, so only the exp command is listed
	assert.equal(embed.footer.text, 'Record your rewards\nExp: !xp <#>');
});

test('an entry that is all overflow shows only RPP', async () => {
	// Aria's day is already full, so her whole 1 mult becomes RPP
	const ledger = createLedger({ store: memoryStore(), clock: () => NOW });
	await ledger.apply(makeAward('scene', 'earlier', NOW, [{ ...ARIA, mult: 3 }]));
	const award = scene(ARIA);
	const { award: preview } = await ledger.preview(award);
	const rpp = `${RPP} \`1000\` RPP`, cap = 'Daily cap: ||`3600` / `3600`||';
	// No "0 xp" next to it, before or after approval
	assert.equal(render.participantField(preview, preview.participants[0]).value, ['<@u1>', `Projected: ${rpp}`, cap].join('\n'));
	await ledger.apply(award);
	award.status = 'approved';
	assert.equal(render.participantField(award, award.participants[0]).value, ['<@u1>', rpp, cap].join('\n'));
});

test('DMs see an assigned entry in the same order, with the choice last', () => {
	const award = scene(NPC);
	const [p] = award.participants;
	assign('scene', p, 'Aria', { toLevel: 10 });
	// Player, amount of RP, rewards, choice
	const lines = render.participantField(award, p, { dm: true }).value.split('\n');
	assert.deepEqual([lines.length, lines[0].startsWith('<@u2>'), lines[1].startsWith('**Days:**'), lines[2].startsWith(XP), lines[3]],
					 [4, true, true, true, `${GROUP} Assigned to **Aria** (10)`]);
});

test('log post: paired sessions get one post per player', () => {
	const award = scene(ARIA, { ...NPC, user: 'u1' }, { ...ARIA, user: 'u2', char: 'Bram' });
	// Two source channels make it a paired session
	award.sources = [{ channel: '111' }, { channel: '222' }];
	award.status = 'approved';
	const posts = render.logPosts(award);
	// u1 gets both of their own entries, u2 only Bram
	assert.deepEqual(posts.map(post => [post.user, post.embeds[0].fields.map(f => f.name)]), [
		['u1', ['Aria (10)', 'Innkeeper (NPC)', 'Channels']],
		['u2', ['Bram (10)', 'Channels']],
	]);
});

test('log post: the ping is for players who got something or have a choice to make, each once', async () => {
	// u1 has two characters: one over her cap, and one who earns. u2's NPC and u4's Level 20 wait for a choice, and
	// u3 earned nothing.
	const award = scene(ARIA, { ...ARIA, char: 'Cleo' }, NPC, { ...ARIA, user: 'u3', char: 'Bram', mult: 0 },
						{ ...ARIA, user: 'u4', char: 'Vex', level: 20 });
	await (await busyLedger()).apply(award);
	award.status = 'approved';
	assert.deepEqual(render.logPosts(award).map(post => post.ping), [['u1', 'u2', 'u4']]);
	// RPP alone is a reward too: her cap is already full
	const full = createLedger({ store: memoryStore(), clock: () => NOW });
	await full.apply(makeAward('scene', 'earlier', NOW, [{ ...ARIA, mult: 3 }]));
	const overflow = scene(ARIA);
	await full.apply(overflow);
	overflow.status = 'approved';
	assert.equal(overflow.participants[0].reward.xp.applied, 0);
	assert.deepEqual(render.logPosts(overflow)[0].ping, ['u1']);
	// A rejection gives nothing
	award.status = 'rejected';
	assert.deepEqual(render.logPosts(award)[0].ping, []);
});

test('log post: the footer lists a command for each kind received', async () => {
	// A duel worth 42 gold
	const award = makeAward('duel', 'a1', NOW, [{ ...ARIA, mult: 0.75 }]);
	award.sources = [{ channel: '111' }];
	award.participants[0].reward.gp.calc = 42;
	await createLedger({ store: memoryStore(), clock: () => NOW }).apply(award);
	award.status = 'approved';
	const [embed] = render.logPosts(award)[0].embeds;
	assert.ok(embed.fields[0].value.includes(`${XP} \`900\` xp · ${GP} \`42\` gold`));
	assert.equal(embed.footer.text, 'Record your rewards\nExp: !xp <#>\nGold: !coins <#>');
	// Without a start message there is only the channel
	assert.equal(embed.fields[1].value, '<#111>');
	// A table can pay all three
	const table = makeAward('table', 'a2', NOW, [ARIA]);
	for (const kind of ['xp', 'gp', 'lp'])
		table.participants[0].reward[kind].applied = 5;
	table.status = 'approved';
	assert.equal(render.logPosts(table)[0].embeds[0].footer.text,
				 'Record your rewards\nExp: !xp <#>\nGold: !coins <#>\nLoot: !loot <#>');
});

test('log post: a rejected award lists who took part, without rewards', () => {
	const award = scene(ARIA);
	award.status = 'rejected';
	award.comments.push({ user: 'dm1', text: 'Out of character', at: NOW });
	const [embed] = render.logPosts(award)[0].embeds;
	assert.equal(embed.description, '❌ Scene Rejected');
	// Nothing to record, so the footer has no commands
	assert.equal(embed.footer.text, 'Cap day: 2026-12-11');
	assert.equal(embed.fields[0].value, '<@u1>');
	// The reason is shown with the notes
	assert.deepEqual(embed.fields[1], { name: 'Notes', value: '<@dm1>: Out of character' });
});
