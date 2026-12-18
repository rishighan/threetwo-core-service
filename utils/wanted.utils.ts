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

/** A format taken from the want's kind, which the user chose: provenance manual, not locked. */
export const kindFormat = (kind: string) => ({ value: kind, provenance: { source: "manual" }, userOverride: false });

/** Document inserted for a new want. `canonical` is built from wantSourcedMetadata. */
export const wantDoc = (w: Want, canonical: any = {}) => {
	// A series/arc is a want-level fact: lock it so a canonical rebuild keeps it. An issue/trade
	// takes its format from the source record, else from its kind (an expanded series issue has no record).
	const format =
		w.kind === "series" || w.kind === "arc"
			? { ...kindFormat(w.kind), userOverride: true }
			: canonical.format ?? kindFormat(w.kind);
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

/**
 * Options for every want update. The mongoosastic hook on findOneAndUpdate indexes the document
 * the query returns, so it must be the full updated record: `new`, never lean or projected.
 * (updateOne/deleteOne fire no hook: the Wanted page reads Elasticsearch and would not see them.)
 */
export const REINDEX = { new: true } as const;

/** Create the want unless its record exists. Never modifies an existing record. */
export const placeWant = async (model: any, want: Want, canonical: any): Promise<{ ok: true; state: string; id?: string }> => {
	const filters = [wantFilter(want), ownedFilter(want)].filter(Boolean);
	const existing = await model.findOne({ $or: filters }).lean();
	if (existing) return { ok: true, state: isOwned(existing) ? "owned" : "exists" };
	let created: any;
	try {
		created = await model.create(wantDoc(want, canonical));
	} catch (err: any) {
		if (err.code === 11000) return { ok: true, state: "exists" }; // lost a race to the unique index
		throw err;
	}
	return { ok: true, state: "created", ...(created?._id && { id: String(created._id) }) };
};

/**
 * Fire-and-forget: ask the acquisition service to search the new wants. Never throws and never
 * delays the caller; a missing or failing service only logs the error name (no message, params or credentials).
 */
export const searchNewWants = (
	broker: { call: (action: string, params: any, opts: any) => Promise<any> },
	logger: { warn: (msg: string) => void },
	ids: string[]
): void => {
	if (!ids.length) return;
	Promise.resolve()
		.then(() => broker.call("autodownload.searchWantedComics", { ids }, { timeout: 120000 }))
		.catch((err) => logger.warn(`wanted search not started: ${String(err?.name ?? "Error").slice(0, 80)}`));
};

/** A record that is still only a want: wanted, no file, no download records. */
const PLACEHOLDER = {
	"acquisition.source.wanted": true,
	"rawFileDetails.filePath": { $exists: false },
	"acquisition.directconnect.downloads.0": { $exists: false },
	"acquisition.torrent.0": { $exists: false },
};

const hasDownloads = (doc: any): boolean =>
	!!(doc?.acquisition?.directconnect?.downloads?.length || doc?.acquisition?.torrent?.length);

/**
 * Remove a want. A record with an imported file or downloads keeps its data and only loses
 * the want; a pure placeholder is deleted. Series wants do not touch their issue wants.
 */
export const placeUnwant = async (model: any, want: Want): Promise<{ ok: true; state: string }> => {
	const existing = await model.findOne({ ...wantFilter(want), "acquisition.source.wanted": true }).lean();
	if (!existing) return { ok: true, state: "absent" };
	if (isOwned(existing) || hasDownloads(existing)) {
		await model.findOneAndUpdate(
			{ _id: existing._id },
			{ $set: { "acquisition.source.wanted": false }, $unset: { wanted: "" } },
			REINDEX
		);
		return { ok: true, state: "cleared" };
	}
	// findOneAndRemove, not findOneAndDelete: on mongoose 6 only it fires the hook that removes from the index.
	// Deleted only if still a placeholder; one filled or downloaded since the read is taken back instead.
	const removed = await model.findOneAndRemove({ _id: existing._id, ...PLACEHOLDER });
	return removed ? { ok: true, state: "removed" } : placeUnwant(model, want);
};

export const SEARCH_OUTCOMES = ["found", "none", "error"] as const;

/** Throws unless the outcome is one wanted.lastSearch accepts. */
export const validateOutcome = (outcome: unknown) => {
	if (!SEARCH_OUTCOMES.includes(outcome as any)) {
		throw new Error("outcome must be one of " + SEARCH_OUTCOMES.join("|"));
	}
};

export const MAX_CANDIDATES = 10;
/** A path segment that names a key, or is long enough to be one (hex 16+, base64-like 24+). */
const KEY_SEGMENT = /^(api_?key|passkey|authkey|rsskey|torrent_pass|token|key)$|^[0-9a-f]{16,}$|^[\w+=-]{24,}$/i;

/**
 * The part of a candidate link that is safe to store, by allowlist: a magnet keeps only
 * `xt` and `dn` (its `tr=` trackers can embed passkeys); an http(s) link keeps no query
 * and no login, and is dropped when a path segment looks like a key. Anything else, or a
 * dropped link, is null: acquisition re-resolves the candidate by its Prowlarr id.
 */
export const safeLink = (link: string): string | null => {
	if (/^magnet:\?/i.test(link)) {
		const all = new URLSearchParams(link.slice(link.indexOf("?") + 1));
		const kept = new URLSearchParams();
		for (const k of ["xt", "dn"]) {
			const v = all.get(k);
			if (v) kept.set(k, v);
		}
		return kept.has("xt") ? `magnet:?${kept}` : null;
	}
	let url: URL;
	let segments: string[];
	try {
		url = new URL(link);
		segments = url.pathname.split("/").map((p) => decodeURIComponent(p).replace(/\.\w{1,8}$/, ""));
	} catch {
		return null; // unparseable, or a malformed %-encoding: suspicious, dropped
	}
	if (!["http:", "https:"].includes(url.protocol)) return null;
	if (segments.some((p) => KEY_SEGMENT.test(p))) return null;
	return `${url.protocol}//${url.host}${url.pathname}`;
};
const str = (v: unknown) => (v == null || v === "" ? undefined : String(v));
/** A candidate id that is a URL (Prowlarr guids often are, and can embed keys) is reduced by safeLink. */
const safeId = (id?: string) => (id && /^[a-z][\w+.-]*:/i.test(id) ? safeLink(id) ?? undefined : id);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Whitelist the manual-pick list: at most 10, known fields only, links and URL ids reduced by safeLink. */
export const validateCandidates = (list: unknown = []) => {
	if (!Array.isArray(list)) throw new Error("candidates must be an array");
	return list.slice(0, MAX_CANDIDATES).map((c: any) => {
		if (!["dc++", "prowlarr"].includes(c?.source) || typeof c.title !== "string") {
			throw new Error("a candidate needs a source (dc++|prowlarr) and a title");
		}
		const link = str(c.link);
		return {
			source: c.source as string,
			title: c.title as string,
			size: num(c.size),
			seeders: num(c.seeders),
			score: num(c.score),
			id: safeId(str(c.id)),
			link: link && safeLink(link),
			searchInstanceId: str(c.searchInstanceId),
			tth: str(c.tth),
		};
	});
};

/**
 * Record the result of the last acquisition search on a wanted record (wanted.lastSearch),
 * replacing the previous one. Only a record that is still wanted is touched. Returns the
 * want's current download (null if none) so the caller never starts a second one.
 */
export const recordSearch = async (model: any, want: Want, outcome: string, candidates: unknown = [], at = new Date()) => {
	validateOutcome(outcome);
	const doc = await model.findOneAndUpdate(
		{ ...wantFilter(want), "acquisition.source.wanted": true },
		{ $set: { "wanted.lastSearch": { at, outcome, candidates: validateCandidates(candidates) } } },
		REINDEX
	);
	return { ok: true, matched: doc ? 1 : 0, download: doc?.wanted?.download ?? null };
};

export const DOWNLOAD_KINDS = ["dc++", "torrent"] as const;

/**
 * Throws unless the download is { kind: "dc++"|"torrent", id } with a non-empty id. The id is
 * stored and matched as a string: a DC++ bundle id as is, a torrent infoHash lowercased.
 */
export const validateDownload = (input: any) => {
	const { kind, id } = input ?? {};
	if (!DOWNLOAD_KINDS.includes(kind)) throw new Error("download.kind must be one of " + DOWNLOAD_KINDS.join("|"));
	if (str(id) === undefined) throw new Error("download.id is required");
	return { kind: kind as string, id: kind === "torrent" ? String(id).toLowerCase() : String(id) };
};

/** Link a started download to its want (wanted.download), so the import can find the want by bundle id or infoHash. */
export const recordDownload = async (model: any, want: Want, download: unknown, at = new Date()) => {
	const d = validateDownload(download);
	const doc = await model.findOneAndUpdate(
		{ ...wantFilter(want), "acquisition.source.wanted": true },
		{ $set: { "wanted.download": { ...d, at } } },
		REINDEX
	);
	return { ok: true, matched: doc ? 1 : 0 };
};

/** The stored candidate a manual pick names, or null. Throws when two stored candidates share that id (a URL id reduced by safeLink can collide). */
export const findCandidate = (doc: any, candidateId: unknown) => {
	const hits = (doc?.wanted?.lastSearch?.candidates ?? []).filter((c: any) => c.id != null && c.id === str(candidateId));
	if (hits.length > 1) throw new Error("candidateId is ambiguous: more than one stored candidate has it");
	return hits[0] ?? null;
};
