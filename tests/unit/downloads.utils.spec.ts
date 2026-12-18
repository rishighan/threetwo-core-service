import {
	bundleRequest,
	bundleStatus,
	controlCall,
	controlDownload,
	fromBundle,
	fromTorrent,
	joinWants,
	listDownloads,
	wantsFilter,
} from "../../utils/downloads.utils";

const HASH = "a".repeat(40);
const torrent = { hash: HASH.toUpperCase(), name: "Saga 012", state: "downloading", progress: 0.5, size: 100, downloaded: 50, speed: 10, eta: 5.4, savePath: "/dl" };
const bundle = {
	id: 77,
	name: "Saga 013.cbz",
	size: 200,
	downloaded_bytes: 50,
	speed: 0,
	seconds_left: 0,
	priority: { id: 4, auto: true },
	status: { id: "queued", failed: false, downloaded: false, completed: false },
};
const want = (kind: string, id: string, format = "issue") => ({
	_id: `doc-${id}`,
	wanted: { source: "comicvine", volume: { name: "Saga" }, download: { kind, id } },
	canonicalMetadata: { title: { value: `Saga ${id}` }, format: { value: format } },
});

describe("fromTorrent", () => {
	it("maps an acquisition row; hash lowercased into the id, eta an integer", () => {
		expect(fromTorrent(torrent)).toEqual({
			id: `torrent:${HASH}`,
			client: "TORRENT",
			name: "Saga 012",
			status: "DOWNLOADING",
			progress: 0.5,
			size: 100,
			downloaded: 50,
			speed: 10,
			eta: 5,
			comicId: null,
			comicTitle: null,
			kind: null,
			source: null,
			canPause: true,
			canResume: false,
			canDelete: true,
		});
	});

	it.each([
		["queued", "QUEUED", true, false],
		["paused", "PAUSED", false, true],
		["completed", "COMPLETED", false, false],
		["failed", "FAILED", false, false],
		["weird", "UNKNOWN", false, false],
	])("state %s -> %s (pause %s, resume %s)", (state, status, canPause, canResume) => {
		expect(fromTorrent({ ...torrent, state })).toMatchObject({ status, canPause, canResume, canDelete: true });
	});

	it("unknown numbers are null, progress clamped", () => {
		expect(fromTorrent({ hash: HASH, state: "queued", progress: 3, eta: null })).toMatchObject({ progress: 1, size: null, eta: null, speed: null });
	});
});

describe("bundleStatus / fromBundle", () => {
	it.each([
		[{ status: { id: "download_error", failed: true } }, "FAILED"],
		[{ status: { id: "completion_validation_error" } }, "FAILED"],
		[{ status: { id: "shared", completed: true } }, "COMPLETED"],
		[{ status: { id: "downloaded", downloaded: true } }, "COMPLETED"],
		[{ status: { id: "queued" }, priority: { id: 0 } }, "PAUSED"],
		[{ status: { id: "queued" }, priority: { id: 1 } }, "PAUSED"],
		[{ status: { id: "queued" }, priority: { id: 4 }, speed: 5 }, "DOWNLOADING"],
		[{ status: { id: "queued" }, priority: { id: 4 }, speed: 0 }, "QUEUED"],
		[{ status: { id: "new" } }, "QUEUED"],
		[{ status: { id: "completion_validation_running" } }, "DOWNLOADING"],
		[{}, "UNKNOWN"],
	])("%j -> %s", (b, status) => {
		expect(bundleStatus(b)).toBe(status);
	});

	it("maps a queued bundle; progress from bytes, a zero eta is unknown", () => {
		expect(fromBundle(bundle)).toMatchObject({
			id: "dcpp:77",
			client: "DCPP",
			name: "Saga 013.cbz",
			status: "QUEUED",
			progress: 0.25,
			size: 200,
			downloaded: 50,
			eta: null,
			canPause: true,
			canResume: false,
			canDelete: true,
		});
	});

	it("a finished bundle is at progress 1; a paused one can resume", () => {
		expect(fromBundle({ ...bundle, status: { id: "shared", completed: true } })).toMatchObject({ progress: 1, canPause: false, canResume: false });
		expect(fromBundle({ ...bundle, priority: { id: 0 } })).toMatchObject({ status: "PAUSED", canPause: false, canResume: true });
	});
});

