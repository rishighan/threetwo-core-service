import { LOCG_WANT_UNIQUE_INDEX, WANTED_UNIQUE_INDEX, wantedKey } from "../../utils/wanted.utils";

describe("LOCG_WANT_UNIQUE_INDEX", () => {
	it("is unique per LoCG id, only for flagged locg-source wants with a string id", () => {
		expect(LOCG_WANT_UNIQUE_INDEX.keys).toEqual({ "sourcedMetadata.locg.id": 1 });
		expect(LOCG_WANT_UNIQUE_INDEX.options.unique).toBe(true);
		expect(LOCG_WANT_UNIQUE_INDEX.options.partialFilterExpression).toEqual({
			"acquisition.source.wanted": true,
			"wanted.source": "locg",
			"sourcedMetadata.locg.id": { $type: "string" },
		});
	});
});

const want = (issue?: any) => ({
	wanted: { source: "comicvine", volume: { id: 4050 }, issue },
});

describe("wantedKey", () => {
	it("keys an issue want by source, volume and issue", () => {
		expect(wantedKey(want({ id: 99 }))).toBe("comicvine:4050:99");
	});

	it("keys a series want without an issue", () => {
		expect(wantedKey(want(null))).toBe("comicvine:4050:");
	});

	it("keeps a trade (own volume) apart from its series", () => {
		const trade = { wanted: { source: "comicvine", volume: { id: 7 }, issue: { id: 1 } } };
		expect(wantedKey(trade)).not.toBe(wantedKey(want({ id: 1 })));
	});

	it("keys a pull-list want by locg id", () => {
		expect(wantedKey({ sourcedMetadata: { locg: { id: "abc" } } })).toBe("locg:abc");
	});

	it("prefers the volume key over locg.id", () => {
		const doc = { ...want({ id: 1 }), sourcedMetadata: { locg: { id: "abc" } } };
		expect(wantedKey(doc)).toBe("comicvine:4050:1");
	});

	it("falls back to locg.id when the source has no volume id", () => {
		const doc = { wanted: { source: "locg" }, sourcedMetadata: { locg: { id: "abc" } } };
		expect(wantedKey(doc)).toBe("locg:abc");
	});

	it("returns null when there is nothing to key on", () => {
		expect(wantedKey({})).toBeNull();
		expect(wantedKey(null)).toBeNull();
		expect(wantedKey({ wanted: { source: "comicvine", volume: {} } })).toBeNull();
	});
});

describe("WANTED_UNIQUE_INDEX", () => {
	it("is unique per source, volume and issue, only for numeric-volume wants", () => {
		expect(Object.keys(WANTED_UNIQUE_INDEX.keys)).toEqual([
			"wanted.source",
			"wanted.volume.id",
			"wanted.issue.id",
		]);
		expect(WANTED_UNIQUE_INDEX.options.unique).toBe(true);
		expect(WANTED_UNIQUE_INDEX.options.partialFilterExpression).toEqual({
			"acquisition.source.wanted": true,
			"wanted.volume.id": { $type: "number" },
		});
	});
});

import { REINDEX, findCandidate, isOwned, placeUnwant, placeWant, searchNewWants, recordDownload, recordSearch, safeLink, validateCandidates, validateDownload, validateWant, ownedFilter, wantSourcedMetadata, wantDoc, wantFilter } from "../../utils/wanted.utils";

const req = (o: any = {}) => ({
	source: "comicvine",
	kind: "issue",
	volume: { id: 4050, name: "Saga", evil: "x" },
	issue: { id: 99, issueNumber: 7, coverDate: "2020-01-01" },
	...o,
});

