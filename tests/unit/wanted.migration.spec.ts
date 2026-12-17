// The real model needs utils/search.utils, which only exists in the owner's WIP.
jest.mock("../../models/comic.model", () => ({
	MetadataSource: { COMICVINE: "comicvine", METRON: "metron", GRAND_COMICS_DATABASE: "gcd", LOCG: "locg", COMICINFO_XML: "comicinfo" },
}));
import {
	applySet, convertLocgPullListRow, dedupe, hasIndex, ISSUE_FORMAT, isLegacyVolume, isPullListRow,
	LEGACY_CLEANUP_FILTER, LEGACY_FIELDS, LEGACY_VOLUME_FILTER, locgIdFromUrl, mustKeep, planMigration as plan2,
	splitWantedVolume as split2, summarize, toId, toUpdateDoc,
} from "../../utils/wanted.migration.utils";
import { LOCG_WANT_UNIQUE_INDEX, WANTED_UNIQUE_INDEX, wantedKey } from "../../utils/wanted.utils";

const prefs: any = {
	sourcePriorities: ["comicvine", "metron", "gcd", "locg", "comicinfo"].map((source, i) => ({ source, priority: i + 1, enabled: true })),
	conflictResolution: "priority",
	minConfidenceThreshold: 0,
	preferRecent: false,
};
const splitWantedVolume = (doc: any) => split2(doc, prefs);
const planMigration = (docs: any[]) => plan2(docs, prefs);

const legacy = (wanted: any, extra: any = {}) => ({
	_id: "L1",
	wanted: { source: "comicvine", volume: { id: 4050, name: "Saga", url: "u", image: [] }, ...wanted },
	sourcedMetadata: { comicvine: { id: 4050, name: "Saga", start_year: "2012", publisher: { name: "Image" } } },
	acquisition: { source: { wanted: false } },
	...extra,
});
const issue = (id: any, issueNumber = String(id)) => ({ id, issueNumber, coverDate: "2012-03-01", url: "x", image: [] });
const pullRow = (extra: any = {}) => ({
	_id: "P1",
	createdAt: "2026-01-01",
	acquisition: { source: { wanted: true, name: "locg" } },
	importStatus: { isImported: true, tagged: false },
	rawFileDetails: { name: "" },
	sourcedMetadata: { locg: { name: "Saga #61", url: "https://leagueofcomicgeeks.com/comic/9912345/saga-61?variant=7" } },
	...extra,
});
const keys = (docs: any[]) => docs.map(wantedKey);

describe("toId", () => {
	it("coerces numeric strings, rejects missing and non-numeric", () => {
		expect(toId("12")).toBe(12);
		expect(toId(12)).toBe(12);
		expect([toId(null), toId(undefined), toId(""), toId("abc")]).toEqual([null, null, null, null]);
	});
});

