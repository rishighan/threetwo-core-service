import {
	containsInsensitive,
	esPage,
	libraryEsQuery,
	libraryFilter,
	MAX_PAGE_LIMIT,
	MAX_SEARCH_SIZE,
	msearchBody,
	safePaginationOptions,
	safePredicate,
	wantedEsQuery,
	wantedQuery,
} from "../../utils/query.utils";
import sift from "sift"; // mongoose's own query matcher

describe("containsInsensitive", () => {
	it("treats regex syntax as literal text", () => {
		const re = containsInsensitive("Batman (1940) .*");
		expect(re.test("batman (1940) .* #1")).toBe(true);
		expect(re.test("Batman 1940 anything")).toBe(false);
	});

	it("does not throw on an unbalanced pattern", () => {
		expect(() => containsInsensitive("(")).not.toThrow();
		expect(containsInsensitive("(").test("a ( b")).toBe(true);
	});
});

describe("safePredicate", () => {
	it("accepts the frontend predicates (object or JSON string)", () => {
		expect(safePredicate({})).toEqual({});
		expect(safePredicate(undefined)).toEqual({});
		expect(safePredicate({ "importStatus.isRawFileMissing": true })).toEqual({
			"importStatus.isRawFileMissing": true,
		});
		expect(safePredicate('{"acquisition.source.wanted": true}')).toEqual({
			"acquisition.source.wanted": true,
		});
	});

	it.each([
		[{ $where: "sleep(1000)" }],
		[{ $expr: { $function: {} } }],
		[{ "rawFileDetails.name": "x" }],
		[{ "importStatus.isRawFileMissing": { $ne: false } }],
		[{ "acquisition.source.wanted": { $regex: ".*" } }],
		['{"$where": "1"}'],
		[[]],
	])("rejects %j", (predicate) => {
		expect(() => safePredicate(predicate)).toThrow();
	});
});

describe("safePaginationOptions", () => {
	it("keeps paging fields and caps limit", () => {
		expect(safePaginationOptions({ page: 2, limit: 25, sort: '{"updatedAt": -1}' })).toEqual({
			page: 2,
			limit: 25,
			sort: '{"updatedAt": -1}',
		});
		expect(safePaginationOptions({ limit: 10 ** 9 }).limit).toBe(MAX_PAGE_LIMIT);
		expect(safePaginationOptions({ limit: -5 }).limit).toBe(1);
	});

	it("drops populate, select and pagination:false", () => {
		expect(
			safePaginationOptions({ populate: "x", select: "+secret", pagination: false, page: 1 })
		).toEqual({ page: 1 });
		expect(safePaginationOptions(undefined)).toEqual({});
	});
});

describe("esPage", () => {
	it("returns only from/size, so an index field cannot pass through", () => {
		expect(esPage({ size: 25, from: 50, index: "*" } as any)).toEqual({ size: 25, from: 50 });
	});

	it("caps size and keeps from+size inside the 10000 window", () => {
		expect(esPage({ size: 10 ** 6 }).size).toBe(MAX_SEARCH_SIZE);
		const p = esPage({ size: 25, from: 10 ** 6 });
		expect(p.from + p.size).toBe(10000);
		expect(esPage({ size: "x", from: -3 })).toEqual({ size: 10, from: 0 });
		expect(esPage(undefined)).toEqual({ size: 10, from: 0 });
	});
});

describe("msearchBody", () => {
	it("fixes the header to the comics index and keeps only the query", () => {
		const body = msearchBody([
			[{ index: ".security*" }, { query: { match_all: {} }, script_fields: { x: {} }, size: 10000 }],
		]);
		const lines = body.trim().split("\n").map((l) => JSON.parse(l));
		expect(lines).toEqual([
			{ index: "comics", search_type: "dfs_query_then_fetch" },
			{ query: { match_all: {} } },
		]);
		expect(body.endsWith("\n")).toBe(true);
	});

	it("handles several pairs", () => {
		const body = msearchBody([
			[{ index: "comics" }, { query: { term: { a: 1 } } }],
			[{ index: "comics" }, { query: { term: { b: 2 } } }],
		]);
		expect(body.trim().split("\n")).toHaveLength(4);
	});
});

describe("wantedQuery", () => {
	it("filters on the single flag with default paging", () => {
		expect(wantedQuery()).toEqual({ filter: { "acquisition.source.wanted": true }, skip: 0, limit: 100 });
	});
	it("uses skip when given", () => {
		expect(wantedQuery({ skip: 40, limit: 20 })).toMatchObject({ skip: 40, limit: 20 });
	});
	it("turns page (1-based, as autodownload sends) into skip, so pages advance", () => {
		expect(wantedQuery({ page: 1, limit: 100 }).skip).toBe(0);
		expect(wantedQuery({ page: 3, limit: 100 }).skip).toBe(200);
	});
	it("caps limit and rejects junk", () => {
		expect(wantedQuery({ limit: 99999 }).limit).toBe(500);
		expect(wantedQuery({ limit: -5 }).limit).toBe(1);
		expect(wantedQuery({ skip: -1, limit: "x" })).toMatchObject({ skip: 0, limit: 100 });
		expect(wantedQuery({ page: 0 }).skip).toBe(0);
	});
});

describe("wantedEsQuery", () => {
	it("is a term on the flag", () => {
		expect(wantedEsQuery()).toEqual({ term: { "acquisition.source.wanted": true } });
	});
});

describe("libraryFilter", () => {
	const wanted = { acquisition: { source: { wanted: true } } };
	it("drops a want with no file and keeps everything else", () => {
		const docs = [wanted, { ...wanted, rawFileDetails: { filePath: "/c/a.cbz" } }, { rawFileDetails: { filePath: "/c/b.cbz" } }, {}];
		expect(docs.map(sift(libraryFilter() as any))).toEqual([false, true, true, true]);
	});
});

describe("libraryEsQuery", () => {
	it("keeps the query and excludes a want with no file", () => {
		expect(libraryEsQuery({ match_all: {} })).toEqual({
			bool: {
				must: { match_all: {} },
				must_not: {
					bool: {
						filter: { term: { "acquisition.source.wanted": true } },
						must_not: { exists: { field: "rawFileDetails.filePath" } },
					},
				},
			},
		});
	});
});
