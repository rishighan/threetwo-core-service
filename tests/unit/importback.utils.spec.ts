import path from "path";
import {
	downloadFilter,
	fileImportFields,
	fulfilWantUpdate,
	importError,
	importIntoWant,
	ALREADY_IN_LIBRARY,
	FILE_NOT_FOUND,
	listDownloadWants,
	NO_COMIC_FILE,
} from "../../utils/importback.utils";
import { REINDEX } from "../../utils/wanted.utils";

const ROOT = path.resolve("/comics");
const extracted = {
	name: "Saga 012 (2013)",
	filePath: path.join(ROOT, "Saga 012 (2013).cbz"),
	fileSize: 10,
	extension: ".cbz",
	mimeType: "application/zip",
	containedIn: ROOT,
	cover: { filePath: "/userdata/covers/saga.jpg" },
	comicInfoJSON: { series: ["Saga"] },
};
const fields = fileImportFields(extracted, { number: "12" });

describe("downloadFilter", () => {
	it.each([
		[{ kind: "dc++", id: 77 }, "77"],
		[{ kind: "dc++", id: "AbC" }, "AbC"],
		[{ kind: "torrent", id: "C12F" }, "c12f"],
	])("matches %p by its stored id %s, only while wanted", (download, id) => {
		expect(downloadFilter(download)).toEqual({
			"wanted.download.kind": (download as any).kind,
			"wanted.download.id": id,
			"acquisition.source.wanted": true,
		});
	});

	it("rejects a malformed download", () => {
		expect(() => downloadFilter({ kind: "usenet", id: "1" })).toThrow(/download/);
	});
});

describe("fileImportFields", () => {
	it("is what the library import writes for a file", () => {
		expect(fields).toEqual({
			importStatus: { isImported: true, tagged: false, matchedResult: { score: "0" } },
			rawFileDetails: {
				name: extracted.name,
				filePath: extracted.filePath,
				fileSize: 10,
				extension: ".cbz",
				mimeType: "application/zip",
				containedIn: ROOT,
				cover: extracted.cover,
			},
			inferredMetadata: { issue: { number: "12" } },
			comicInfo: { series: ["Saga"] },
		});
	});
});

describe("fulfilWantUpdate", () => {
	it("sets the file, clears the flag and the pick list, keeps everything else", () => {
		const u = fulfilWantUpdate({ wanted: { lastSearch: { outcome: "found" } } }, fields);
		expect(u.$set).toEqual({
			importStatus: fields.importStatus,
			rawFileDetails: fields.rawFileDetails,
			inferredMetadata: fields.inferredMetadata,
			"sourcedMetadata.comicInfo": { series: ["Saga"] },
			"acquisition.source.wanted": false,
			"wanted.lastSearch.candidates": [],
		});
		expect(u.$unset).toEqual({ "wanted.download.error": "" });
		const touched = Object.keys({ ...u.$set, ...u.$unset }).join(" ");
		expect(touched).not.toMatch(/canonicalMetadata|wanted\.download\.(id|kind|at)|sourcedMetadata\.comicvine/);
	});

	it("does not set candidates inside a null lastSearch", () => {
		expect(fulfilWantUpdate({ wanted: { lastSearch: null } }, fields).$set).not.toHaveProperty(["wanted.lastSearch.candidates"]);
	});
});

describe("importError", () => {
	it("keeps only known messages without a path", () => {
		expect(importError(new Error("Path is outside the allowed directory"))).toBe("Path is outside the allowed directory");
		expect(importError(new Error("ENOENT: /comics/secret/x.cbz"))).toBe("Import failed");
		expect(importError(undefined)).toBe("Import failed");
	});
});

/** A fake Comic model holding one doc; findOneAndUpdate applies $set/$unset when the filter matches. */
const fakeModel = (doc: any) => {
	const matches = (f: any) =>
		Object.entries(f).every(([k, v]) => k.split(".").reduce((o: any, p) => o?.[p], doc) === v);
	const apply = (u: any) => {
		for (const [k, v] of Object.entries(u.$set ?? {})) {
			const keys = k.split(".");
			const last = keys.pop() as string;
			keys.reduce((o: any, p) => (o[p] ??= {}), doc)[last] = v;
		}
		for (const k of Object.keys(u.$unset ?? {})) {
			const keys = k.split(".");
			const last = keys.pop() as string;
			const parent = keys.reduce((o: any, p) => o?.[p], doc);
			if (parent) delete parent[last];
		}
	};
	return {
		doc,
		findOne: jest.fn((f: any) => ({ lean: async () => (matches(f) ? structuredClone(doc) : null) })),
		// Another record holding the file: none unless a test says so.
		exists: jest.fn(async (): Promise<any> => null),
		findOneAndUpdate: jest.fn(async (f: any, u: any) => {
			if (!matches(f)) return null;
			apply(u);
			return doc;
		}),
	};
};

