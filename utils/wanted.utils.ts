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

/**
 * Unique index for pull-list wants (source locg, no volume id): one want per LoCG comic id.
 * Created and verified by the wanted-split migration, like WANTED_UNIQUE_INDEX.
 */
export const LOCG_WANT_UNIQUE_INDEX = {
	keys: { "sourcedMetadata.locg.id": 1 },
	options: {
		unique: true,
		partialFilterExpression: {
			"acquisition.source.wanted": true,
			"wanted.source": "locg",
			"sourcedMetadata.locg.id": { $type: "string" },
		},
	},
} as const;

export const WANT_SOURCES = ["comicvine", "metron", "gcd", "locg"] as const;
export const WANT_KINDS = ["issue", "trade", "series", "arc"] as const;

const isObject = (v: any) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Whitelist the client's want request into a clean shape; throws on invalid input.
 * Nothing else the client sent reaches the document.
 */
export const validateWant = (input: any) => {
	const { source, kind, volume, issue, locgId, raw } = input ?? {};
	if (!WANT_SOURCES.includes(source)) throw new Error("source must be one of " + WANT_SOURCES.join("|"));
	if (!WANT_KINDS.includes(kind)) throw new Error("kind must be one of " + WANT_KINDS.join("|"));
	const volumeId = volume?.id == null ? null : Number(volume.id);
	const issueId = issue?.id == null ? null : Number(issue.id);
	if (Number.isNaN(volumeId) || Number.isNaN(issueId)) throw new Error("ids must be numbers");
	if (volumeId == null && !locgId) throw new Error("volume.id (or locgId) is required");
	const single = kind === "issue" || kind === "trade";
	if (single && issueId == null) throw new Error("issue.id is required for " + kind);
	if (raw !== undefined && !isObject(raw)) throw new Error("raw must be an object");
	const { name, url, image } = volume ?? {};
	return {
		source: source as string,
		kind: kind as string,
		volume: volume ? { id: volumeId, name, url, image } : undefined,
		issue: single && issue
			? { id: issueId, issueNumber: String(issue.issueNumber ?? ""), coverDate: issue.coverDate }
			: null,
		locgId: locgId ? String(locgId) : undefined,
		raw: raw as any,
	};
};

export type Want = ReturnType<typeof validateWant>;

/** sourcedMetadata for a want: the raw source object under its source key (locg also gets its dedupe id). */
export const wantSourcedMetadata = (w: Want) => {
	return { [w.source]: { ...w.raw, ...(w.locgId ? { id: w.locgId } : {}) } };
};

/** Document inserted for a new want. `canonical` is built from wantSourcedMetadata. */
export const wantDoc = (w: Want, canonical: any = {}) => {
	// A series/arc is a want-level fact: lock it so a canonical rebuild keeps it.
	const format =
		w.kind === "series" || w.kind === "arc"
			? { value: w.kind, provenance: { source: "manual" }, userOverride: true }
			: canonical.format;
	return {
		wanted: {
			source: w.source,
			volume: w.volume,
			issue: w.issue,
		},
		acquisition: { source: { wanted: true } },
		sourcedMetadata: wantSourcedMetadata(w),
		canonicalMetadata: { ...canonical, format },
	};
};

/** Mongo filter finding the single doc a want maps to (same identity as wantedKey). */
export const wantFilter = (w: Want) =>
	w.volume?.id != null
		? {
				"wanted.source": w.source,
				"wanted.volume.id": w.volume.id,
				"wanted.issue.id": w.issue?.id ?? null,
			}
		: { "sourcedMetadata.locg.id": w.locgId };

/** Filter for an imported record that already is this issue/trade; null for series/arc. */
export const ownedFilter = (w: Want) =>
	w.kind === "issue" || w.kind === "trade"
		? {
				[`sourcedMetadata.${w.source}.id`]: w.source === "locg" ? w.locgId : w.issue?.id,
				"rawFileDetails.filePath": { $type: "string" },
			}
		: null;

/** A want is owned once a file has been imported into its record. */
export const isOwned = (doc: any): boolean => !!doc?.rawFileDetails?.filePath;

/** Create the want unless its record exists. Never modifies an existing record. */
export const placeWant = async (model: any, want: Want, canonical: any) => {
	const filters = [wantFilter(want), ownedFilter(want)].filter(Boolean);
	const existing = await model.findOne({ $or: filters }).lean();
	if (existing) return { ok: true, state: isOwned(existing) ? "owned" : "exists" };
	try {
		await model.create(wantDoc(want, canonical));
	} catch (err: any) {
		if (err.code === 11000) return { ok: true, state: "exists" }; // lost a race to the unique index
		throw err;
	}
	return { ok: true, state: "created" };
};

const hasDownloads = (doc: any): boolean =>
	!!(doc?.acquisition?.directconnect?.downloads?.length || doc?.acquisition?.torrent?.length);

/**
 * Remove a want. A record with an imported file or downloads keeps its data and only loses
 * the want; a pure placeholder is deleted. Series wants do not touch their issue wants.
 */
export const placeUnwant = async (model: any, want: Want) => {
	const existing = await model.findOne(wantFilter(want)).lean();
	if (!existing) return { ok: true, state: "absent" };
	if (isOwned(existing) || hasDownloads(existing)) {
		await model.updateOne(
			{ _id: existing._id },
			{ $set: { "acquisition.source.wanted": false }, $unset: { wanted: "" } }
		);
		return { ok: true, state: "cleared" };
	}
	await model.deleteOne({ _id: existing._id });
	return { ok: true, state: "removed" };
};

export const SEARCH_OUTCOMES = ["found", "none", "error"] as const;

/** Throws unless the outcome is one wanted.lastSearch accepts. */
export const validateOutcome = (outcome: unknown) => {
	if (!SEARCH_OUTCOMES.includes(outcome as any)) {
		throw new Error("outcome must be one of " + SEARCH_OUTCOMES.join("|"));
	}
};

/**
 * Record the result of the last acquisition search on a wanted record (wanted.lastSearch).
 * Only a record that is still wanted is touched. Throws on an unknown outcome.
 */
export const recordSearch = async (model: any, want: Want, outcome: string, at = new Date()) => {
	validateOutcome(outcome);
	const res = await model.updateOne(
		{ ...wantFilter(want), "acquisition.source.wanted": true },
		{ $set: { "wanted.lastSearch": { at, outcome } } }
	);
	return { ok: true, matched: res?.matchedCount ?? 0 };
};
