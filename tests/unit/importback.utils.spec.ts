import path from "path";
import { downloadFilter, fileImportFields, fulfilWantUpdate, importError, importIntoWant } from "../../utils/importback.utils";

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

describe("importIntoWant", () => {
	const download = { kind: "torrent", id: "C12F" };

	it("imports into the want's own doc and clears it; a second event changes nothing", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => fields);
		const res = await importIntoWant(m, download, "Saga 012 (2013).cbz", ROOT, extract);
		expect(res).toMatchObject({ ok: true, state: "imported" });
		expect(extract).toHaveBeenCalledWith(extracted.filePath);
		expect(m.findOneAndUpdate).toHaveBeenCalledWith(
			{ _id: "w1", "acquisition.source.wanted": true },
			fulfilWantUpdate(wantDoc(), fields),
			{ new: true }
		);
		expect(m.doc.acquisition.source.wanted).toBe(false);
		expect(m.doc.rawFileDetails.filePath).toBe(extracted.filePath);
		expect(m.doc.wanted.lastSearch.candidates).toEqual([]);
		expect(m.doc.wanted.download).toEqual(wantDoc().wanted.download);
		expect(m.doc.canonicalMetadata).toEqual(wantDoc().canonicalMetadata);

		const before = structuredClone(m.doc);
		expect(await importIntoWant(m, download, "Saga 012 (2013).cbz", ROOT, extract)).toEqual({ ok: true, state: "none" });
		expect(extract).toHaveBeenCalledTimes(1);
		expect(m.doc).toEqual(before);
	});

	it("finds a DC++ want by its bundle id as a string", async () => {
		const doc = wantDoc();
		doc.wanted.download = { kind: "dc++", id: "77", at: new Date(0) };
		const m = fakeModel(doc);
		const res = await importIntoWant(m, { kind: "dc++", id: 77 }, extracted.filePath, ROOT, async () => fields);
		expect(res.state).toBe("imported");
	});

	it("changes nothing for an unknown download", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn();
		expect(await importIntoWant(m, { kind: "torrent", id: "ffff" }, "x.cbz", ROOT, extract)).toEqual({ ok: true, state: "none" });
		expect(extract).not.toHaveBeenCalled();
		expect(m.findOneAndUpdate).not.toHaveBeenCalled();
	});

	it("keeps the want and records a pathless error when extraction fails", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => {
			throw new Error(`cannot read ${extracted.filePath}`);
		});
		expect(await importIntoWant(m, download, "Saga 012 (2013).cbz", ROOT, extract)).toEqual({ ok: false, state: "error" });
		expect(m.doc.acquisition.source.wanted).toBe(true);
		expect(m.doc.wanted.download.error).toBe("Import failed");
		expect(m.doc).not.toHaveProperty("rawFileDetails");
	});

	it("refuses a file outside the library without extracting, then a retry succeeds and clears the error", async () => {
		const m = fakeModel(wantDoc());
		const extract = jest.fn(async () => fields);
		expect((await importIntoWant(m, download, "../etc/passwd", ROOT, extract)).state).toBe("error");
		expect(extract).not.toHaveBeenCalled();
		expect(m.doc.wanted.download.error).toBe("Path is outside the allowed directory");

		expect((await importIntoWant(m, download, "Saga 012 (2013).cbz", ROOT, extract)).state).toBe("imported");
		expect(m.doc.wanted.download).not.toHaveProperty("error");
	});
});