const wantDoc = () => ({
	_id: "w1",
	acquisition: { source: { wanted: true } },
	canonicalMetadata: { title: { value: "Saga #12" } },
	sourcedMetadata: { comicvine: { id: 12 } },
	wanted: {
		source: "comicvine",
		volume: { id: 4050 },
		issue: { id: 12, issueNumber: "12" },
		lastSearch: { outcome: "found", candidates: [{ id: "c1" }] },
		download: { kind: "torrent", id: "c12f", at: new Date(0) },
	},
});

const landed = async () => ({ ok: true as const });
/** importIntoWant with complete client signals and a landed file unless `over` says otherwise. */
const run = (m: any, download: unknown, file: string | null, extract: any, over: any = {}) =>
	importIntoWant(m, { download, file, signals: { progress: true, state: true }, ...over.d }, {
		root: ROOT,
		extract,
		verify: landed,
		waitMs: 30 * 60_000,
		...over.deps,
	});

describe("importIntoWant", () => {
	const download = { kind: "torrent", id: "C12F" };

	it("imports into the want's own doc and clears it; a second event changes nothing", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => fields);
		const res = await run(m, download, "Saga 012 (2013).cbz", extract);
		expect(res).toMatchObject({ ok: true, state: "imported" });
		expect(extract).toHaveBeenCalledWith(extracted.filePath);
		expect(m.findOneAndUpdate).toHaveBeenCalledWith(
			{ _id: "w1", "acquisition.source.wanted": true },
			fulfilWantUpdate(wantDoc(), fields),
			REINDEX
		);
		expect(m.doc.acquisition.source.wanted).toBe(false);
		expect(m.doc.rawFileDetails.filePath).toBe(extracted.filePath);
		expect(m.doc.wanted.lastSearch.candidates).toEqual([]);
		expect(m.doc.wanted.download).toEqual(wantDoc().wanted.download);
		expect(m.doc.canonicalMetadata).toEqual(wantDoc().canonicalMetadata);

		const before = structuredClone(m.doc);
		expect(await run(m, download, "Saga 012 (2013).cbz", extract)).toEqual({ ok: true, state: "none" });
		expect(extract).toHaveBeenCalledTimes(1);
		expect(m.doc).toEqual(before);
	});

	it("every write (waiting, error, import) returns the updated doc so the index sees it", async () => {
		const m = fakeModel(wantDoc());
		const notLanded = async () => ({ ok: false as const, reason: "missing" as const });
		await run(m, download, "Saga 012 (2013).cbz", jest.fn(), { deps: { verify: notLanded } });
		await run(m, download, null, jest.fn());
		await run(m, download, "Saga 012 (2013).cbz", async () => fields);
		expect(m.findOneAndUpdate).toHaveBeenCalledTimes(3);
		for (const call of m.findOneAndUpdate.mock.calls as any[]) expect(call[2]).toBe(REINDEX);
	});

	it("finds a DC++ want by its bundle id as a string", async () => {
		const doc = wantDoc();
		doc.wanted.download = { kind: "dc++", id: "77", at: new Date(0) };
		const m = fakeModel(doc);
		const res = await run(m, { kind: "dc++", id: 77 }, extracted.filePath, async () => fields);
		expect(res.state).toBe("imported");
	});

	it("changes nothing for an unknown download", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn();
		expect(await run(m, { kind: "torrent", id: "ffff" }, "x.cbz", extract)).toEqual({ ok: true, state: "none" });
		expect(extract).not.toHaveBeenCalled();
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
	});

	it("keeps the want and records a pathless error when extraction fails", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => {
			throw new Error(`cannot read ${extracted.filePath}`);
		});
		expect(await run(m, download, "Saga 012 (2013).cbz", extract)).toEqual({ ok: false, state: "error", reason: "Import failed" });
		expect(m.doc.acquisition.source.wanted).toBe(true);
		expect(m.doc.wanted.download.error).toBe("Import failed");
		expect(m.doc).not.toHaveProperty("rawFileDetails");
	});

	it("refuses a file outside the library without extracting, then a retry succeeds and clears the error", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => fields);
		expect((await run(m, download, "../etc/passwd", extract)).state).toBe("error");
		expect(extract).not.toHaveBeenCalled();
		expect(m.doc.wanted.download.error).toBe("Path is outside the allowed directory");

		expect((await run(m, download, "Saga 012 (2013).cbz", extract)).state).toBe("imported");
		expect(m.doc.wanted.download).not.toHaveProperty("error");
	});

	it("records 'no comic file' when the download holds no archive (file null)", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn();
		expect(await run(m, download, null, extract)).toEqual({ ok: false, state: "error", reason: NO_COMIC_FILE });
		expect(extract).not.toHaveBeenCalled();
		expect(m.doc.acquisition.source.wanted).toBe(true);
		expect(m.doc.wanted.download.error).toBe(NO_COMIC_FILE);
	});
});

