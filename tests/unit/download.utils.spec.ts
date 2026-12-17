import fs from "fs";
import os from "os";
import path from "path";
import {
	bundleCompleted,
	bundleDone,
	comicFileIn,
	envMs,
	isFinished,
	mapDownloadPath,
	parsePathMap,
	pickComicFile,
	verifyLanding,
} from "../../utils/download.utils";

/** A `queue_bundle_status` payload shaped like an AirDC++ queue bundle (field names from the AirDC++ API docs). */
const bundle = (over: any = {}) => ({
	id: 3264122101,
	name: "Saga 012 (2013).cbz",
	target: "/downloads/Saga 012 (2013).cbz",
	size: 52428800,
	type: { id: "file", str: "File" },
	status: { id: "completed", str: "Completed", completed: true, failed: false, hook_error: null },
	time_added: 1765900000,
	time_finished: 1765900300,
	...over,
});

describe("bundleCompleted", () => {
	it("returns the id as a string, the target and whether it is a folder", () => {
		expect(bundleCompleted(bundle())).toEqual({
			id: "3264122101",
			target: "/downloads/Saga 012 (2013).cbz",
			directory: false,
		});
		expect(bundleCompleted(bundle({ type: { id: "directory" }, target: "/downloads/Saga/" }))?.directory).toBe(true);
		expect(bundleCompleted(bundle({ type: undefined, target: "/downloads/Saga/" }))?.directory).toBe(true);
	});

	it.each([
		["shared", { id: "shared", completed: true }],
		["completed id without the flag", { id: "completed" }],
	])("accepts %s", (_n, status) => {
		expect(bundleCompleted(bundle({ status }))).not.toBeNull();
	});

	it.each([
		["downloading", { id: "queued", completed: false }],
		["downloaded, still validating", { id: "downloaded", completed: false }],
		["failed validation", { id: "validation_error", completed: false, failed: true }],
		["no status", undefined],
	])("ignores a bundle that is %s", (_n, status) => {
		expect(bundleDone(bundle({ status }))).toBe(false);
		expect(bundleCompleted(bundle({ status }))).toBeNull();
	});

	it("ignores a payload without an id or target", () => {
		expect(bundleCompleted(bundle({ id: undefined }))).toBeNull();
		expect(bundleDone(bundle({ target: undefined }))).toBe(true);
		expect(bundleCompleted(bundle({ target: undefined }))).toBeNull();
		expect(bundleCompleted(null)).toBeNull();
	});
});

describe("parsePathMap / mapDownloadPath", () => {
	it("parses 'from=>to', anything else is no map", () => {
		expect(parsePathMap(" /downloads => /comics/incoming ")).toEqual({ from: "/downloads", to: "/comics/incoming" });
		for (const raw of [undefined, "", "/downloads", "=>/comics", "/a=>/b=>/c"]) expect(parsePathMap(raw)).toBeNull();
	});

	it("rewrites the prefix on a path boundary, leaves other paths alone", () => {
		const map = { from: "/downloads/", to: "/comics/incoming" };
		expect(mapDownloadPath("/downloads/Saga/Saga 012.cbz", map)).toBe("/comics/incoming/Saga/Saga 012.cbz");
		expect(mapDownloadPath("/downloads", map)).toBe("/comics/incoming");
		expect(mapDownloadPath("/downloads2/x.cbz", map)).toBe("/downloads2/x.cbz");
		expect(mapDownloadPath("D:\\dl\\Saga\\x.cbz", { from: "D:\\dl", to: "/comics" })).toBe("/comics/Saga/x.cbz");
		expect(mapDownloadPath("/downloads/x.cbz", null)).toBe("/downloads/x.cbz");
	});
});

describe("pickComicFile", () => {
	it("picks the largest comic archive, ignoring other files", () => {
		expect(
			pickComicFile([
				{ name: "Saga/cover.jpg", size: 900 },
				{ name: "Saga/Saga 012.cbr", size: 100 },
				{ name: "Saga/Saga 012 (HD).CBZ", size: 300 },
				{ name: "Saga/Saga 012.cb7", size: 200 },
			])
		).toBe("Saga/Saga 012 (HD).CBZ");
	});

	it("returns null when there is no comic archive", () => {
		expect(pickComicFile([{ name: "Saga.pdf", size: 1 }])).toBeNull();
		expect(pickComicFile([])).toBeNull();
	});
});