describe("splitWantedVolume", () => {
	it("series + issues: one series want plus one issue want each, old doc deleted", () => {
		const plan = splitWantedVolume(legacy({ markEntireVolumeWanted: true, issues: [issue(1), issue(2)] }));
		expect(keys(plan.insert)).toEqual(["comicvine:4050:", "comicvine:4050:1", "comicvine:4050:2"]);
		expect(plan.delete).toEqual(["L1"]);
		expect(plan.update).toEqual([]);
		const [series, first] = plan.insert;
		expect(series.canonicalMetadata.format).toMatchObject({ value: "series", userOverride: true });
		expect(series.wanted.issue).toBeNull();
		expect(series.sourcedMetadata.comicvine.start_year).toBe("2012");
		expect(first.canonicalMetadata.format).toEqual(ISSUE_FORMAT);
		expect(first.wanted).toMatchObject({
			source: "comicvine",
			volume: { id: 4050, name: "Saga" },
			issue: { id: 1, issueNumber: "1", coverDate: "2012-03-01" },
		});
		for (const d of plan.insert) expect(d.acquisition.source.wanted).toBe(true);
	});

	it("issues only: one issue want each, no series want", () => {
		const plan = splitWantedVolume(legacy({ markEntireVolumeWanted: false, issues: [issue(5)] }));
		expect(keys(plan.insert)).toEqual(["comicvine:4050:5"]);
		expect(plan.delete).toEqual(["L1"]);
	});

	it("series only (issues null)", () => {
		expect(keys(splitWantedVolume(legacy({ markEntireVolumeWanted: true, issues: null })).insert)).toEqual([
			"comicvine:4050:",
		]);
	});

	it("issue wants are built like markWanted: raw issue in sourcedMetadata, canonical from it", () => {
		const [w] = splitWantedVolume(legacy({ issues: [issue(1, "12")] })).insert;
		expect(w.sourcedMetadata.comicvine).toMatchObject({
			id: 1, api_detail_url: "x", image: [], cover_date: "2012-03-01", issue_number: "12",
			volumeInformation: { id: 4050, name: "Saga", start_year: "2012", publisher: { name: "Image" } },
		});
		expect(w.canonicalMetadata.issueNumber.value).toBe("12");
		expect(w.canonicalMetadata.series.value).toBe("Saga");
		expect(w.canonicalMetadata.publisher.value).toBe("Image");
		expect(w.canonicalMetadata.coverDate.value).toBe("2012-03-01");
	});

	it("an owned doc or one with downloads is left untouched: no wants recreated, not deleted", () => {
		const empty = { insert: [], update: [], delete: [] };
		const owned = legacy({ issues: [issue(1), issue(2)] }, { rawFileDetails: { filePath: "/c/saga-1.cbz" } });
		const downloaded = legacy({ issues: [issue(1)] }, { acquisition: { source: {}, directconnect: { downloads: [{ name: "b" }] } } });
		const torrent = legacy({ markEntireVolumeWanted: true }, { acquisition: { source: {}, torrent: [{ infoHash: "h" }] } });
		for (const doc of [owned, downloaded, torrent]) expect(splitWantedVolume(doc)).toEqual(empty);
	});

	it("string ids become numbers; a null source means comicvine", () => {
		const plan = splitWantedVolume(legacy({ source: null, volume: { id: "4050" }, issues: [issue("7")] }));
		expect(keys(plan.insert)).toEqual(["comicvine:4050:7"]);
		expect(plan.insert[0].wanted.issue.id).toBe(7);
	});

	it("unusable ids or an unknown source leave the doc untouched", () => {
		const empty = { insert: [], update: [], delete: [] };
		expect(splitWantedVolume(legacy({ volume: { id: "abc" }, issues: [issue(1)] }))).toEqual(empty);
		expect(splitWantedVolume(legacy({ issues: [issue(1), { issueNumber: "2" }] }))).toEqual(empty);
		expect(splitWantedVolume(legacy({ issues: [issue("")] }))).toEqual(empty);
		expect(splitWantedVolume(legacy({ source: "mystery", issues: [issue(1)] }))).toEqual(empty);
	});

	it("an empty legacy want (nothing listed) is deleted with no inserts", () => {
		const plan = splitWantedVolume(legacy({ markEntireVolumeWanted: false, issues: [] }));
		expect(plan).toEqual({ insert: [], update: [], delete: ["L1"] });
	});

	it("ignores non-legacy docs: new wants, imports, nulls", () => {
		const empty = { insert: [], update: [], delete: [] };
		expect(splitWantedVolume(legacy({}, { acquisition: { source: { wanted: true } } }))).toEqual(empty);
		expect(splitWantedVolume({ rawFileDetails: { filePath: "/a" } })).toEqual(empty);
		expect(splitWantedVolume(null)).toEqual(empty);
		expect(isLegacyVolume({ wanted: { volume: {} } })).toBe(false);
	});
});

describe("mustKeep", () => {
	it("keeps files and downloads only", () => {
		expect(mustKeep({ rawFileDetails: { filePath: "/a" } })).toBe(true);
		expect(mustKeep({ acquisition: { directconnect: { downloads: [{}] } } })).toBe(true);
		expect(mustKeep({ acquisition: { directconnect: { downloads: [] }, torrent: [] } })).toBe(false);
		expect(mustKeep({ rawFileDetails: { name: "" } })).toBe(false);
	});
});

describe("locgIdFromUrl", () => {
	it("reads the comic id, variants share it", () => {
		expect(locgIdFromUrl("https://leagueofcomicgeeks.com/comic/123/x")).toBe("123");
		expect(locgIdFromUrl("/comic/123/x?variant=9")).toBe("123");
		expect([locgIdFromUrl("https://x/comics/new"), locgIdFromUrl(undefined), locgIdFromUrl(5)]).toEqual([
			null, null, null,
		]);
	});
});