describe("importIntoWant: client signals AND a landed file", () => {
	const download = { kind: "torrent", id: "c12f" };
	const T0 = new Date("2026-12-17T10:00:00Z");
	const at = (min: number) => new Date(T0.getTime() + min * 60_000);

	it("does nothing (not even a lookup) when a client signal is not complete", async () => {
		const m = fakeModel(wantDoc());
		const verify = jest.fn(landed);
		const res = await run(m, download, "Saga 012 (2013).cbz", jest.fn(), { d: { signals: { progress: true, state: false } }, deps: { verify } });
		expect(res).toEqual({ ok: true, state: "not-complete" });
		expect(m.findOne).not.toHaveBeenCalled();
		expect(verify).not.toHaveBeenCalled();
		expect(await run(m, download, "x.cbz", jest.fn(), { d: { signals: {} } })).toEqual({ ok: true, state: "not-complete" });
	});

	it("waits while the file has not landed, passes the client size, then imports once it has", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => fields);
		const verify = jest.fn(async () => ({ ok: false as const, reason: "unstable" as const }));
		const waiting = await run(m, download, "Saga 012 (2013).cbz", extract, { d: { size: 10 }, deps: { verify, now: T0 } });
		expect(waiting).toEqual({ ok: true, state: "waiting", reason: "unstable" });
		expect(verify).toHaveBeenCalledWith(extracted.filePath, 10);
		expect(extract).not.toHaveBeenCalled();
		expect(m.doc.acquisition.source.wanted).toBe(true);
		expect(m.doc.wanted.download.completedAt).toEqual(T0);
		expect(m.doc.wanted.download).not.toHaveProperty("error");

		expect((await run(m, download, "Saga 012 (2013).cbz", extract, { deps: { now: at(5) } })).state).toBe("imported");
		expect(m.doc.acquisition.source.wanted).toBe(false);
	});

	it("gives up after the wait with a pathless FILE_NOT_FOUND", async () => {
		const m = fakeModel(wantDoc());
		const verify = async () => ({ ok: false as const, reason: "missing" as const });
		await run(m, download, "Saga 012 (2013).cbz", jest.fn(), { deps: { verify, now: T0 } });
		expect((await run(m, download, "Saga 012 (2013).cbz", jest.fn(), { deps: { verify, now: at(29) } })).state).toBe("waiting");
		expect(m.doc.wanted.download.completedAt).toEqual(T0);
		const res = await run(m, download, "Saga 012 (2013).cbz", jest.fn(), { deps: { verify, now: at(31) } });
		expect(res).toEqual({ ok: false, state: "error", reason: FILE_NOT_FOUND });
		expect(m.doc.wanted.download.error).toBe(FILE_NOT_FOUND);
		expect(m.doc.acquisition.source.wanted).toBe(true);
	});

	it("records 'no comic file' when the landed file is not a comic archive", async () => {
		const m = fakeModel(wantDoc());
		const verify = async () => ({ ok: false as const, reason: "not-comic" as const });
		expect((await run(m, download, "Saga.pdf", jest.fn(), { deps: { verify } })).reason).toBe(NO_COMIC_FILE);
	});

	it("does not import a file another record already holds (e.g. a library import ran first)", async () => {
		const m = fakeModel(wantDoc());
		m.exists.mockResolvedValueOnce({ _id: "other" });
		const extract = jest.fn();
		const res = await run(m, download, "Saga 012 (2013).cbz", extract);
		expect(m.exists).toHaveBeenCalledWith({ "rawFileDetails.filePath": extracted.filePath, _id: { $ne: "w1" } });
		expect(res).toEqual({ ok: false, state: "error", reason: ALREADY_IN_LIBRARY });
		expect(extract).not.toHaveBeenCalled();
		expect(m.doc).not.toHaveProperty("rawFileDetails");
	});
});

describe("listDownloadWants", () => {
	it("asks for still-wanted downloads of a kind without an import error, capped, and returns { id, _id }", async () => {
		const limit = jest.fn(() => ({ lean: async () => [{ _id: { toString: () => "w1" }, wanted: { download: { id: "c12f" } } }] }));
		const model = { find: jest.fn(() => ({ limit })) };
		expect(await listDownloadWants(model, "torrent", 5000)).toEqual([{ id: "c12f", _id: "w1" }]);
		expect(model.find).toHaveBeenCalledWith(
			{ "wanted.download.kind": "torrent", "acquisition.source.wanted": true, "wanted.download.error": null },
			{ "wanted.download.id": 1 }
		);
		expect(limit).toHaveBeenCalledWith(100);
		await expect(listDownloadWants(model, "usenet")).rejects.toThrow(/download.kind/);
	});
});