describe("validateWant", () => {
	it("keeps only whitelisted fields and stringifies issueNumber", () => {
		const w = validateWant(req({ extra: { $where: "1" } }));
		expect(w.volume).toEqual({ id: 4050, name: "Saga", url: undefined, image: undefined });
		expect(w.issue).toEqual({ id: 99, issueNumber: "7", coverDate: "2020-01-01" });
		expect(w).not.toHaveProperty("extra");
	});

	it.each([
		["bad source", req({ source: "x" })],
		["bad kind", req({ kind: "run" })],
		["no volume id", req({ volume: {} })],
		["issue want without issue id", req({ issue: undefined })],
		["trade want without issue id", req({ kind: "trade", issue: {} })],
		["non-object raw", req({ raw: "str" })],
		["no input", undefined],
	])("rejects %s", (_n, input) => {
		expect(() => validateWant(input)).toThrow();
	});

	it("coerces ids to numbers and rejects NaN", () => {
		const w = validateWant(req({ volume: { id: "4050" }, issue: { id: "99" } }));
		expect([w.volume?.id, w.issue?.id]).toEqual([4050, 99]);
		expect(() => validateWant(req({ volume: { id: "abc" } }))).toThrow();
		expect(() => validateWant(req({ issue: { id: "abc" } }))).toThrow();
	});

	it("drops a supplied issue for series and arc", () => {
		expect(validateWant(req({ kind: "arc" })).issue).toBeNull();
	});

	it("accepts a series want without an issue and a locg want by locgId", () => {
		expect(validateWant(req({ kind: "series", issue: undefined })).issue).toBeNull();
		expect(() => validateWant({ source: "locg", kind: "issue", locgId: 5, issue: { id: 1 } })).not.toThrow();
	});
});

describe("wantDoc and wantFilter", () => {
	const canonical = { format: { value: "issue" }, title: { value: "T" } };

	it("sets the want flag and issue, and keeps the canonical format for an issue", () => {
		const doc = wantDoc(validateWant(req()), canonical);
		expect(doc.acquisition.source.wanted).toBe(true);
		expect(doc.wanted.issue).toEqual({ id: 99, issueNumber: "7", coverDate: "2020-01-01" });
		expect(doc.canonicalMetadata.format.value).toBe("issue");
		expect(doc.canonicalMetadata.title).toEqual({ value: "T" });
	});

	it.each(["issue", "trade"])("without a source format, a %s want takes its kind, from its source", (kind) => {
		const doc = wantDoc(validateWant(req({ kind })), { title: { value: "T" } });
		expect(doc.canonicalMetadata.format).toEqual({ value: kind, provenance: { source: "manual" }, userOverride: false });
	});

	it.each(["series", "arc"])("locks format %s with userOverride and has no issue", (kind) => {
		const doc = wantDoc(validateWant(req({ kind, issue: undefined })), canonical);
		expect(doc.wanted.issue).toBeNull();
		expect(doc.wanted).not.toHaveProperty("markEntireVolumeWanted");
		expect(doc.canonicalMetadata.format).toMatchObject({ value: kind, userOverride: true });
	});

	it("filter and wantedKey agree on identity", () => {
		const w = validateWant(req());
		expect(wantFilter(w)).toEqual({ "wanted.source": "comicvine", "wanted.volume.id": 4050, "wanted.issue.id": 99 });
		expect(wantedKey(wantDoc(w))).toBe("comicvine:4050:99");
		expect(wantFilter(validateWant(req({ kind: "series", issue: undefined })))["wanted.issue.id"]).toBeNull();
	});

	it("filters a pull-list want by locg id", () => {
		const w = validateWant({ source: "locg", kind: "issue", locgId: 5, issue: { id: 1 } });
		expect(wantFilter(w)).toEqual({ "sourcedMetadata.locg.id": "5" });
	});
});

describe("placeWant", () => {
	const model = (found: any, create = jest.fn()) => ({
		findOne: () => ({ lean: async () => found }),
		create,
	});
	const w = validateWant(req());

	it("creates a new want", async () => {
		const m = model(null);
		expect(await placeWant(m, w, {})).toEqual({ ok: true, state: "created" });
		expect(m.create).toHaveBeenCalledTimes(1);
	});

	it("is idempotent: an existing want is left alone", async () => {
		const m = model({ wanted: {} });
		expect(await placeWant(m, w, {})).toEqual({ ok: true, state: "exists" });
		expect(m.create).not.toHaveBeenCalled();
	});

	it("refuses a record that already has an imported file", async () => {
		const m = model({ rawFileDetails: { filePath: "/c/a.cbz" } });
		expect(await placeWant(m, w, {})).toEqual({ ok: true, state: "owned" });
		expect(m.create).not.toHaveBeenCalled();
	});

	it("reports exists when the unique index wins a race, rethrows other errors", async () => {
		expect(await placeWant(model(null, jest.fn().mockRejectedValue({ code: 11000 })), w, {})).toMatchObject({ state: "exists" });
		await expect(placeWant(model(null, jest.fn().mockRejectedValue(new Error("db"))), w, {})).rejects.toThrow("db");
	});

	it("isOwned needs a file path", () => {
		expect(isOwned({ rawFileDetails: {} })).toBe(false);
		expect(isOwned(null)).toBe(false);
	});
});

