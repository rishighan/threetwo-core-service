import { escapeRegExp, flatten, pick } from "lodash";

/** Case-insensitive "contains" RegExp for user text, regex syntax escaped. */
export const containsInsensitive = (text: string): RegExp =>
	new RegExp(escapeRegExp(String(text)), "i");

/** Filter keys clients may use in getComicBooks predicates (values: scalars only). */
export const PREDICATE_KEYS = ["importStatus.isRawFileMissing", "acquisition.source.wanted"];

/**
 * Validates a client getComicBooks predicate (object or JSON string). Only
 * PREDICATE_KEYS with scalar values pass, so no Mongo operators ($where,
 * $function, $regex, ...) can reach the query.
 */
export const safePredicate = (predicate: unknown = {}): Record<string, unknown> => {
	const parsed = typeof predicate === "string" ? JSON.parse(predicate) : predicate ?? {};
	if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid predicate");
	for (const [key, value] of Object.entries(parsed)) {
		if (!PREDICATE_KEYS.includes(key)) throw new Error(`Unsupported predicate key: ${key}`);
		if (value !== null && typeof value === "object") throw new Error(`Unsupported predicate value for ${key}`);
	}
	return parsed;
};

export const MAX_PAGE_LIMIT = 1000;

/** mongoose-paginate options a client may set; limit capped, no populate/select/pagination:false. */
export const safePaginationOptions = (options: unknown = {}): Record<string, unknown> => {
	const out: Record<string, any> = pick(options ?? {}, ["page", "limit", "offset", "sort", "lean", "leanWithId"]);
	if (out.limit !== undefined) out.limit = Math.min(Math.max(Math.trunc(Number(out.limit)) || 1, 1), MAX_PAGE_LIMIT);
	return out;
};

export const COMICS_INDEX = "comics";
export const MAX_SEARCH_SIZE = 100;
const ES_WINDOW = 10000;

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
	const n = Math.trunc(Number(value));
	return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

/** ES from/size from client pagination: integers, size capped, from+size inside the result window. */
export const esPage = (pagination: any = {}): { from: number; size: number } => {
	const size = clampInt(pagination?.size, 10, 0, MAX_SEARCH_SIZE);
	return { size, from: clampInt(pagination?.from, 0, 0, ES_WINDOW - size) };
};

/**
 * msearch NDJSON body from [header, body] pairs. The header is fixed server-side
 * (comics index) and only each body's `query` is kept.
 */
export const msearchBody = (pairs: unknown[]): string =>
	flatten(pairs)
		.filter((_, i) => i % 2 === 1)
		.map((body: any) =>
			`${JSON.stringify({ index: COMICS_INDEX, search_type: "dfs_query_then_fetch" })}\n${JSON.stringify({ query: body?.query })}\n`
		)
		.join("");

export const WANTED_FLAG = "acquisition.source.wanted";
export const DEFAULT_WANTED_LIMIT = 100;
export const MAX_WANTED_LIMIT = 500;

const toInt = (v: unknown, fallback: number, min: number) => {
	const n = Math.trunc(Number(v));
	return Number.isFinite(n) ? Math.max(n, min) : fallback;
};

/** Mongo filter and paging for wanted records. Accepts skip, or page (1-based) like the autodownload caller. */
export const wantedQuery = ({ skip, page, limit }: { skip?: unknown; page?: unknown; limit?: unknown } = {}) => {
	const lim = Math.min(toInt(limit, DEFAULT_WANTED_LIMIT, 1), MAX_WANTED_LIMIT);
	const offset = skip !== undefined ? toInt(skip, 0, 0) : (toInt(page, 1, 1) - 1) * lim;
	return { filter: { [WANTED_FLAG]: true }, skip: offset, limit: lim };
};

/** Elasticsearch query for wanted records: the single flag. */
export const wantedEsQuery = () => ({ term: { [WANTED_FLAG]: true } });

/** Mongo filter for the library: every record except a want with no imported file (it lives on the Wanted page). */
export const libraryFilter = () => ({
	$nor: [{ [WANTED_FLAG]: true, "rawFileDetails.filePath": { $not: { $type: "string" } } }],
});

/** Elasticsearch counterpart of libraryFilter: `query` without the wants that have no file. */
export const libraryEsQuery = (query: object) => ({
	bool: {
		must: query,
		must_not: { bool: { filter: wantedEsQuery(), must_not: { exists: { field: "rawFileDetails.filePath" } } } },
	},
});
