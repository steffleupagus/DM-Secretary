/// Duel teams: grouping participants by user, and the interactive team editor.
/// Moved from the Committed refactor's funcsDuel.js (_resetTeams, _aggregateTeams, _getTeams*, _groupParticipants,
/// _editParticipantGroups). The editor takes a `ui` object instead of a raw interaction; a headless ui keeps
/// the automatic grouping. Fixed: _resetTeams read `t.chars` on plain user lists and threw.

const { EmbedBuilder, ButtonStyle } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../../../config/${mod}_config.json`);
const Utils = require('../../../utilFuncs.js');
const Prompt = require('../../../promptUtils.js');
const { SortOrder } = require('../../../enums.js');
const { AwardCancelled, uiId } = require('../../ui.js');

const THUMB = "https://i.imgur.com/2U90DwW.png";
const CANCELLED = `Command cancelled.\n*If your level is incorrect or your character is missing, you may need to run \`!setup\` in <#${config.chan.xpSpam}>*`;

/// Every participant for themselves: one team per user
function resetTeams(duelData) {
	duelData.teams = duelData.players.map(x => ([x.user]));
	delete duelData.errors?.MANUAL_GROUP;
	return duelData;
}

/// Populate the teams from lists of users: characters, total HP and total exp cap.
/// Sorted by remaining HP; each character gets the index of its team.
function aggregateTeams(duelData) {
	let groupId = 0;
	duelData.teams = duelData.teams.map(users => {
		users = users.users ?? users
		//Find all characters of this user sorted by level
		const chars = duelData.chars.filter(x => users.includes(x.user));
		if (chars.length > 1) duelData.errors.USER_GROUP = true
		chars.sort((a, b) => b.level - a.level);
		const names = chars.map(x => x.char)
		//Team name: the character, if it's alone; else "Group X"
		const team = ((users.length == 1 && chars.length == 1) ? chars[0].char : null) ?? `Group ${++groupId}`
		const totalHP = chars.reduce((total, char) => total + Math.max(0, char.hpCur || 0), 0);
		const xpCap = chars.reduce((total, char) => total + char.xpCap, 0);
		const win = chars.reduce((w, c) => c.win && w, true);
		return { team, users, chars: names, totalHP, xpCap, win };
	})
	.filter(t => t.users.length > 0 && t.chars.length > 0 && t.xpCap > 0)
	duelData.teams.sort((a, b) => b.totalHP - a.totalHP)

	duelData.chars.forEach(c => c.team = duelData.teams.findIndex(t => t.users.includes(c.user)));
	const sortKeys = { team: SortOrder.ASC, level: SortOrder.DESC, hpCur: SortOrder.DESC }
	duelData.chars.sort((a, b) => Utils.priorityCompare(a, b, sortKeys))
	duelData.matchup = matchup(duelData);
	return duelData;
}

function matchup(duelData) { return duelData.teams.map(t => t.chars.length).join(' v '); }

/// One character as a line: `Name` (Level 5) <@user> | HP: <3/20>
function charLine(c) {
	return `\`${c.char}\` (Level \`${c.level}\`) <@${c.user}> | HP: <\`${c.hpCur}\`/\`${c.hpMax}\`>`;
}

function teamToString(t, duelData) {
	return duelData.chars.filter(c => t.users.includes(c.user)).map(charLine).join('\n');
}

/// Option description for a team
function teamToOption(charList) {
	const full = charList.length <= 3;
	return [...charList].sort((a, b) => (a.hpCur == b.hpCur) ? b.level - a.level : b.hpCur - a.hpCur)
		.map(c => `${c.char} (${full ? 'Level ' : ''}${c.level})${full ? ` <${c.hpCur}/${c.hpMax} HP>` : ''}`)
		.join(" | ").slice(0, 100);
}