describe("ownedFilter", () => {
	it("matches an imported issue by its source id and a file path", () => {
		expect(ownedFilter(validateWant(req()))).toEqual({
			"sourcedMetadata.comicvine.id": 99,
			"rawFileDetails.filePath": { $type: "string" },
		});
	});

	it("uses locgId for a pull-list want", () => {
		const w = validateWant({ source: "locg", kind: "issue", locgId: 5, issue: { id: 1 } });
		expect(ownedFilter(w)).toMatchObject({ "sourcedMetadata.locg.id": "5" });
	});

	it("is null for series and arc, so an owned issue does not block them", () => {
		expect(ownedFilter(validateWant(req({ kind: "series" })))).toBeNull();
	});
});

describe("placeWant owned lookup", () => {
	// Fake collection that evaluates the $or against stored docs by simple path match.
	const get = (o: any, path: string) => path.split(".").reduce((c, k) => c?.[k], o);
	const matches = (d: any, f: any) =>
		Object.entries(f).every(([k, v]: any) =>
			v && v.$type ? typeof get(d, k) === "string" : (get(d, k) ?? null) === v
		);
	const store = (docs: any[]) => ({
		findOne: (q: any) => ({ lean: async () => docs.find((d) => q.$or.some((f: any) => matches(d, f))) ?? null }),
		create: jest.fn(),
	});
	const imported = (src = "comicvine", file: string | undefined = "/c/a.cbz") => ({
		sourcedMetadata: { [src]: { id: 99 } },
		rawFileDetails: { filePath: file },
	});
	const w = validateWant(req());

	it("owned: imported comic with the same source id and a file", async () => {
		expect(await placeWant(store([imported()]), w, {})).toMatchObject({ state: "owned" });
	});

	it("not owned without a file path: creates", async () => {
		expect(await placeWant(store([imported("comicvine", null as any)]), w, {})).toMatchObject({ state: "created" });
	});

	it("same id under a different source is not owned", async () => {
		expect(await placeWant(store([imported("metron")]), w, {})).toMatchObject({ state: "created" });
	});

	it("a series want is not blocked by an owned issue of that series", async () => {
		const series = validateWant(req({ kind: "series" }));
		expect(await placeWant(store([imported()]), series, {})).toMatchObject({ state: "created" });
	});

	it("creates a series want and a LoCG want (id kept in sourcedMetadata)", async () => {
		const m = store([]);
		await placeWant(m, validateWant(req({ kind: "series" })), {});
		expect(m.create.mock.calls[0][0].wanted).not.toHaveProperty("markEntireVolumeWanted");
		const locg = validateWant({ source: "locg", kind: "issue", locgId: 5, issue: { id: 1 }, raw: { title: "X" } });
		expect(wantSourcedMetadata(locg)).toEqual({ locg: { title: "X", id: "5" } });
		await placeWant(m, locg, {});
		expect(m.create.mock.calls[1][0].sourcedMetadata.locg.id).toBe("5");
	});
});