describe("convertLocgPullListRow", () => {
	it("turns a pull-list row into a locg want and corrects isImported", () => {
		const u = convertLocgPullListRow(pullRow())!;
		expect(u.filter).toEqual({ _id: "P1" });
		expect(u.set.wanted).toMatchObject({ source: "locg", issue: { id: 9912345, issueNumber: "61" } });
		expect(u.set.wanted.volume).toBeUndefined();
		expect(u.set["sourcedMetadata.locg.id"]).toBe("9912345");
		expect(u.set["importStatus.isImported"]).toBe(false);
		expect(u.set["canonicalMetadata.format"]).toEqual(ISSUE_FORMAT);
		expect(wantedKey(applySet(pullRow(), u.set))).toBe("locg:9912345");
	});

	it("keeps the row's LoCG data (dotted set, not a replace)", () => {
		const after = applySet(pullRow(), convertLocgPullListRow(pullRow())!.set);
		expect(after.sourcedMetadata.locg.name).toBe("Saga #61");
	});

	it("skips scraper-era rows with neither url nor name", () => {
		const row = pullRow({ sourcedMetadata: { locg: { publisher: "Image" } } });
		expect(isPullListRow(row)).toBe(true);
		expect(convertLocgPullListRow(row)).toBeNull();
		expect(planMigration([row]).skipped).toEqual(["P1"]);
	});

	it("an owned row is not a pull-list row", () => {
		expect(convertLocgPullListRow(pullRow({ rawFileDetails: { filePath: "/f" } }))).toBeNull();
	});

	it("skips rows without a LoCG URL, already converted rows, unflagged rows and volume wants", () => {
		expect(convertLocgPullListRow(pullRow({ sourcedMetadata: { locg: { name: "x" } } }))).toBeNull();
		expect(convertLocgPullListRow(pullRow({ wanted: { source: "locg" } }))).toBeNull();
		expect(convertLocgPullListRow(pullRow({ acquisition: { source: { wanted: false } } }))).toBeNull();
		expect(convertLocgPullListRow(pullRow({ wanted: { source: "comicvine", volume: { id: 1 } } }))).toBeNull();
		expect(convertLocgPullListRow(null)).toBeNull();
	});
});

describe("dedupe", () => {
	const w = (_id: any, createdAt: any, extra: any = {}) => ({
		_id, createdAt, wanted: { source: "comicvine", volume: { id: 1 }, issue: { id: 2 } }, ...extra,
	});

	it("keeps the earliest of each key and drops the rest", () => {
		const { drop, duplicateGroups } = dedupe([w("b", "2026-02-01"), w("a", "2026-01-01"), w("c", "2026-03-01")]);
		expect(drop.map((d) => d._id)).toEqual(["b", "c"]);
		expect(duplicateGroups).toBe(1);
	});

	it("saved docs beat planned inserts; ObjectId order breaks createdAt ties", () => {
		const planned = { wanted: w(null, null).wanted };
		const { drop } = dedupe([planned, w("2", null), w("1", null)]);
		expect(drop).toEqual([w("2", null), planned]);
	});

	it("never drops a doc with a file or download, and prefers keeping it", () => {
		const owned = w("z", "2027-01-01", { rawFileDetails: { filePath: "/a" } });
		expect(dedupe([w("a", "2026-01-01"), owned]).drop.map((d) => d._id)).toEqual(["a"]);
	});

	it("an all-kept group drops nothing and is reported as a conflict", () => {
		const owned = w("z", "2027-01-01", { rawFileDetails: { filePath: "/a" } });
		const downloading = w("y", "2026-01-01", { acquisition: { torrent: [{ infoHash: "h" }] } });
		expect(dedupe([owned, downloading])).toEqual({ drop: [], duplicateGroups: 1, conflicts: 1 });
		expect(dedupe([owned, w("a", null)]).conflicts).toBe(0);
	});

	it("ignores keyless docs and singletons", () => {
		expect(dedupe([{}, {}, w("a", null)])).toEqual({ drop: [], duplicateGroups: 0, conflicts: 0 });
	});
});

