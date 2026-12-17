/**
 * Pure planning for migrations/wanted-split.ts: records in, a plan out. Nothing here
 * touches Mongo. The plan is applied in order insert, update, delete, so a crash
 * part-way leaves data that the next run finishes (inserts dedupe against existing wants).
 */
import { buildCanonicalMetadata, ResolutionPreferences } from "./metadata.resolution.utils";
import { isOwned, validateWant, wantDoc, wantedKey, wantSourcedMetadata } from "./wanted.utils";

export type Update = { filter: { _id: any }; set?: Record<string, any>; unset?: Record<string, ""> };
export type Plan = { insert: any[]; update: Update[]; delete: any[] };

const emptyPlan = (): Plan => ({ insert: [], update: [], delete: [] });

/** Old Search wants: one doc per volume, never flagged (only markWanted sets the flag). */
export const LEGACY_VOLUME_FILTER = {
	"wanted.volume.id": { $ne: null },
	"acquisition.source.wanted": { $ne: true },
};
/** Everything the planner needs to see: legacy volume docs and every flagged want. */
export const CANDIDATES_FILTER = { $or: [LEGACY_VOLUME_FILTER, { "acquisition.source.wanted": true }] };

/**
 * Removed after the unique indexes are verified (--apply only), from every doc that is
 * no longer a legacy volume doc. Skipped and kept legacy docs keep them (else a later
 * run would see an empty want and delete it).
 */
export const LEGACY_FIELDS = { "wanted.issues": "", "wanted.markEntireVolumeWanted": "" } as const;
export const LEGACY_CLEANUP_FILTER = {
	$or: Object.keys(LEGACY_FIELDS).map((path) => ({ [path]: { $exists: true } })),
	$nor: [LEGACY_VOLUME_FILTER],
};

/** Legacy wants were picked as issues by the user on the Search page. */
export const ISSUE_FORMAT = { value: "issue", provenance: { source: "manual" }, userOverride: false };

/** Number, or null for missing / non-numeric ids ("" is missing, not 0). */
export const toId = (v: any): number | null =>
	v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v);

export const isLegacyVolume = (doc: any) =>
	doc?.wanted?.volume?.id != null && doc?.acquisition?.source?.wanted !== true;

/** A record holding a file or a download is never deleted. */
export const mustKeep = (doc: any) =>
	isOwned(doc) ||
	doc?.acquisition?.directconnect?.downloads?.length > 0 ||
	doc?.acquisition?.torrent?.length > 0;

/** A legacy issue entry in ComicVine's field names, so buildCanonicalMetadata reads it like a search hit. */
export const legacyIssueRaw = (entry: any, volume: any) => ({
	id: entry.id,
	api_detail_url: entry.url,
	image: entry.image,
	cover_date: entry.coverDate,
	issue_number: entry.issueNumber,
	volumeInformation: { id: volume.id, name: volume.name, start_year: volume.start_year, publisher: volume.publisher },
});

/** The want doc markWanted would create for this input (canonical built from the raw). */
const buildWant = (input: any, prefs: ResolutionPreferences) => {
	const want = validateWant(input);
	return wantDoc(want, buildCanonicalMetadata(wantSourcedMetadata(want), prefs));
};

/**
 * One legacy volume doc -> one series want (if the whole volume was wanted) plus one
 * issue want per listed issue; the old doc is deleted. Docs that must be kept (file or
 * download) and docs with unusable ids are left untouched (empty plan): planMigration
 * reports them for the owner.
 */