/// Embed to confirm the teams
function getTeamsEmbed(duelData) {
	const { d20 } = config.emoji
	const fields = duelData.teams.map(t => {
		const chars = duelData.chars.filter(c => t.users.includes(c.user))
		const list	= ` [${chars.map(c => `\`${c.char}\``).join(' | ')}]`
		return { name: `${d20} ${t.team} ${(chars.length > 1 ? list : ``)}`.slice(0, 256), value: teamToString(t, duelData).slice(0, 1024) }
	});
	const footer = `${config.emoji.yes} Accept teams | ${config.emoji.no} Cancel command\n` +
				   `${config.emoji.edit} Move participant to team | ${config.emoji.undo} Reset all participants`
	return new EmbedBuilder().setTitle(`Confirm Teams: ${matchup(duelData)}`)
		.setThumbnail(THUMB).setFields(fields).setFooter({ text: footer })
}

/// Components for editing the teams
/// @editTarget	- null (buttons only), { char: false } (pick a character), { char } (pick its new team)
function getTeamsComponents(duelData, editTarget = null) {
	const { yes, no, edit, undo } = config.emoji;
	const components = [Prompt.createButtonRow([
		{ style: ButtonStyle.Success, emoji: yes, label: "Accept", custom_id: uiId("accept") },
		{ style: ButtonStyle.Secondary, emoji: no, label: "Cancel", custom_id: uiId("cancel") },
		{ style: ButtonStyle.Secondary, emoji: edit, label: "Edit", custom_id: uiId("edit") },
		{ style: ButtonStyle.Primary, emoji: undo, label: "Reset", custom_id: uiId("reset") }
	])];
	if (!editTarget) return components;

	if (!editTarget.char) {
		//Each character with its current team; omit any whose move would leave only one team
		const charOpts = duelData.chars.map(c => {
			const team	= duelData.teams[c.team]?.chars ?? []
			const desc	= "Team: " + (team.length > 1 ? team.join(' | ') : `solo`);
			const users = duelData.teams[c.team]?.users ?? []
			const valid = users.length > 1 || duelData.teams.length > 2
			return valid ? Prompt.createSelectOption(c.char.slice(0, 100), desc.slice(0, 100), c.char) : null
		}).filter(x => x).slice(0, 25);
		if (charOpts.length) components.push(Prompt.createSelectRow(uiId("char"), charOpts, null, null, "Select character to move"));
		return components;
	}

	const teamOpts = duelData.teams.map(t => {
		const chars = duelData.chars.filter(c => t.users.includes(c.user))
		return Prompt.createSelectOption(t.team.slice(0, 100), teamToOption(chars), `team:${t.team}`);
	});
	const char = duelData.chars.find(c => c.char == editTarget.char)
	if (duelData.chars.filter(c => c.team == char?.team).length > 1)
		teamOpts.unshift(Prompt.createSelectOption("Solo", char.char.slice(0, 100), "team:"))
	components.push(Prompt.createSelectRow(uiId("team"), teamOpts.slice(0, 25), null, null, "Select destination team"));
	return components;
}

/// Group participants: one team per user, then let the players adjust it when there are more than two
/// @forceEdit		- open the editor even for two players (DM edit)
async function groupParticipants(duelData, ui, forceEdit = false) {
	if (!duelData.teams) duelData = resetTeams(duelData)
	duelData = aggregateTeams(duelData)
	if (duelData.players.length > 2 || forceEdit)
		duelData = await editParticipantGroups(duelData, ui, forceEdit)
	return duelData;
}

/// Interactively edit the participant groups. Headless: keeps the automatic grouping.
async function editParticipantGroups(duelData, ui, forceEdit = false) {
	const users = duelData.players.map(p => p.user);
	let edit = forceEdit ? { char: false } : null;

	while (true) {
		const answer = await ui.ask({
			key: 'Duel teams',
			payload: { content: '', embeds: [getTeamsEmbed(duelData)], components: getTeamsComponents(duelData, edit) },
			users: ui.user ? [...users, ui.user] : users,
			default: ['accept'],
			describe: `auto-grouped by user: ${duelData.teams.map(t => t.team).join(' v ')}`,
		});
		const input = answer.values?.[0] ?? 'accept';

		if (input == "accept") break;
		else if (input == "cancel") throw new AwardCancelled(CANCELLED, { by: answer.interaction?.user?.id });
		else if (input == "edit") edit = edit ? null : { char: false };
		else if (input == "reset") {
			duelData = resetTeams(duelData)
			duelData.chars.forEach(c => delete c.win)
			duelData = aggregateTeams(duelData)
			edit = null
		}
		else if (edit?.char && input.startsWith('team:')) {
			const char = duelData.chars.find(c => c.char == edit.char)
			const oldTeam = duelData.teams.findIndex(t => t.users.includes(char.user))
			const newTeam = duelData.teams.findIndex(t => t.team == input.slice(5))

			duelData.teams = duelData.teams.map(t => t.users)
			duelData.teams[oldTeam] = duelData.teams[oldTeam].filter(u => u != char.user)
			if (newTeam < 0) duelData.teams.push([char.user])
			else duelData.teams[newTeam].push(char.user)

			duelData.errors.MANUAL_GROUP = true
			duelData.chars.forEach(c => delete c.win)
			duelData = aggregateTeams(duelData)
			edit = null
		}
		else if (edit) edit.char = input
	}
	return duelData
}

module.exports = {
	THUMB,
	resetTeams,
	aggregateTeams,
	matchup,
	charLine,
	teamToString,
	teamToOption,
	getTeamsEmbed,
	getTeamsComponents,
	groupParticipants,
	editParticipantGroups,
};
