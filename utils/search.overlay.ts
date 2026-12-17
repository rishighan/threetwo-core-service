import { ownedFilter, wantFilter, wantedKey } from "./wanted.utils";

export const SEARCH_SOURCES = ["comicvine", "metron", "gcd"] as const;
const KINDS = ["all", "issue", "trade", "series"];
export const MAX_QUERY = 200;
export const MAX_LIMIT = 50;
export const MAX_PAGE = 50;

/** A hit as the metadata service returns it (see search.query). */
export interface SearchHit {
	source: string;
	kind: "issue" | "series";
	ids: Record<string, number>;
	volume?: { id: number; name: string };
	[k: string]: any;
}

/** Clean, capped input for search.query; throws on an unusable query. */
export const validateSearch = (a: any) => {
	const q = String(a?.q ?? "").trim();
	if (!q || q.length > MAX_QUERY) throw new Error(`q must be 1-${MAX_QUERY} characters`);
	if (a.kind != null && !KINDS.includes(a.kind)) throw new Error("kind must be one of " + KINDS.join("|"));
	const sources = a.sources?.filter((s: string) => (SEARCH_SOURCES as readonly string[]).includes(s));
	return {
		q,
		kind: a.kind ?? "all",
		sources: sources?.length ? [...new Set<string>(sources)] : undefined,
		limit: Math.min(Math.max(Math.floor(a.limit ?? 20), 1), MAX_LIMIT),
		page: Math.min(Math.max(Math.floor(a.page ?? 1), 1), MAX_PAGE),
	};
};

// The want identity of a hit, in the shape wantFilter/ownedFilter read.
const asWant = (hit: SearchHit, source: string) => ({
	source,
	kind: hit.kind,
	volume: hit.kind === "series" ? { id: hit.ids[source] } : hit.volume && { id: hit.volume.id },
	issue: hit.kind === "series" ? null : { id: hit.ids[source] },
}) as any;

/** Every want and owned filter for the hits: ONE $or for the whole page, null when there is nothing to look up. */
export const overlayQuery = (hits: SearchHit[]) => {
	const filters = hits.flatMap((h) => {
		const wants = Object.keys(h.ids).map((s) => asWant(h, s));
		const wanted = wants.find((w) => w.source === h.source && w.volume?.id != null);
		return [...wants.map(ownedFilter), wanted && wantFilter(wanted)].filter(Boolean);
	});
	return filters.length ? { $or: filters } : null;
};

/** Adds owned/wanted to each hit from the comics overlayQuery found. A series is never owned. */
export const overlayHits = (hits: SearchHit[], found: any[]) => {
	const owned = new Set(
		found.filter((d) => d.rawFileDetails?.filePath).flatMap((d) =>
			Object.entries(d.sourcedMetadata ?? {}).map(([s, m]: any) => `${s}:${m?.id}`)),
	);
	const wanted = new Set(found.filter((d) => d.acquisition?.source?.wanted).map(wantedKey));
	return hits.map((h) => {
		const w = asWant(h, h.source);
		return {
			...h,
			owned: h.kind === "issue" && Object.entries(h.ids).some(([s, id]) => owned.has(`${s}:${id}`)),
			wanted: w.volume?.id != null && wanted.has(`${h.source}:${w.volume.id}:${w.issue?.id ?? ""}`),
		};
	});
};

/** search.query result for a whole-call failure: no hits, every asked source in error. */
const failed = (sources: readonly string[]) => ({
	hits: [] as SearchHit[],
	status: Object.fromEntries(sources.map((s) => [s, "error"])),
});

/** Resolver body: metadata fan-out, one overlay lookup, status as a list. No raw error text leaves. */
export const searchWithOverlay = async (broker: any, model: any, args: any) => {
	const params = validateSearch(args);
	const { hits, status } = await broker.call("search.query", params).catch(() => failed(params.sources ?? SEARCH_SOURCES));
	const query = overlayQuery(hits);
	const found = query ? await model.find(query).select("wanted acquisition.source sourcedMetadata rawFileDetails.filePath").lean().catch(() => []) : [];
	return {
		hits: overlayHits(hits, found),
		status: Object.entries(status).map(([source, state]) => ({ source, state })),
	};
};
