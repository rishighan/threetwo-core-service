import { expandSeries, planSeriesExpansion, seriesState, seriesStateFor, validateExpansion } from "../../utils/series.utils";
import { REINDEX, wantDoc, validateWant } from "../../utils/wanted.utils";

/** In-memory model for the filter shapes used here: dotted equality (null = missing), $or, $in, $type string. */
const memoryModel = (docs: any[]) => {
	const get = (d: any, path: string) => path.split(".").reduce((v, k) => v?.[k], d);
	const test = (v: any, cond: any): boolean =>
		cond && typeof cond === "object" && !Array.isArray(cond)
			? ("$in" in cond ? cond.$in.includes(v) : typeof v === cond.$type)
			: cond === null ? v == null : v === cond;
	const match = (d: any, f: any): boolean =>
		Object.entries(f).every(([k, c]: [string, any]) => (k === "$or" ? c.some((g: any) => match(d, g)) : test(get(d, k), c)));
	const create = jest.fn(async (doc: any) => docs.push(doc));
	// $set on a copy of the first match, so shared fixtures are never mutated.
	const findOneAndUpdate = jest.fn(async (f: any, u: any) => {
		const i = docs.findIndex((d) => match(d, f));
		if (i < 0) return null;
		docs[i] = structuredClone(docs[i]);
		for (const [path, v] of Object.entries(u.$set)) {
			const keys = path.split(".");
			const parent = keys.slice(0, -1).reduce((o, k) => (o[k] ??= {}), docs[i]);
			parent[keys[keys.length - 1]] = v;
		}
		return docs[i];
	});
	return {
		docs,
		create,
		findOneAndUpdate,
		findOne: (f: any) => ({ lean: async () => docs.find((d) => match(d, f)) ?? null }),
		find: (f: any) => ({ lean: async () => docs.filter((d) => match(d, f)) }),
	};
};

const volume = { id: 4050, name: "Saga", url: "u", image: "i" };
const seriesWant = { _id: "s1", ...wantDoc(validateWant({ source: "comicvine", kind: "series", volume })) };
const issues = [1, 2, 3].map((n) => ({ id: 100 + n, issueNumber: String(n), coverDate: `2012-0${n}-01` }));
const issueDoc = (id: number, extra: any = {}) => ({
	...wantDoc(validateWant({ source: "comicvine", kind: "issue", volume, issue: { id, issueNumber: "x" } })),
	...extra,
});
const owned = (id: number) => ({ sourcedMetadata: { comicvine: { id } }, rawFileDetails: { filePath: "/c/a.cbz" } });

describe("planSeriesExpansion", () => {
	it("creates a want per new issue with the series' volume, like markWanted", () => {
		const plan = planSeriesExpansion({ seriesWant, volumeIssues: issues, existing: [seriesWant] });
		expect(plan.create.map((w) => w.issue)).toEqual(issues.map((i) => ({ ...i })));
		expect(plan.create[0]).toMatchObject({ source: "comicvine", kind: "issue", volume });
		expect(plan).toMatchObject({ owned: 0, skipped: 0, deferred: 0 });
	});

	it("skips issues already wanted and owned (by source id or by an imported want)", () => {
		const existing = [seriesWant, issueDoc(101), owned(102), issueDoc(103, { rawFileDetails: { filePath: "/c/b.cbz" } })];
		expect(planSeriesExpansion({ seriesWant, volumeIssues: issues, existing })).toEqual({
			create: [], owned: 2, skipped: 1, deferred: 0,
		});
	});

	it("does not read the series record's own volume id as an issue id", () => {
		const s = { ...seriesWant, sourcedMetadata: { comicvine: { id: 101 } }, rawFileDetails: { filePath: "/c/v.cbz" } };
		expect(planSeriesExpansion({ seriesWant: s, volumeIssues: issues, existing: [s] }).create).toHaveLength(3);
	});

	it("caps creations per run, drops duplicates and invalid ids, keeps future issues", () => {
		const list = [...issues, issues[0], { id: "x" }, { id: 999, issueNumber: "99", coverDate: "2099-01-01" }];
		const plan = planSeriesExpansion({ seriesWant, volumeIssues: list, existing: [] }, 2);
		expect(plan.create.map((w) => w.issue?.id)).toEqual([101, 102]);
		expect(plan.deferred).toBe(2); // 103 and the 2099 issue
		expect(planSeriesExpansion({ seriesWant, volumeIssues: list, existing: [] }).create.map((w) => w.issue?.id)).toContain(999);
	});
});

describe("validateExpansion", () => {
	it("accepts a source, a volume id and an issue list", () => {
		const v = validateExpansion({ source: "comicvine", volume: { id: "4050" }, issues });
		expect(v.series).toMatchObject({ kind: "series", volume: { id: 4050 }, issue: null });
	});

	it.each([
		["bad source", { source: "x", volume: { id: 1 }, issues: [] }],
		["no volume id", { source: "comicvine", volume: {}, issues: [] }],
		["no issues", { source: "comicvine", volume: { id: 1 } }],
		["too many issues", { source: "comicvine", volume: { id: 1 }, issues: new Array(2001).fill({}) }],
	])("rejects %s", (_n, input) => {
		expect(() => validateExpansion(input)).toThrow();
	});
});