export const splitWantedVolume = (doc: any, prefs: ResolutionPreferences): Plan => {
	const plan = emptyPlan();
	if (!isLegacyVolume(doc) || mustKeep(doc)) return plan;
	const { source, volume, issues, markEntireVolumeWanted } = doc.wanted;
	const src = source ?? "comicvine"; // the old Search page only wrote ComicVine wants
	const vol = { ...volume, id: toId(volume.id) };
	const volumeData = { ...doc.sourcedMetadata?.[src], ...vol }; // the old doc's sourced data describes the volume
	const listed = (issues ?? []).map((i: any) => ({ ...i, id: toId(i?.id) }));
	if (vol.id == null || listed.some((i: any) => i.id == null)) return plan;
	try {
		if (markEntireVolumeWanted) {
			plan.insert.push(buildWant({ source: src, kind: "series", volume: vol, raw: doc.sourcedMetadata?.[src] }, prefs));
		}
		for (const issue of listed) {
			const w = buildWant({ source: src, kind: "issue", volume: vol, issue, raw: legacyIssueRaw(issue, volumeData) }, prefs);
			w.canonicalMetadata.format ??= ISSUE_FORMAT;
			plan.insert.push(w);
		}
	} catch {
		return emptyPlan(); // e.g. an unknown source: leave the doc for the owner
	}
	plan.delete.push(doc._id);
	return plan;
};

const LOCG_COMIC_ID = /\/comic\/(\d+)/;
/** LoCG comic id from `/comic/<id>/<slug>[?variant=..]`: variants share their issue's id. */
export const locgIdFromUrl = (url: any): string | null =>
	typeof url === "string" ? url.match(LOCG_COMIC_ID)?.[1] ?? null : null;

/** Pull-list "Want" rows: flagged, but no wanted.* and no dedupe id. */
export const isPullListRow = (doc: any) =>
	doc?.acquisition?.source?.wanted === true && !isOwned(doc) && !doc?.wanted?.source && doc?.wanted?.volume?.id == null &&
	!doc?.sourcedMetadata?.locg?.id;

/**
 * A pull-list row becomes a want shaped like markWanted's (source locg, locg.id, no
 * volume). isImported was wrongly true: it means "a file was imported", and this row
 * has none. Returns null for rows that are not pull-list rows or have no LoCG URL.
 */
