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
