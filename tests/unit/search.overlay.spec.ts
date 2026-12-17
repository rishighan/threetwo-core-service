import { overlayHits, overlayQuery, searchWithOverlay, validateSearch } from "../../utils/search.overlay";

const issue = (id: number, vol = 4050, extra: any = {}): any => ({ source: "comicvine", kind: "issue", ids: { comicvine: id }, title: "t", volume: { id: vol, name: "Saga" }, ...extra });
const series = (id: number): any => ({ source: "comicvine", kind: "series", ids: { comicvine: id }, title: "Saga" });
const ownedDoc = (id: number) => ({ sourcedMetadata: { comicvine: { id } }, rawFileDetails: { filePath: "/a.cbz" } });
const wantDoc = (vol: number, iss?: number) => ({
	wanted: { source: "comicvine", volume: { id: vol }, issue: iss ? { id: iss } : null },
	acquisition: { source: { wanted: true } },
});
const flags = (hits: any[], found: any[]) => overlayHits(hits, found).map((h) => [h.owned, h.wanted]);

describe("overlayHits", () => {
	it("owned, wanted, neither", () => {
		expect(flags([issue(1), issue(2), issue(3)], [ownedDoc(1), wantDoc(4050, 2)])).toEqual([[true, false], [false, true], [false, false]]);
	});
	it("an imported record without a file is not owned", () => {
		expect(flags([issue(1)], [{ sourcedMetadata: { comicvine: { id: 1 } } }])).toEqual([[false, false]]);
	});
	it("a series is wanted by a series want, never owned", () => {
		expect(flags([series(4050)], [wantDoc(4050), ownedDoc(4050)])).toEqual([[false, true]]);
		expect(flags([series(4050)], [wantDoc(4050, 9)])).toEqual([[false, false]]);
	});
	it("a trade hit follows the issue rules", () => {
		expect(flags([issue(5, 4050, { format: "trade" })], [ownedDoc(5)])).toEqual([[true, false]]);
	});
	it("a source id mismatch is not a match", () => {
		const doc = { sourcedMetadata: { metron: { id: 1 } }, rawFileDetails: { filePath: "/a" } };
		expect(flags([issue(1)], [doc])).toEqual([[false, false]]);
	});
	it("an unflagged want doc does not count; empty input is empty", () => {
		expect(flags([issue(2)], [{ ...wantDoc(4050, 2), acquisition: { source: { wanted: false } } }])).toEqual([[false, false]]);
		expect(overlayHits([], [])).toEqual([]);
	});
	it("a merged hit is owned through any of its ids", () => {
		const merged = issue(1, 4050, { ids: { comicvine: 1, metron: 77 } });
		expect(overlayHits([merged], [{ sourcedMetadata: { metron: { id: 77 } }, rawFileDetails: { filePath: "/a" } }])[0].owned).toBe(true);
	});
});

describe("overlayQuery", () => {
	it("builds ONE $or for many hits", () => {
		const q: any = overlayQuery([issue(1), issue(2), series(9)]);
		expect(Object.keys(q)).toEqual(["$or"]);
		expect(q.$or).toContainEqual({ "sourcedMetadata.comicvine.id": 1, "rawFileDetails.filePath": { $type: "string" } });
		expect(q.$or).toContainEqual({ "wanted.source": "comicvine", "wanted.volume.id": 4050, "wanted.issue.id": 2 });
		expect(q.$or).toContainEqual({ "wanted.source": "comicvine", "wanted.volume.id": 9, "wanted.issue.id": null });
		expect(q.$or).toHaveLength(5); // a series has no owned filter
	});
	it("is null for no hits and skips the want of an issue hit without a volume", () => {
		expect(overlayQuery([])).toBeNull();
		expect((overlayQuery([issue(1, 0, { volume: undefined })]) as any).$or).toHaveLength(1);
	});
});

describe("validateSearch", () => {
	it("caps and cleans", () => {
		expect(validateSearch({ q: " Saga ", limit: 9999, page: 999, sources: ["metron", "x", "metron"] })).toEqual({ q: "Saga", kind: "all", sources: ["metron"], limit: 50, page: 50 });
	});
	it("rejects empty, long and bad kind", () => {
		expect(() => validateSearch({ q: " " })).toThrow();
		expect(() => validateSearch({ q: "a".repeat(201) })).toThrow();
		expect(() => validateSearch({ q: "a", kind: "arc" })).toThrow();
	});
});

describe("searchWithOverlay", () => {
	const model = (found: any[] | Error) => {
		const find = jest.fn(() => ({ select: () => ({ lean: () => (found instanceof Error ? Promise.reject(found) : Promise.resolve(found)) }) }));
		return { find };
	};
	it("calls search.query once, overlays with one find, lists status", async () => {
		const broker = { call: jest.fn().mockResolvedValue({ hits: [issue(1), issue(2)], status: { comicvine: "ok", metron: "timeout" } }) };
		const m = model([ownedDoc(1)]);
		const out = await searchWithOverlay(broker, m, { q: "saga", limit: 5 });
		expect(broker.call).toHaveBeenCalledWith("search.query", { q: "saga", kind: "all", sources: undefined, limit: 5, page: 1 });
		expect(m.find).toHaveBeenCalledTimes(1);
		expect(out.hits.map((h: any) => h.owned)).toEqual([true, false]);
		expect(out.status).toEqual([{ source: "comicvine", state: "ok" }, { source: "metron", state: "timeout" }]);
	});
	it("a failed metadata call gives no hits and error status without the error text", async () => {
		const broker = { call: jest.fn().mockRejectedValue(new Error("key=SECRET")) };
		const m = model([]);
		const out = await searchWithOverlay(broker, m, { q: "saga" });
		expect(out).toEqual({ hits: [], status: [{ source: "comicvine", state: "error" }, { source: "metron", state: "error" }, { source: "gcd", state: "error" }] });
		expect(m.find).not.toHaveBeenCalled();
	});
	it("a failed overlay lookup still returns the hits", async () => {
		const broker = { call: jest.fn().mockResolvedValue({ hits: [issue(1)], status: { comicvine: "ok" } }) };
		const out = await searchWithOverlay(broker, model(new Error("db")), { q: "saga" });
		expect(out.hits).toHaveLength(1);
		expect(out.hits[0]).toMatchObject({ owned: false, wanted: false });
	});
	it("rejects bad input before calling the broker", async () => {
		const broker = { call: jest.fn() };
		await expect(searchWithOverlay(broker, model([]), { q: "" })).rejects.toThrow();
		expect(broker.call).not.toHaveBeenCalled();
	});
});