describe("joinWants", () => {
	const rows = [fromTorrent(torrent), fromBundle(bundle), fromBundle({ ...bundle, id: 99 })];

	it("joins by client kind and id; unmatched rows keep null comic fields", () => {
		const out = joinWants(rows, [want("torrent", HASH.toUpperCase(), "trade"), want("dc++", "77", "Single Issue")]);
		expect(out[0]).toMatchObject({ comicId: `doc-${HASH.toUpperCase()}`, kind: "trade", source: "comicvine" });
		// A format outside the want kinds is not reported as a kind.
		expect(out[1]).toMatchObject({ comicId: "doc-77", comicTitle: "Saga 77", kind: null });
		expect(out[2]).toMatchObject({ comicId: null, comicTitle: null, kind: null, source: null });
	});

	it("does not join a torrent want to a bundle with the same id", () => {
		expect(joinWants([fromBundle(bundle)], [want("torrent", "77")])[0].comicId).toBeNull();
	});

	it("falls back to the volume name for the title", () => {
		const doc = { ...want("dc++", "77"), canonicalMetadata: {} };
		expect(joinWants([fromBundle(bundle)], [doc])[0].comicTitle).toBe("Saga");
	});

	it("wantsFilter names the stored download ids", () => {
		expect(wantsFilter(rows)).toEqual({ "wanted.download.id": { $in: [HASH, "77", "99"] } });
	});
});

describe("listDownloads", () => {
	const model = (docs: any[] = []) => ({ find: jest.fn(() => ({ lean: async () => docs })) });

	it("merges both clients and joins wants", async () => {
		const call = jest.fn(async (a: string) => (a === "qbittorrent.listDownloads" ? [torrent] : [bundle]));
		const m = model([want("dc++", "77")]);
		const out = await listDownloads({ call }, m);
		expect(call.mock.calls.map((c) => c[0])).toEqual(["qbittorrent.listDownloads", "socket.listBundles"]);
		expect(out.map((r) => [r.id, r.comicId])).toEqual([
			[`torrent:${HASH}`, null],
			["dcpp:77", "doc-77"],
		]);
	});

	it("one client unreachable: returns the other's rows and warns with the code only", async () => {
		const warn = jest.fn();
		const call = jest.fn(async (a: string) => {
			if (a === "qbittorrent.listDownloads") throw Object.assign(new Error("http://user:secret@qb:8080 down"), { code: 502 });
			return [bundle];
		});
		const out = await listDownloads({ call, logger: { warn } }, model());
		expect(out.map((r) => r.id)).toEqual(["dcpp:77"]);
		expect(warn).toHaveBeenCalledWith("Downloads: qBittorrent unavailable (502)");
	});

	it("both unreachable: an empty list, no database read", async () => {
		const m = model();
		const out = await listDownloads({ call: jest.fn().mockRejectedValue(new Error("x")) }, m);
		expect(out).toEqual([]);
		expect(m.find).not.toHaveBeenCalled();
	});
});

describe("controlCall / controlDownload", () => {
	it("routes by id prefix", () => {
		expect(controlCall(`torrent:${HASH.toUpperCase()}`, "DELETE", true)).toEqual({
			action: "qbittorrent.control",
			params: { hash: HASH, op: "delete", deleteFiles: true },
		});
		expect(controlCall(`torrent:${"b".repeat(64)}`, "PAUSE").params).toMatchObject({ hash: "b".repeat(64), op: "pause" });
		expect(controlCall("dcpp:77", "RESUME")).toEqual({ action: "socket.controlBundle", params: { id: "77", op: "resume", deleteFiles: false } });
	});

	it.each([["magnet:abc"], ["torrent:xyz"], [`torrent:${"a".repeat(41)}`], ["dcpp:7a"], ["77"], [null]])("rejects id %p", (id) => {
		expect(() => controlCall(id, "PAUSE")).toThrow("id must be torrent:<40 or 64 hex hash> or dcpp:<bundle id>");
	});

	it("rejects an unknown action", () => {
		expect(() => controlCall("dcpp:1", "STOP")).toThrow("action must be one of PAUSE|RESUME|DELETE");
	});

	it("calls the client and returns true; a failure is a fixed message", async () => {
		const call = jest.fn().mockResolvedValueOnce({ ok: true });
		await expect(controlDownload({ call }, "dcpp:77", "PAUSE")).resolves.toBe(true);
		expect(call).toHaveBeenCalledWith("socket.controlBundle", { id: "77", op: "pause", deleteFiles: false });
		call.mockRejectedValueOnce(Object.assign(new Error("ws://admin:pw@host"), { code: 503 }));
		await expect(controlDownload({ call }, "dcpp:77", "RESUME")).rejects.toThrow(/^Could not resume the download \(503\)$/);
	});
});

describe("bundleRequest", () => {
	it("maps ops to AirDC++ priority and remove", () => {
		expect(bundleRequest("77", "pause")).toEqual({ path: "queue/bundles/77/priority", body: { priority: 0 } });
		expect(bundleRequest(77, "resume")).toEqual({ path: "queue/bundles/77/priority", body: { priority: -1 } });
		expect(bundleRequest("77", "delete")).toEqual({ path: "queue/bundles/77/remove", body: { remove_finished: false } });
	});

	it("rejects a non-numeric id or unknown op", () => {
		expect(() => bundleRequest("1/../x", "pause")).toThrow("bundle id must be a number");
		expect(() => bundleRequest("1", "stop")).toThrow("op must be one of pause|resume|delete");
	});
});
