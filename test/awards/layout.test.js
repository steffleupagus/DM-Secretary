/// layout.js tests (stage 1e): cutting text, splitting lines into fields, and spreading fields over pages.
const test = require('node:test');
const assert = require('node:assert/strict');

const { clip, fieldsFrom, paginate } = require('../../utilities/awards/layout.js');

/// Characters Discord counts towards an embed's 6000 limit
const sizeOf = (e) => e.title.length + (e.description?.length ?? 0) + e.footer.text.length
					  + e.fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0);

test('clip cuts long text and never splits an emoji', () => {
	assert.equal(clip('short', 10), 'short');
	assert.equal(clip('abcdefgh', 5), 'abcd…');
	// The cut lands in the middle of 😀 (two units): the whole emoji goes
	assert.equal(clip('abc😀def', 5), 'abc…');
});

test('fieldsFrom splits long lists into continued fields', () => {
	// No lines → no field, because Discord refuses empty ones
	assert.deepEqual(fieldsFrom('Notes', []), []);
	assert.deepEqual(fieldsFrom('Notes', ['a', 'b']), [{ name: 'Notes', value: 'a\nb' }]);
	// Three 500-character lines: two fit in one field (1001), the third starts the next
	const line = 'x'.repeat(500);
	const split = fieldsFrom('Notes', [line, line, line]);
	assert.deepEqual(split.map(f => [f.name, f.value.length]), [['Notes', 1001], ['Notes (cont.)', 500]]);
	// One line longer than a whole field is cut
	assert.equal(fieldsFrom('Notes', ['x'.repeat(2000)])[0].value.length, 1024);
});

test('paginate: everything fits on one page', () => {
	const pages = paginate({ title: 'T', description: 'D', footer: { text: 'F' } }, [{ name: 'a', value: '1' }], [{ name: 'z', value: '9' }]);
	assert.deepEqual(pages, [{ title: 'T', description: 'D', footer: { text: 'F' },
							   fields: [{ name: 'a', value: '1' }, { name: 'z', value: '9' }] }]);
});

test('paginate: pages respect both limits and the tail stays together at the end', () => {
	const tail = [{ name: 'Channel', value: 'c' }, { name: 'Approval', value: 'p' }];
	// Small fields hit the 25-field limit, large ones the 6000-character limit
	for (const [count, length] of [[49, 5], [30, 1000]])
	{
		const fields = Array.from({ length: count }, (_, i) => ({ name: `f${i}`, value: 'x'.repeat(length) }));
		const pages = paginate({ title: 'Title', description: 'D', footer: { text: 'Footer' } }, fields, tail);
		assert.ok(pages.length > 1);
		for (const page of pages)
		{
			assert.ok(page.fields.length <= 25, 'field count');
			assert.ok(sizeOf(page) <= 6000, 'size');
		}
		// Every field appears once, in order, with the whole tail on the last page
		assert.deepEqual(pages.flatMap(p => p.fields), [...fields, ...tail]);
		assert.deepEqual(pages.at(-1).fields.slice(-2), tail);
		// Pages are numbered, and only the first has the description
		assert.equal(pages[0].title, `Title (1/${pages.length})`);
		assert.deepEqual(pages.map(p => p.description), ['D', ...pages.slice(1).map(() => undefined)]);
	}
});