describe("placeUnwant", () => {
	const model = (doc: any) => ({
		findOne: jest.fn(() => ({ lean: async () => doc })),
		// Only the hook-firing methods exist: updateOne/deleteOne would never reach Elasticsearch.
		findOneAndUpdate: jest.fn(),
		findOneAndRemove: jest.fn(async () => doc),
	});
	const still = {
		"acquisition.source.wanted": true,
		"rawFileDetails.filePath": { $exists: false },
		"acquisition.directconnect.downloads.0": { $exists: false },
		"acquisition.torrent.0": { $exists: false },
	};
	const w = validateWant(req());

	it("absent: no record, nothing written", async () => {
		const m = model(null);
		expect(await placeUnwant(m, w)).toEqual({ ok: true, state: "absent" });
		expect(m.findOne).toHaveBeenCalledWith({ ...wantFilter(w), "acquisition.source.wanted": true });
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
		expect(m.findOneAndRemove).not.toHaveBeenCalled();
	});

	it("cleared: an imported file keeps the record, only the want is unset", async () => {
		const m = model({ _id: "a", rawFileDetails: { filePath: "/c/a.cbz" } });
		expect(await placeUnwant(m, w)).toEqual({ ok: true, state: "cleared" });
		expect(m.findOneAndUpdate).toHaveBeenCalledWith(
			{ _id: "a" },
			{ $set: { "acquisition.source.wanted": false }, $unset: { wanted: "" } },
			REINDEX
		);
		expect(m.findOneAndRemove).not.toHaveBeenCalled();
	});

	it.each([
		["directconnect", { directconnect: { downloads: [{}] } }],
		["torrent", { torrent: [{ infoHash: "x" }] }],
	])("cleared: %s download records keep the record", async (_n, acquisition) => {
		const m = model({ _id: "b", acquisition });
		expect(await placeUnwant(m, w)).toMatchObject({ state: "cleared" });
		expect(m.findOneAndRemove).not.toHaveBeenCalled();
	});

	it("removed: a pure placeholder is deleted", async () => {
		const m = model({ _id: "c", acquisition: { directconnect: { downloads: [] }, torrent: [] } });
		expect(await placeUnwant(m, w)).toEqual({ ok: true, state: "removed" });
		expect(m.findOneAndRemove).toHaveBeenCalledWith({ _id: "c", ...still });
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
	});

	it("a placeholder filled between the read and the delete is cleared, not deleted", async () => {
		const placeholder = { _id: "d", acquisition: { source: { wanted: true } } };
		const m = model(placeholder);
		m.findOne
			.mockReturnValueOnce({ lean: async () => placeholder })
			.mockReturnValueOnce({ lean: async () => ({ ...placeholder, rawFileDetails: { filePath: "/c/d.cbz" } }) });
		m.findOneAndRemove.mockResolvedValueOnce(null);
		expect(await placeUnwant(m, w)).toEqual({ ok: true, state: "cleared" });
		expect(m.findOneAndUpdate).toHaveBeenCalledWith({ _id: "d" }, expect.anything(), REINDEX);
	});

	it("a series want is matched by its own filter only (issue wants are never queried)", async () => {
		const series = validateWant(req({ kind: "series", issue: undefined }));
		const m = model({ _id: "s" });
		await placeUnwant(m, series);
		expect(m.findOne).toHaveBeenCalledTimes(1);
		expect(m.findOne).toHaveBeenCalledWith(expect.objectContaining({ "wanted.issue.id": null }));
		expect(m.findOneAndRemove).toHaveBeenCalledWith({ _id: "s", ...still });
	});
});

describe("recordSearch", () => {
	const model = (doc: any = { _id: "x", wanted: {} }) => ({ findOneAndUpdate: jest.fn(async () => doc) });
	const w = validateWant(req());
	const at = new Date("2026-12-16T00:00:00Z");

	it.each(["found", "none", "error"])("writes wanted.lastSearch %s on the still-wanted record", async (outcome) => {
		const m = model();
		expect(await recordSearch(m, w, outcome, [], at)).toEqual({ ok: true, matched: 1, download: null });
		expect(m.findOneAndUpdate).toHaveBeenCalledWith(
			{ ...wantFilter(w), "acquisition.source.wanted": true },
			{ $set: { "wanted.lastSearch": { at, outcome, candidates: [] } } },
			REINDEX
		);
	});

	it("stores the candidates and returns the download already recorded", async () => {
		const download = { kind: "torrent", id: "abc", at };
		const m = model({ wanted: { download } });
		const c = { source: "prowlarr", title: "Saga 007 (2020).cbz", score: 90, id: "abc" };
		expect(await recordSearch(m, w, "found", [c], at)).toEqual({ ok: true, matched: 1, download });
		expect((m.findOneAndUpdate.mock.calls[0] as any)[1].$set["wanted.lastSearch"].candidates).toEqual([c]);
	});

	it("rejects an unknown outcome without writing", async () => {
		const m = model();
		await expect(recordSearch(m, w, "maybe", [], at)).rejects.toThrow(/outcome must be one of/);
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
	});

	it("reports 0 matched when the want is gone", async () => {
		expect(await recordSearch(model(null), w, "none", [], at)).toEqual({ ok: true, matched: 0, download: null });
	});
});

