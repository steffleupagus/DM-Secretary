///
/// Saves an award in the `award.json` file on its DM approval post, and reads it back.
/// That file is the only full copy of an award. The post's text is written from it and never read.
///
const { checkAward } = require('./record.js');

/// The file's name. It is how a post with an award is recognized
const FILE = 'award.json';

/// An award as a file to attach to a message. It is made in memory, so nothing is written to disk.
/// Laid out over several lines, so that it can be read as it is.
function toFile(award)
{
	return { name: FILE, attachment: Buffer.from(JSON.stringify(award, null, 2)) };
}

/// Whether a post has an award file. Posts made by the old code don't
function hasAward(message)
{
	return message.attachments.some(file => file.name === FILE);
}

///
/// Read the award from its post.
/// Works in three steps: get the post again, download its file, then check what is in it.
/// @message: The DM approval post
/// → the award. Throws an error if there is no file, or if it can't be downloaded or used
///
async function readAward(message)
{
	// Always ask Discord for the post again. Links to files stop working after a while, and someone may have changed the award
	const post = await message.fetch(true);
	const file = post.attachments.find(attachment => attachment.name === FILE);
	if (!file)
		throw new Error(`There is no ${FILE} on ${post.url}`);

	const response = await fetch(file.url);
	if (!response.ok)
		throw new Error(`Could not download ${FILE} from ${post.url} (status ${response.status})`);
	return checkAward(await response.json());
}

///
/// Save a changed award on its post. The file and the text change in one edit, so they can't disagree.
/// @message: The DM approval post
/// @award: The award. It is checked first, so that a mistake can't replace a good file with a bad one
/// @view: The post's new text and buttons: { embeds, components }
/// → the edited message
///
async function saveAward(message, award, view)
{
	checkAward(award);
	// The empty list takes the old file off. Without it, the post would end up with two
	return await message.edit({ ...view, attachments: [], files: [toFile(award)] });
}

module.exports = { toFile, hasAward, readAward, saveAward };