describe("comicFileIn", () => {
	let root: string;
	beforeAll(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "dl-"));
		fs.mkdirSync(path.join(root, "Saga", "extras"), { recursive: true });
		fs.writeFileSync(path.join(root, "Saga", "nfo.txt"), "x".repeat(50));
		fs.writeFileSync(path.join(root, "Saga", "Saga 012.cbr"), "x".repeat(10));
		fs.writeFileSync(path.join(root, "Saga", "extras", "Saga 012 (HD).cbz"), "x".repeat(20));
		fs.mkdirSync(path.join(root, "Empty"));
	});
	afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

	it("finds the largest archive in a downloaded folder, recursively", async () => {
		expect(await comicFileIn(root, "Saga/")).toBe(path.join(root, "Saga", "extras", "Saga 012 (HD).cbz"));
	});

	it("returns null for a folder without archives, refuses one outside the root", async () => {
		expect(await comicFileIn(root, "Empty")).toBeNull();
		await expect(comicFileIn(root, "../")).rejects.toThrow("Path is outside the allowed directory");
	});
});

describe("verifyLanding", () => {
	const st = (size: number, mtimeMs = 1, file = true) => ({ isFile: () => file, size, mtimeMs });
	/** stat answers in turn from `seq` (null = ENOENT). */
	const deps = (...seq: any[]) => {
		const stat = jest.fn(async () => {
			const v = seq.length > 1 ? seq.shift() : seq[0];
			if (!v) throw Object.assign(new Error("ENOENT: /comics/x.cbz"), { code: "ENOENT" });
			return v;
		});
		return { stat, sleep: jest.fn(async () => undefined) };
	};
	const F = "/comics/Saga 012.cbz";

	it.each([
		["landed, size matches the client", F, 10, [st(10), st(10)], { ok: true }],
		["landed, client reports no size", F, undefined, [st(10), st(10)], { ok: true }],
		["missing", F, 10, [null], { ok: false, reason: "missing" }],
		["a folder", F, 10, [st(0, 1, false)], { ok: false, reason: "not-a-file" }],
		["not a comic archive", "/comics/Saga.pdf", 10, [st(10)], { ok: false, reason: "not-comic" }],
		["empty", F, undefined, [st(0)], { ok: false, reason: "empty" }],
		["size differs from the client's", F, 12, [st(10)], { ok: false, reason: "size-mismatch" }],
		["still growing", F, undefined, [st(10), st(11)], { ok: false, reason: "unstable" }],
		["still being written (mtime moved)", F, 10, [st(10, 1), st(10, 2)], { ok: false, reason: "unstable" }],
		["gone during the wait", F, 10, [st(10), null], { ok: false, reason: "unstable" }],
	])("%s", async (_n, file, expectedSize, seq, out) => {
		const d = deps(...(seq as any[]));
		expect(await verifyLanding(file as string, { expectedSize: expectedSize as any, stableMs: 2000 }, d)).toEqual(out);
	});

	it("waits stableMs between the two stats", async () => {
		const d = deps(st(10), st(10));
		await verifyLanding(F, { stableMs: 1500 }, d);
		expect(d.sleep).toHaveBeenCalledWith(1500);
		expect(d.stat).toHaveBeenCalledTimes(2);
	});
});

describe("isFinished", () => {
	const yes = { progress: true, state: true };
	it.each([
		["client yes, file missing", yes, { ok: false, reason: "missing" }, "waiting"],
		["client no, file landed", { progress: true, state: false }, { ok: true }, "not-complete"],
		["no client signal, file landed", {}, { ok: true }, "not-complete"],
		["both yes", yes, { ok: true }, "finished"],
		["client yes, file unstable", yes, { ok: false, reason: "unstable" }, "waiting"],
		["client yes, size mismatch", yes, { ok: false, reason: "size-mismatch" }, "waiting"],
		["client yes, not a comic", yes, { ok: false, reason: "not-comic" }, "no-comic"],
	])("%s -> %s", (_n, clientSignals, landing, out) => {
		expect(isFinished({ clientSignals, landing: landing as any })).toBe(out);
	});
});

describe("envMs", () => {
	it("reads a positive integer, else the default", () => {
		expect(envMs("X", 5, { X: "2000" })).toBe(2000);
		for (const X of [undefined, "", "0", "-1", "2.5", "abc"]) expect(envMs("X", 5, { X })).toBe(5);
	});
});