describe("safeLink", () => {
	it("drops a link with a malformed %-encoding instead of throwing", () => {
		expect(safeLink("https://idx.example/a/%E0%A4%A")).toBeNull();
	});
	const hash = "c12fe1c06bba254a9dc9f519b335aa7c1367a88a";
	it("magnets keep only xt and dn: trackers, even with an encoded passkey, are dropped", () => {
		const tr = "https%3A%2F%2Ftracker%2Fannounce%3Fpasskey%3DXYZ";
		expect(safeLink(`magnet:?xt=urn:btih:${hash}&dn=Saga%20007&tr=${tr}&xs=http%3A%2F%2Fx%2Fk%3DXYZ`)).toBe(
			`magnet:?xt=urn%3Abtih%3A${hash}&dn=Saga+007`
		);
		expect(safeLink("magnet:?dn=Saga&tr=http%3A%2F%2Ft%2Fa")).toBeNull();
	});

	it("http(s) links keep no query and no login", () => {
		expect(safeLink("https://idx.example/download.php?id=12&torrent_pass=XYZ")).toBe("https://idx.example/download.php");
		expect(safeLink("https://idx.example/torrents.php?action=download&id=1&authkey=A&torrent_pass=B")).toBe(
			"https://idx.example/torrents.php"
		);
		expect(safeLink("https://user:secret@idx.example/dl/12")).toBe("https://idx.example/dl/12");
	});

	it("drops an http(s) link whose path carries a key", () => {
		expect(safeLink("https://idx.example/download/123/0123456789abcdef0123456789abcdef.torrent")).toBeNull();
		expect(safeLink("https://idx.example/rss/passkey/abc/123.torrent")).toBeNull();
		expect(safeLink("https://idx.example/dl/123/key/abc")).toBeNull();
		expect(safeLink("https://idx.example/dl/aGVsbG8td29ybGQtc2VjcmV0LWtleQ==")).toBeNull();
		expect(safeLink(`https://idx.example/torrent/${hash}`)).toBeNull();
	});

	it("drops other schemes and unparseable links", () => {
		expect(safeLink("ftp://idx.example/a.torrent")).toBeNull();
		expect(safeLink("javascript:alert(1)")).toBeNull();
		expect(safeLink("not a url")).toBeNull();
	});
});

describe("validateCandidates", () => {
	const c = (o: any = {}) => ({ source: "dc++", title: "Saga 007 (2020).cbz", ...o });

	it("keeps at most 10, whitelisted fields only", () => {
		const out = validateCandidates(Array.from({ length: 12 }, (_, i) => c({ id: i, size: 5, score: 80, evil: "$x" })));
		expect(out).toHaveLength(10);
		expect(out[0]).toEqual({ source: "dc++", title: "Saga 007 (2020).cbz", size: 5, score: 80, id: "0" });
		expect(out[0]).not.toHaveProperty("evil");
	});

	it("stores a link reduced by safeLink, null when dropped, nothing when none was given", () => {
		const [keyed, none] = validateCandidates([
			c({ source: "prowlarr", link: "http://prowlarr:9696/1/download?apikey=SECRET&link=x" }),
			c({ source: "prowlarr" }),
		]);
		expect(keyed.link).toBe("http://prowlarr:9696/1/download");
		expect(none.link).toBeUndefined();
		expect(validateCandidates([c({ link: "http://idx/dl/0123456789abcdef0123.torrent" })])[0].link).toBeNull();
	});

	it("reduces an id that is a URL (a Prowlarr guid) by safeLink and keeps any other id", () => {
		const ids = validateCandidates([
			c({ source: "prowlarr", id: "https://idx.example/details.php?id=1&torrent_pass=XYZ" }),
			c({ source: "prowlarr", id: "https://idx.example/dl/123/key/abc" }),
			c({ source: "prowlarr", id: "c12fe1c06bba254a9dc9f519b335aa7c1367a88a" }),
			c({ id: 42 }),
		]).map((x) => x.id);
		expect(ids).toEqual(["https://idx.example/details.php", undefined, "c12fe1c06bba254a9dc9f519b335aa7c1367a88a", "42"]);
	});

	it("rejects a non-array or a candidate without source and title", () => {
		expect(() => validateCandidates("x")).toThrow(/array/);
		expect(() => validateCandidates([{ source: "usenet", title: "x" }])).toThrow(/source/);
		expect(() => validateCandidates([{ source: "dc++" }])).toThrow(/title/);
		expect(validateCandidates(undefined)).toEqual([]);
	});
});

