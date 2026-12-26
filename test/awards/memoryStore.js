///
/// A stand-in for the cap record's database, for tests: it keeps records in memory and works like capRecordDB.js, so a save
/// from an old copy is refused.
/// `busy` refuses that many saves first, as if another approval had saved the record in between.
/// → the store, with `records` to look inside: 'user:char' → record
///
function memoryStore({ busy = 0 } = {})
{
	const records = new Map();
	return {
		records,
		async loadCapRecord(user, char)
		{
			const rec = records.get(`${user}:${char}`);
			return rec ? structuredClone(rec) : { user, char, rev: null, days: {} };
		},
		async loadPlayerCapRecords(user)
		{
			return [...records.values()].filter(rec => rec.user === user).map(rec => structuredClone(rec));
		},
		async saveCapRecord(rec)
		{
			const saved = records.get(`${rec.user}:${rec.char}`);
			if (busy-- > 0 || (saved?.rev ?? null) !== rec.rev)
				return false;
			records.set(`${rec.user}:${rec.char}`, { ...structuredClone(rec), rev: (rec.rev ?? 0) + 1 });
			return true;
		},
		async loadAllCapRecords()
		{
			return [...records.values()].map(rec => structuredClone(rec));
		},
		async deleteCapRecord({ user, char, rev })
		{
			if (records.get(`${user}:${char}`)?.rev === rev)
				records.delete(`${user}:${char}`);
		},
	};
}

///
/// A stand-in for the database of approvals in progress (rewardStatus), for tests: it keeps records in memory and works like
/// statusRecordDB.js.
/// `removeFails` makes that many deletes fail first, as if the bot restarted right after the post's last edit.
/// → the store, with `records` to look inside: award id → record
///
function memoryStatus({ removeFails = 0 } = {})
{
	const records = new Map();
	return {
		records,
		async loadStatus(awardId)
		{
			return records.has(awardId) ? structuredClone(records.get(awardId)) : null;
		},
		async startStatus({ awardId, action, by, at, reason, silent })
		{
			if (records.has(awardId))
				throw new Error(`${awardId} already has a record`);
			// As the database keeps it: what wasn't given stays missing
			const fields = Object.fromEntries(Object.entries({ awardId, action, by, at, reason, silent }).filter(([, v]) => v !== undefined));
			records.set(awardId, structuredClone(fields));
			return fields;
		},
		async updateStatus(awardId, fields)
		{
			if (records.has(awardId))
				Object.assign(records.get(awardId), structuredClone(fields));
		},
		async deleteStatus(awardId)
		{
			if (removeFails-- > 0)
				throw new Error('Restarted');
			records.delete(awardId);
		},
	};
}

module.exports = { memoryStore, memoryStatus };