describe("expandSeries", () => {
	const input = validateExpansion({ source: "comicvine", volume: { id: 4050 }, issues });
	const canonical = jest.fn(() => ({ title: { value: "t" } }));

	it("creates the missing issue wants once: a second run creates nothing", async () => {
		const m = memoryModel([seriesWant, owned(102)]);
		expect(await expandSeries(m, input, canonical)).toEqual({
			ok: true, state: "expanded", created: 2, skipped: 0, owned: 1, deferred: 0,
		});
		expect(m.docs.filter((d) => d.wanted?.issue).map((d) => d.wanted.issue.id)).toEqual([101, 103]);
		expect(m.docs[0].wanted.volumeIssueIds).toEqual([101, 102, 103]);
		expect(m.findOneAndUpdate).toHaveBeenCalledWith({ _id: "s1" }, expect.anything(), REINDEX);
		expect(m.docs[2]).toMatchObject({
			acquisition: { source: { wanted: true } },
			canonicalMetadata: { title: { value: "t" }, format: { value: "issue", provenance: { source: "manual" }, userOverride: false } },
		});
		expect(await expandSeries(m, input, canonical)).toMatchObject({ created: 0, skipped: 2, owned: 1 });
		expect(m.create).toHaveBeenCalledTimes(2);
	});

	it("does not expand a series that is no longer wanted, or a record that is not a series", async () => {
		const unwanted = { ...seriesWant, acquisition: { source: { wanted: false } } };
		const notSeries = { ...seriesWant, canonicalMetadata: { format: { value: "issue" } } };
		for (const doc of [unwanted, notSeries]) {
			const m = memoryModel([doc]);
			expect(await expandSeries(m, input, canonical)).toMatchObject({ state: "not-wanted", created: 0 });
			expect(m.create).not.toHaveBeenCalled();
		}
	});

	it("counts a want placed by a concurrent run as skipped", async () => {
		const m = memoryModel([seriesWant]);
		m.create.mockRejectedValueOnce({ code: 11000 });
		expect(await expandSeries(m, input, canonical)).toMatchObject({ created: 2, skipped: 1 });
	});
});

describe("seriesState", () => {
	const wanted = (id: number, download: any = null) => ({ ...issueDoc(id), wanted: { ...issueDoc(id).wanted, download } });
	const byId = (d: any) => d.wanted?.issue?.id ?? d.sourcedMetadata?.comicvine?.id;
	const docs = [owned(1), wanted(2), wanted(3, { kind: "torrent", id: "h" }), wanted(4, { kind: "dc++", id: "1", error: "x" })];

	it("counts owned, downloading and missing issues; complete is unknown without the volume's issue ids", () => {
		expect(seriesState(docs, byId)).toEqual({
			total: 4, owned: 1, wanted: 3, downloading: 1, missing: 2, notWanted: 0, complete: null,
		});
	});

	it("with the volume's issue ids: issues with no record are notWanted, an owned record wins over a want", () => {
		const s = seriesState([...docs, owned(2)], byId, [1, 2, 3, 4, 5]);
		expect(s).toEqual({ total: 5, owned: 2, wanted: 2, downloading: 1, missing: 1, notWanted: 1, complete: false });
	});

	it("is complete only when the volume's issue ids are known and all are owned", () => {
		expect(seriesState([owned(1), owned(2)], byId, [1, 2]).complete).toBe(true);
		expect(seriesState([owned(1), owned(2)], byId).complete).toBeNull();
		expect(seriesState([], byId, []).complete).toBe(false);
	});
});

describe("seriesStateFor", () => {
	it("before an expansion: the volume's issue records only, complete unknown", async () => {
		const imported = issueDoc(102, { acquisition: { source: { wanted: false } }, rawFileDetails: { filePath: "/c/a.cbz" } });
		const other = wantDoc(validateWant({ source: "metron", kind: "issue", volume, issue: { id: 1 } }));
		const m = memoryModel([seriesWant, issueDoc(101), imported, other, owned(103)]);
		expect(await seriesStateFor(m, "comicvine", 4050)).toEqual({
			total: 2, owned: 1, wanted: 1, downloading: 0, missing: 1, notWanted: 0, complete: null,
		});
		expect(await seriesStateFor(m, "comicvine", 1)).toMatchObject({ total: 0, complete: null });
	});

	it("after an expansion: counts plain imports already owned and issues deferred by the cap", async () => {
		const m = memoryModel([seriesWant, owned(102)]);
		const input = validateExpansion({ source: "comicvine", volume: { id: 4050 }, issues });
		await expandSeries(m, input, () => ({}), 1);
		expect(await seriesStateFor(m, "comicvine", 4050)).toEqual({
			total: 3, owned: 1, wanted: 1, downloading: 0, missing: 1, notWanted: 1, complete: false,
		});
	});

	it("is complete once every issue of the volume is owned, imported or plain", async () => {
		const m = memoryModel([seriesWant, owned(101), owned(102), issueDoc(103, { rawFileDetails: { filePath: "/c/c.cbz" } })]);
		await expandSeries(m, validateExpansion({ source: "comicvine", volume: { id: 4050 }, issues }), () => ({}));
		expect(await seriesStateFor(m, "comicvine", 4050)).toMatchObject({ total: 3, owned: 3, complete: true });
	});
});