describe("recordDownload", () => {
	const w = validateWant(req());
	const at = new Date("2026-12-16T00:00:00Z");

	it.each([["dc++", 77, "77"], ["dc++", "AbC", "AbC"], ["torrent", "c12f", "c12f"], ["torrent", "C12F", "c12f"]])("sets wanted.download for %s %p", async (kind, id, stored) => {
		const m = { findOneAndUpdate: jest.fn(async () => ({ _id: "x" })) };
		expect(await recordDownload(m, w, { kind, id }, at)).toEqual({ ok: true, matched: 1 });
		expect(m.findOneAndUpdate).toHaveBeenCalledWith(
			{ ...wantFilter(w), "acquisition.source.wanted": true },
			{ $set: { "wanted.download": { kind, id: stored, at } } },
			REINDEX
		);
	});

	it("reports 0 matched when the want is gone", async () => {
		expect(await recordDownload({ findOneAndUpdate: jest.fn(async () => null) }, w, { kind: "dc++", id: "1" }, at)).toEqual({ ok: true, matched: 0 });
	});

	it.each([{ kind: "usenet", id: "1" }, { kind: "torrent", id: "" }, { kind: "dc++" }, undefined])("rejects %p without writing", async (d) => {
		const m = { findOneAndUpdate: jest.fn() };
		await expect(recordDownload(m, w, d, at)).rejects.toThrow(/download/);
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
		expect(() => validateDownload(d)).toThrow();
	});
});

describe("findCandidate", () => {
	const doc = { wanted: { lastSearch: { candidates: [{ id: "a", title: "A" }, { title: "no id" }, { id: "7", title: "B" }] } } };
	it("finds by id (numbers compared as strings), else null", () => {
		expect(findCandidate(doc, "a")).toEqual({ id: "a", title: "A" });
		expect(findCandidate(doc, 7)).toEqual({ id: "7", title: "B" });
		expect(findCandidate(doc, "zz")).toBeNull();
		expect(findCandidate(doc, undefined)).toBeNull();
		expect(findCandidate(null, "a")).toBeNull();
	});
	it("throws, rather than guess, when two stored candidates share the id", () => {
		const dup = { wanted: { lastSearch: { candidates: [{ id: "u", title: "A" }, { id: "u", title: "B" }] } } };
		expect(() => findCandidate(dup, "u")).toThrow(/ambiguous/);
	});
});

describe("searchNewWants", () => {
	const tick = () => new Promise((r) => setImmediate(r));
	it("calls the acquisition search with the ids", async () => {
		const broker = { call: jest.fn().mockResolvedValue({}) };
		searchNewWants(broker, { warn: jest.fn() }, ["a1"]);
		await tick();
		expect(broker.call).toHaveBeenCalledWith("autodownload.searchWantedComics", { ids: ["a1"] }, expect.objectContaining({ timeout: expect.any(Number) }));
	});
	it("does nothing without ids", async () => {
		const broker = { call: jest.fn() };
		searchNewWants(broker, { warn: jest.fn() }, []);
		await tick();
		expect(broker.call).not.toHaveBeenCalled();
	});
	it("does not throw when the service is missing or fails, and warns without credentials", async () => {
		const logger = { warn: jest.fn() };
		for (const call of [
			jest.fn().mockRejectedValue(Object.assign(new Error("x"), { name: "ServiceNotFoundError" })),
			jest.fn(() => { throw new Error("sync boom http://u:secretpw@h apiKey=SECRET"); }),
		]) {
			expect(() => searchNewWants({ call }, logger, ["a1"])).not.toThrow();
		}
		await tick();
		expect(logger.warn).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(logger.warn.mock.calls)).toContain("ServiceNotFoundError");
		expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret|SECRET|a1/i);
	});
	it("placeWant returns the id of a created want", async () => {
		const m = { findOne: () => ({ lean: async () => null }), create: jest.fn().mockResolvedValue({ _id: "abc" }) };
		expect(await placeWant(m, validateWant(req()), {})).toMatchObject({ state: "created", id: "abc" });
	});
});
