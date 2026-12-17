/**
 * Stable dedupe key for a wanted comic: the same want always yields the same key.
 * Series wants have no issue id; pull-list wants have no volume id and use locg.id.
 * Returns null when the doc has nothing to key on.
 */
export const wantedKey = (doc: any): string | null => {
	const { source, volume, issue } = doc?.wanted ?? {};
	if (source && volume?.id != null) {
		return `${source}:${volume.id}:${issue?.id ?? ""}`;
	}
	const locgId = doc?.sourcedMetadata?.locg?.id;
	return locgId ? `locg:${locgId}` : null;
};

/**
 * Unique index guaranteeing one want per (source, volume, issue). Wants without a
 * volume id (pull list) are deduped by wantedKey. Deliberately NOT in the schema:
 * the wanted-split migration creates it with createIndex after deduping legacy data
 * and verifies it exists (a startup build against legacy duplicates fails silently).
 */
export const WANTED_UNIQUE_INDEX = {
	keys: { "wanted.source": 1, "wanted.volume.id": 1, "wanted.issue.id": 1 },
	options: {
		unique: true,
		partialFilterExpression: {
			"acquisition.source.wanted": true,
			"wanted.volume.id": { $type: "number" }, // wanted.volume.id is a Number in the schema
		},
	},
} as const;
