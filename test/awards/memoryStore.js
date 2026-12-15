///
/// A stand-in for the cap record's database, for tests: it keeps records in memory and works like ledgerStore.js, so a save
/// from an old copy is refused.
/// `busy` refuses that many saves first, as if another approval had saved the record in between.
/// → the store, with `records` to look inside: 'user:char' → record
///
function memoryStore({ busy = 0 } = {})
{
	const records = new Map();
	return {
		records,
		async get(user, char)
		{
			const rec = records.get(`${user}:${char}`);
			return rec ? structuredClone(rec) : { user, char, rev: null, days: {} };
		},
		async forUser(user)
		{
			return [...records.values()].filter(rec => rec.user === user).map(rec => structuredClone(rec));
		},
		async put(rec)
		{
			const saved = records.get(`${rec.user}:${rec.char}`);
			if (busy-- > 0 || (saved?.rev ?? null) !== rec.rev)
				return false;
			records.set(`${rec.user}:${rec.char}`, { ...structuredClone(rec), rev: (rec.rev ?? 0) + 1 });
			return true;
		},
	};
}

module.exports = { memoryStore };