describe("helpers", () => {
	it("applySet sets dotted paths without mutating", () => {
		const doc = { a: { b: 1 } };
		expect(applySet(doc, { "a.c.d": 2, e: 3 })).toEqual({ a: { b: 1, c: { d: 2 } }, e: 3 });
		expect(doc).toEqual({ a: { b: 1 } });
		expect(applySet(doc)).toBe(doc);
	});

	it("toUpdateDoc maps set/unset to Mongo operators", () => {
		expect(toUpdateDoc({ filter: { _id: 1 }, set: { a: 1 }, unset: { b: "" } })).toEqual({
			$set: { a: 1 }, $unset: { b: "" },
		});
		expect(toUpdateDoc({ filter: { _id: 1 }, unset: { wanted: "" } })).toEqual({ $unset: { wanted: "" } });
	});

	it("hasIndex matches keys, unique and partial filter", () => {
		const listed = (spec: any, extra: any = {}) => ({
			name: "x", key: spec.keys, unique: true, partialFilterExpression: spec.options.partialFilterExpression, ...extra,
		});
		expect(hasIndex([listed(WANTED_UNIQUE_INDEX)], WANTED_UNIQUE_INDEX)).toBe(true);
		expect(hasIndex([listed(LOCG_WANT_UNIQUE_INDEX)], WANTED_UNIQUE_INDEX)).toBe(false);
		expect(hasIndex([listed(WANTED_UNIQUE_INDEX, { unique: undefined })], WANTED_UNIQUE_INDEX)).toBe(false);
		expect(hasIndex([listed(WANTED_UNIQUE_INDEX, { partialFilterExpression: undefined })], WANTED_UNIQUE_INDEX)).toBe(false);
		expect(hasIndex([], LOCG_WANT_UNIQUE_INDEX)).toBe(false);
	});

	it("LEGACY_FIELDS are the two old wanted fields; cleanup never touches legacy volume docs", () => {
		expect(Object.keys(LEGACY_FIELDS)).toEqual(["wanted.issues", "wanted.markEntireVolumeWanted"]);
		expect(LEGACY_CLEANUP_FILTER.$nor).toEqual([LEGACY_VOLUME_FILTER]);
	});
});

/** Test-only: apply a plan to an in-memory collection, like the script does to Mongo. */
const unsetPath = (o: any, [k, ...rest]: string[]): any => {
	if (!rest.length) {
		const { [k]: _gone, ...kept } = o ?? {};
		return kept;
	}
	return o?.[k] == null ? o : { ...o, [k]: unsetPath(o[k], rest) };
};
let seq = 0;
const applyPlan = (docs: any[], { insert, update, delete: del }: any) => {
	const out = [...docs, ...insert.map((d: any) => ({ ...d, _id: `new${++seq}`, createdAt: "2026-12-16" }))];
	const updated = out.map((d) => {
		const u = update.find((x: any) => x.filter._id === d._id);
		if (!u) return d;
		const set = applySet(d, u.set);
		return Object.keys(u.unset ?? {}).reduce((acc, p) => unsetPath(acc, p.split(".")), set);
	});
	return updated.filter((d) => !del.includes(d._id));
};
/** Test-only mirror of LEGACY_CLEANUP_FILTER + $unset LEGACY_FIELDS. */
const applyCleanup = (docs: any[]) =>
	docs.map((d) => (isLegacyVolume(d) ? d : Object.keys(LEGACY_FIELDS).reduce((acc, p) => unsetPath(acc, p.split(".")), d)));

