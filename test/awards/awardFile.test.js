/// Tests for saving an award on a post and reading it back. No Discord: the post and the download are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createAward, createDuelCharacter } = require('../../utilities/awards/record.js');
const { populateDuelRewards } = require('../../utilities/awards/types/duel/calc.js');
const { createJsonAttachment, hasAwardFile, readAwardForChange, saveAwardToPost } = require('../../utilities/awards/awardFile.js');

/// A finished duel in which Alder (5) beat Corin (6)
function makeDuel()
{
	const award = createAward({ type: 'duel', sources: [{ channel: '20', start: '50' }] });
	award.participants.push(
		createDuelCharacter({ user: '1', char: 'Alder', level: 5, hp: 47 }),
		createDuelCharacter({ user: '2', char: 'Corin', level: 6, hp: 0 }));
	award.participants[0].win = true;
	award.participants[1].win = false;
	populateDuelRewards(award);
	return award;
}

///
/// A post that behaves like Discord's: each edit can take files off and add others, and every new copy of the post has new
/// links. A link from an older copy has expired.
///   files    the files on it at the start, from createJsonAttachment
///   status   what a download with a good link answers
/// → { post, files, edits }: the post, what is on it now, and every edit made
///
function makePost(t, { files = [], status = 200 } = {})
{
	const state = { files: [...files], edits: [] };
	let copies = 0;
	// One copy of the post, with its own links
	const copy = () =>
	{
		const number = ++copies;
		return {
			url: 'https://example.com/post',
			attachments: state.files.map((file, i) => ({ name: file.name, url: `${number}/${i}` })),
			fetch: async () => copy(),
			edit: async (change) =>
			{
				state.edits.push(change);
				// Without `attachments`, Discord keeps the files that are already there
				state.files = [...(change.attachments ?? state.files), ...change.files];
			},
		};
	};
	t.mock.method(globalThis, 'fetch', async (url) =>
	{
		const [number, i] = url.split('/').map(Number);
		const answer = number === copies ? status : 404;
		return { ok: answer === 200, status: answer, json: async () => JSON.parse(state.files[i].attachment.toString()) };
	});
	state.post = copy();
	return state;
}

/// Everything about an award must survive being saved. Starts with the post as it is first sent.
test('an award reads back exactly as it was saved', async (t) => {
	const award = makeDuel();
	const { post } = makePost(t, { files: [createJsonAttachment(award)] });
	assert.deepEqual(await readAwardForChange(post), award);
});

/// Saving a change replaces the old file, and the text changes in the same edit.
test('saving replaces the file and the text together', async (t) => {
	const award = makeDuel();
	const state = makePost(t, { files: [createJsonAttachment(award)] });
	award.status = 'approved';
	await saveAwardToPost(state.post, award, { embeds: ['new text'], components: [] });

	assert.equal(state.edits.length, 1);
	assert.deepEqual([state.edits[0].embeds, state.edits[0].components], [['new text'], []]);
	assert.equal(state.files.length, 1);
	// The post in hand is now out of date, and reading must not be fooled by that
	assert.equal((await readAwardForChange(state.post)).status, 'approved');
});

/// This is how a click knows whether the post can still be used.
test('a post is recognized by its file', (t) => {
	assert.equal(hasAwardFile(makePost(t, { files: [createJsonAttachment(makeDuel())] }).post), true);
	assert.equal(hasAwardFile(makePost(t).post), false);
	assert.equal(hasAwardFile(makePost(t, { files: [{ name: 'picture.png' }] }).post), false);
});

/// A missing file and a failed download are different problems, so each says which it was and on which post.
test('a missing file or a failed download is an error that says so', async (t) => {
	await assert.rejects(readAwardForChange(makePost(t).post), { message: /no award\.json on https:\/\/example\.com\/post/ });
	const failing = makePost(t, { files: [createJsonAttachment(makeDuel())], status: 500 });
	await assert.rejects(readAwardForChange(failing.post), { message: /Could not download.*status 500/ });
});

/// Each of these would pay a wrong amount or break halfway. Reading must refuse it, and so must saving, with the good file
/// left as it was.
test('an award with something wrong in it is neither read nor saved', async (t) => {
	const mistakes = {
		version: award => { award.version = 99; },
		status: award => { award.status = 'maybe'; },
		level: award => { award.participants[0].level = null; },
		win: award => { award.participants[1].win = 'yes'; },
		'reward.xp': award => { award.participants[1].reward.xp.calc = NaN; },
		'reward.gp': award => { award.participants[0].reward.gp.calc = -5; },
		participants: award => { delete award.participants; },
		comment: award => { award.comments = [{ user: '1', text: 5, at: 0 }]; },
		// An award has one note at most
		notes: award => { award.comments = [{ user: '1', text: 'a', at: 0 }, { user: '2', text: 'b', at: 0 }]; },
	};
	for (const [field, spoil] of Object.entries(mistakes))
	{
		const bad = makeDuel();
		spoil(bad);
		await assert.rejects(readAwardForChange(makePost(t, { files: [createJsonAttachment(bad)] }).post), { message: new RegExp(field) });

		const state = makePost(t, { files: [createJsonAttachment(makeDuel())] });
		await assert.rejects(saveAwardToPost(state.post, bad, {}), { message: new RegExp(field) });
		assert.equal(state.edits.length, 0);
	}
});

/// With two mistakes, the error names both, so that one report is enough to fix them.
test('every mistake is listed at once', async (t) => {
	const bad = makeDuel();
	bad.status = 'maybe';
	bad.participants[0].level = null;
	await assert.rejects(readAwardForChange(makePost(t, { files: [createJsonAttachment(bad)] }).post), { message: /status.*Alder.*level/s });
});