export const convertLocgPullListRow = (doc: any): Update | null => {
	const locgId = isPullListRow(doc) ? locgIdFromUrl(doc.sourcedMetadata?.locg?.url) : null;
	if (!locgId) return null;
	const issueNumber = doc.sourcedMetadata.locg.name?.match(/#\s*(\S+)/)?.[1];
	const want = validateWant({ source: "locg", kind: "issue", locgId, issue: { id: locgId, issueNumber } });
	return {
		filter: { _id: doc._id },
		set: {
			wanted: wantDoc(want).wanted,
			"sourcedMetadata.locg.id": locgId,
			"canonicalMetadata.format": ISSUE_FORMAT,
			"importStatus.isImported": false,
		},
	};
};

/** Kept (file or download) first, then saved before planned, then oldest (createdAt, then ObjectId order). */
const rank = (d: any) => [
	mustKeep(d) ? 0 : 1,
	d._id == null ? 1 : 0,
	d.createdAt ? new Date(d.createdAt).getTime() : 0,
	String(d._id ?? ""),
];
const byRank = (a: any, b: any) => {
	const [x, y] = [rank(a), rank(b)];
	const i = x.findIndex((v, k) => v !== y[k]);
	return i < 0 ? 0 : x[i] < y[i] ? -1 : 1;
};

/**
 * Collapse wants sharing a wantedKey: keep the first by rank, drop the rest. Nothing is
 * merged. Docs with a file or a download are never dropped. Docs with no key are ignored.
 */
export const dedupe = (docs: any[]) => {
	const groups = new Map<string, any[]>();
	for (const d of docs) {
		const key = wantedKey(d);
		if (key) groups.set(key, [...(groups.get(key) ?? []), d]);
	}
	const dups = [...groups.values()].filter((g) => g.length > 1);
	const drop = dups.flatMap((g) => [...g].sort(byRank).slice(1)).filter((d) => !mustKeep(d));
	const conflicts = dups.filter((g) => g.filter((d) => !drop.includes(d)).length > 1).length;
	return { drop, duplicateGroups: dups.length, conflicts };
};

/** Apply a dotted-path $set to a plain object without mutating it. */
const setPath = (o: any, [k, ...rest]: string[], v: any): any =>
	rest.length ? { ...o, [k]: setPath(o?.[k] ?? {}, rest, v) } : { ...o, [k]: v };
export const applySet = (doc: any, set: Record<string, any> = {}) =>
	Object.entries(set).reduce((d, [path, v]) => setPath(d, path.split("."), v), doc);

/** The Mongo update document for one plan update. */
export const toUpdateDoc = (u: Update) => ({
	...(u.set ? { $set: u.set } : {}),
	...(u.unset ? { $unset: u.unset } : {}),
});

type IndexSpec = { keys: object; options: { unique: boolean; partialFilterExpression: object } };
/** True when listIndexes output holds this unique index with the same keys and partial filter. */
export const hasIndex = (indexes: any[], spec: IndexSpec) =>
	indexes.some(
		(i) =>
			i.unique === true &&
			JSON.stringify(i.key) === JSON.stringify(spec.keys) &&
			JSON.stringify(i.partialFilterExpression) === JSON.stringify(spec.options.partialFilterExpression),
	);

/** split, convert, then dedupe the result (existing wants plus planned inserts). */
export const planMigration = (docs: any[], prefs: ResolutionPreferences) => {
	const splits = docs.map((d) => splitWantedVolume(d, prefs));
	const conversions = docs.map(convertLocgPullListRow).filter(Boolean) as Update[];
	const converted = new Map(conversions.map((u) => [String(u.filter._id), u.set]));
	const removed = new Set(splits.flatMap((p) => p.delete).map(String));
	const existing = docs
		.filter((d) => d.acquisition?.source?.wanted === true && !removed.has(String(d._id)))
		.map((d) => applySet(d, converted.get(String(d._id))));
	const inserts = splits.flatMap((p) => p.insert);
	const { drop, duplicateGroups, conflicts } = dedupe([...existing, ...inserts]);
	const dropSaved = drop.filter((d) => d._id != null);
	const dropIds = new Set(dropSaved.map((d) => String(d._id)));
	const plan: Plan = {
		insert: inserts.filter((d) => !drop.includes(d)),
		update: conversions.filter((u) => !dropIds.has(String(u.filter._id))),
		delete: [...splits.flatMap((p) => p.delete), ...dropSaved.map((d) => d._id)],
	};
	const kept = docs.filter((d) => isLegacyVolume(d) && mustKeep(d)).map((d) => d._id);
	const skipped = docs
		.filter((d, i) => (isLegacyVolume(d) && !mustKeep(d) && !splits[i].delete.length) ||
			(isPullListRow(d) && !converted.has(String(d._id))))
		.map((d) => d._id);
	return { plan, kept, skipped, duplicateGroups, conflicts, duplicatesRemoved: drop.length };
};

/** Counts and a few ids/keys for the console: never document bodies. */
export const summarize = (result: ReturnType<typeof planMigration>, sample = 5) => {
	const { plan, kept, skipped, duplicateGroups, conflicts, duplicatesRemoved } = result;
	const ids = (xs: any[]) => xs.slice(0, sample).map(String).join(", ") || "-";
	return [
		`insert: ${plan.insert.length} (keys: ${ids(plan.insert.map(wantedKey))})`,
		`update: ${plan.update.length} (ids: ${ids(plan.update.map((u) => u.filter._id))})`,
		`delete: ${plan.delete.length} (ids: ${ids(plan.delete)})`,
		`duplicates: ${duplicateGroups} groups, ${duplicatesRemoved} removed`,
		`skipped (left untouched, check by hand): ${skipped.length} (ids: ${ids(skipped)})`,
		`kept, wants not recreated (file or download; check by hand): ${kept.length} (ids: ${ids(kept)})`,
		...(conflicts ? [`WARNING: ${conflicts} duplicate groups kept (unique index will fail)`] : []),
	];
};