describe("planMigration", () => {
	const existing = {
		_id: "E1", createdAt: "2025-01-01",
		wanted: { source: "comicvine", volume: { id: 4050 }, issue: { id: 1 } },
		acquisition: { source: { wanted: true } },
	};
	const docs = () => [
		legacy({ markEntireVolumeWanted: true, issues: [issue(1), issue(2), issue(2)] }),
		legacy({ issues: [issue(3)] }, { _id: "L2", rawFileDetails: { filePath: "/f" } }),
		legacy({ volume: { id: "bad" } }, { _id: "L3" }),
		legacy({ source: "mystery", markEntireVolumeWanted: true, issues: [issue(4)] }, { _id: "L4" }),
		pullRow(),
		pullRow({ _id: "P2", createdAt: "2026-02-01" }), // same LoCG comic, later: a duplicate
		pullRow({ _id: "P3", sourcedMetadata: { locg: { name: "no url" } } }),
		existing,
	];

	it("splits, converts and dedupes against existing wants and within the plan", () => {
		const { plan, kept, skipped, duplicateGroups, duplicatesRemoved } = planMigration(docs());
		expect(keys(plan.insert)).toEqual(["comicvine:4050:", "comicvine:4050:2"]);
		expect(plan.update.map((u) => u.filter._id)).toEqual(["P1"]);
		expect(plan.delete).toEqual(["L1", "P2"]);
		expect(kept).toEqual(["L2"]);
		expect(skipped).toEqual(["L3", "L4", "P3"]);
		expect(duplicateGroups).toBe(3); // issue 1 vs existing, issue 2 twice, P1/P2
		expect(duplicatesRemoved).toBe(3);
	});

	it("is idempotent: applying the plan and planning again changes nothing", () => {
		const after = applyPlan(docs(), planMigration(docs()).plan);
		const again = planMigration(after);
		expect(again.plan).toEqual({ insert: [], update: [], delete: [] });
		expect(again.duplicateGroups).toBe(0);
		expect(again.skipped).toEqual(["L3", "L4", "P3"]); // still reported, still untouched
	});

	it("after cleanup, skipped and kept docs keep their fields and the next plan is still empty", () => {
		const after = applyCleanup(applyPlan(docs(), planMigration(docs()).plan));
		const byId = (id: string) => after.find((d) => d._id === id);
		expect(byId("L4").wanted.issues).toHaveLength(1);
		expect(byId("L4").wanted.markEntireVolumeWanted).toBe(true);
		expect(byId("L2").wanted.issues).toHaveLength(1);
		expect(after.filter((d) => !isLegacyVolume(d) && d.wanted?.markEntireVolumeWanted !== undefined)).toEqual([]);
		const again = planMigration(after);
		expect(again.plan).toEqual({ insert: [], update: [], delete: [] });
		expect(again.skipped).toEqual(["L3", "L4", "P3"]);
		expect(again.kept).toEqual(["L2"]);
	});

	it("finishes a run that crashed after inserting (inserts dedupe against saved wants)", () => {
		const first = planMigration(docs()).plan;
		const crashed = applyPlan(docs(), { insert: first.insert, update: [], delete: [] });
		const resumed = planMigration(crashed).plan;
		expect(resumed.insert).toEqual([]);
		expect(resumed.delete).toEqual(["L1", "P2"]);
		expect(planMigration(applyPlan(crashed, resumed)).plan).toEqual({ insert: [], update: [], delete: [] });
	});

	it("an empty collection plans nothing", () => {
		expect(planMigration([]).plan).toEqual({ insert: [], update: [], delete: [] });
	});
});

describe("summarize", () => {
	it("prints counts and sample ids/keys, never bodies", () => {
		const lines = summarize(planMigration([legacy({ issues: [issue(1)] })]), 1).join("\n");
		expect(lines).toContain("insert: 1 (keys: comicvine:4050:1)");
		expect(lines).toContain("delete: 1 (ids: L1)");
		expect(lines).toContain("skipped (left untouched, check by hand): 0 (ids: -)");
		expect(lines).toContain("kept, wants not recreated (file or download; check by hand): 0 (ids: -)");
		expect(lines).not.toContain("Saga");
		expect(lines).not.toContain("WARNING");
	});

	it("lists kept docs and warns about duplicate groups the unique index will reject", () => {
		const owned = (_id: string) => ({
			_id, rawFileDetails: { filePath: `/${_id}` }, acquisition: { source: { wanted: true } },
			wanted: { source: "comicvine", volume: { id: 1 }, issue: { id: 2 } },
		});
		const kept = legacy({ issues: [issue(1)] }, { _id: "K1", rawFileDetails: { filePath: "/k" } });
		const lines = summarize(planMigration([owned("A"), owned("B"), kept])).join("\n");
		expect(lines).toContain("kept, wants not recreated (file or download; check by hand): 1 (ids: K1)");
		expect(lines).toContain("WARNING: 1 duplicate groups kept (unique index will fail)");
	});
});
