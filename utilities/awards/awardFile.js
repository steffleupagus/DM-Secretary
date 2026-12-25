///
/// Saves an award in the `award.json` file on its DM approval post, and reads it back.
/// That file is the only full copy of an award. The post's text is written from it and never read.
///
const { checkAward } = require('./record.js');

/// The file's name. It is how a post with an award is recognized
const AWARD_FILE_NAME = 'award.json';

/// The file's name in the debug channel when there is no award: a duel as funcsDuel.js worked it out, or a compared scene
const DEBUG_FILE_NAME = 'data.json';

/// An award as a file to attach to a message. It is made in memory, so nothing is written to disk.
/// Laid out over several lines, so that it can be read as it is.
/// @name: The file's name. DEBUG_FILE_NAME for anything that isn't an award
function createJsonAttachment(award, name = AWARD_FILE_NAME)
{
	return { name, attachment: Buffer.from(JSON.stringify(award, null, 2)) };
}

/// Whether a post has an award file. Every approval post does, except those from before Duel 5
function hasAwardFile(message)
{
	return message.attachments.some(file => file.name === AWARD_FILE_NAME);
}

///
/// Read the award from its post.
/// Works in three steps: get the post again, download its file (retrieveAwardFile), then check what is in it.
/// @message: The DM approval post
/// → the award. Throws an error if there is no file, or if it can't be downloaded or used
///
async function readAwardForChange(message)
{
	// Always ask Discord for the post again. Links to files stop working after a while, and someone may have changed the award
	return await retrieveAwardFile(await message.fetch(true));
}

///
/// Read the award from the post as a click brought it, without asking Discord for the post again: one download instead of two,
/// for when an answer is needed within Discord's 3 seconds. The post may be a moment out of date, so this is only for what to
/// show. Anything that changes the award reads it again with readAwardForChange, under the lock.
/// @message: The DM approval post, as the click brought it
/// → the award. Throws an error if there is no file, or if it can't be downloaded or used
///
async function readAwardForDisplay(message)
{
	return await retrieveAwardFile(message);
}

/// Download the award file from a post, and check what is in it. → the award
async function retrieveAwardFile(post)
{
	const file = post.attachments.find(attachment => attachment.name === AWARD_FILE_NAME);
	if (!file)
		throw new Error(`There is no ${AWARD_FILE_NAME} on ${post.url}`);

	const response = await fetch(file.url);
	if (!response.ok)
		throw new Error(`Could not download ${AWARD_FILE_NAME} from ${post.url} (status ${response.status})`);
	return checkAward(await response.json());
}

///
/// Save a changed award on its post. The file and the text change in one edit, so they can't disagree.
/// @message: The DM approval post
/// @award: The award. It is checked first, so that a mistake can't replace a good file with a bad one
/// @view: The post's new text and buttons: { embeds, components }
/// → the edited message
///
async function saveAwardToPost(message, award, view)
{
	checkAward(award);
	// The empty list takes the old file off. Without it, the post would end up with two
	return await message.edit({ ...view, attachments: [], files: [createJsonAttachment(award)] });
}

module.exports = { DEBUG_FILE_NAME, createJsonAttachment, hasAwardFile, readAwardForChange, readAwardForDisplay, saveAwardToPost };
