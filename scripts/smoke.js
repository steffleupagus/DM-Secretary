/// Smoke check: load every module and verify every config key the code reads.
/// Never logs in to Discord or connects to Mongo. Runs before `npm start` (prestart), or: npm run smoke
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MODULE_DIRS = ['database', 'utilities', 'handlers'];
const ROOT_FILES = ['bot.js', 'deployCommands.js'];	// Scanned for config keys, but not loaded: they log in / deploy

/// Reads that are not in the config files on purpose
const IGNORED_KEYS = {
	'bot.js': ['token'],	// Set from process.env by loadConfig
};

/// List every .js file under a directory, as paths relative to the project root
function listFiles(dir) {
	return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
		const file = `${dir}/${entry.name}`;
		if (entry.isDirectory()) return listFiles(file);
		return entry.name.endsWith('.js') ? [file] : [];
	});
}

/// Pre-fill the require cache so loading a module can never start the bot or deploy commands
/// (clientReady.js requires bot.js, which logs in as soon as it loads)
function blockRootFiles() {
	for (const file of ROOT_FILES) {
		const filename = path.join(ROOT, file);
		require.cache[filename] = { id: filename, filename, loaded: true, exports: {}, children: [], paths: [] };
	}
}

/// Require each file. Catches syntax errors, bad require paths and undefined names in module.exports
function checkModules(files) {
	const errors = [];
	for (const file of files) {
		try { require(path.join(ROOT, file)); }
		catch (e) { errors.push(`${file} failed to load:\n${e?.stack ?? e}`); }
	}
	return errors;
}

/// Blank out comments, keeping line numbers intact
function stripComments(source) {
	return source
		.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, block => block.replace(/[^\n]/g, ' '))
		.replace(/(^|\s)\/\/.*$/gm, '$1');
}

/// Find each literal `config.a.b` read. Computed keys and destructuring are not checked.
function findConfigReads(file) {
	const reads = [];
	const lines = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8')).split('\n');
	lines.forEach((line, idx) => {
		for (const match of line.matchAll(/\bconfig((?:\??\.[A-Za-z_$][\w$]*)+)/g))
			reads.push({ file, line: idx + 1, keys: match[1].replace(/\?/g, '').slice(1).split('.') });
	});
	return reads;
}

/// Return the missing key path, or null if it exists. Stops at plain values and arrays (e.g. `.includes`)
function findMissingKey(config, keys) {
	let value = config;
	for (let i = 0; i < keys.length; ++i) {
		if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
		if (!Object.hasOwn(value, keys[i])) return keys.slice(0, i + 1).join('.');
		value = value[keys[i]];
	}
	return null;
}

/// Check every config read against both the production and dev config files
function checkConfig(files) {
	const errors = [];
	const reads = files.flatMap(findConfigReads);
	const configs = fs.readdirSync(path.join(ROOT, 'config')).filter(name => name.endsWith('_config.json'));
	for (const name of configs) {
		const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', name), 'utf8'));
		for (const { file, line, keys } of reads) {
			const missing = findMissingKey(config, keys);
			if (!missing || IGNORED_KEYS[file]?.includes(missing)) continue;
			errors.push(`${file}:${line} reads config.${missing}, which is not in config/${name}`);
		}
	}
	return errors;
}

function main() {
	const warnings = [];
	if (!process.env.UBTOKEN) {
		// funcsScene.js builds its UnbelievaBoat client on load, which throws without a token
		process.env.UBTOKEN = 'smoke';
		warnings.push('UBTOKEN is not set; used a placeholder for this check. The bot itself needs the real one.');
	}

	blockRootFiles();
	const files = MODULE_DIRS.flatMap(listFiles);
	const errors = [...checkModules(files), ...checkConfig([...ROOT_FILES, ...files])];

	warnings.forEach(warning => console.warn(`SMOKE WARNING: ${warning}`));
	errors.forEach(error => console.error(`SMOKE ERROR: ${error}`));
	console.log(`Smoke check ${errors.length ? 'FAILED' : 'passed'}: ${files.length} modules, ${errors.length} errors, ${warnings.length} warnings`);

	// Exit explicitly, in case a loaded module left a timer or connection open
	process.exit(errors.length ? 1 : 0);
}

main();
