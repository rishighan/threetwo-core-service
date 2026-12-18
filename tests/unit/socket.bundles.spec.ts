const sockets: any[] = [];
// Each queued function answers one connect(); with none queued, connect succeeds.
const connects: Array<() => Promise<any>> = [];
jest.mock("../../shared/airdcpp.socket", () => ({
	__esModule: true,
	default: class {
		handlers: Record<string, (b: any) => void> = {};
		connected?: () => void;
		disconnected?: () => void;
		up = false;
		constructor(public config: any) {
			sockets.push(this);
		}
		onConnected = (h: () => void) => (this.connected = h);
		onDisconnected = (h: () => void) => (this.disconnected = h);
		isConnected = () => this.up;
		connect = jest.fn(async () => {
			const answer = connects.shift();
			if (answer) return answer();
			this.up = true;
			this.connected?.();
		});
		disconnect = jest.fn(async () => {
			this.up = false;
		});
		get = jest.fn();
		post = jest.fn();
		addListener = jest.fn(async (_m: string, ev: string, cb: any) => {
			this.handlers[ev] = cb;
		});
	},
}));
jest.mock("moleculer-io", () => ({}));
jest.mock("../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));

import { ServiceBroker } from "moleculer";
import SocketService from "../../services/socket.service";

const settings: Record<string, any> = {
	"acquisition.airdcpp.protocol": "ws",
	"acquisition.airdcpp.hostname": "dc.local",
	"acquisition.airdcpp.port": 5600,
	"acquisition.airdcpp.username": "admin",
	"acquisition.airdcpp.password": "pw",
};
const done = {
	id: 77,
	target: "/downloads/Saga 012.cbz",
	size: 52428800,
	type: { id: "file" },
	status: { id: "completed", completed: true },
};

describe("socket service: finished AirDC++ bundles", () => {
	const importDownloadedComic = jest.fn(async () => ({ ok: true, state: "imported" }));
	const listDownloadWants = jest.fn(async (): Promise<any[]> => []);
	let svc: any;
	const broker = new ServiceBroker({ logger: false });
	const env = process.env.DOWNLOAD_PATH_MAP;
	beforeAll(async () => {
		process.env.DOWNLOAD_PATH_MAP = "/downloads=>/comics/incoming";
		broker.createService({ name: "settings", actions: { get: () => settings } });
		broker.createService({ name: "library", actions: { importDownloadedComic, listDownloadWants } });
		svc = broker.createService(SocketService as any);
		svc.io = { on: jest.fn(), of: () => ({ emit: jest.fn(), on: jest.fn() }) };
		await broker.start();
		await new Promise((r) => setImmediate(r));
	});
	afterAll(async () => {
		process.env.DOWNLOAD_PATH_MAP = env;
		await broker.stop();
	});

	const params = (i: number) => (importDownloadedComic.mock.calls[i] as any)[0].params;

	it("listens once per connection; a completed event plus a completed fetch -> import, path mapped", async () => {
		const s = sockets[0];
		expect(sockets).toHaveLength(1);
		expect(s.addListener).toHaveBeenCalledTimes(1);
		expect(s.addListener).toHaveBeenCalledWith("queue", "queue_bundle_status", expect.any(Function));

		s.get.mockResolvedValueOnce(done);
		await s.handlers.queue_bundle_status({ id: 77, status: { id: "completed", completed: true } });
		expect(s.get).toHaveBeenCalledWith("queue/bundles/77");
		expect(params(0)).toEqual({
			download: { kind: "dc++", id: "77" },
			file: "/comics/incoming/Saga 012.cbz",
			size: 52428800,
			signals: { event: true, bundle_fetch: true },
		});
	});

	it("does not import when the fetched bundle is not complete, or the event is not", async () => {
		const s = sockets[0];
		s.get.mockResolvedValueOnce({ ...done, status: { id: "downloaded", completed: false } });
		await s.handlers.queue_bundle_status(done);
		s.get.mockResolvedValueOnce(null);
		await s.handlers.queue_bundle_status(done);
		await s.handlers.queue_bundle_status({ ...done, status: { id: "queued", completed: false } });
		expect(importDownloadedComic).toHaveBeenCalledTimes(1);
	});

	it("the poll re-checks each DC++ want against its fetched bundle", async () => {
		const s = sockets[0];
		listDownloadWants.mockResolvedValueOnce([{ id: "77" }, { id: "78" }]);
		s.get.mockResolvedValueOnce(done).mockResolvedValueOnce({ ...done, id: 78, status: { id: "queued" } });
		await svc.pollBundles();
		expect(listDownloadWants).toHaveBeenCalledWith(expect.objectContaining({ params: { kind: "dc++" } }));
		expect(importDownloadedComic).toHaveBeenCalledTimes(2);
		expect(params(1).signals).toEqual({ bundle_fetch: true });
	});

	it("imports a bundle seen by the event and the poll at the same time once", async () => {
		importDownloadedComic.mockClear();
		await Promise.all([svc.importBundle(done, { event: true }), svc.importBundle(done, { bundle_fetch: true })]);
		expect(importDownloadedComic).toHaveBeenCalledTimes(1);
		await svc.importBundle(done, { bundle_fetch: true });
		expect(importDownloadedComic).toHaveBeenCalledTimes(2);
	});

	describe("listBundles / controlBundle (Downloads)", () => {
		it("lists the queue over the watcher socket", async () => {
			const s = sockets[0];
			s.get.mockResolvedValueOnce([done]);
			await expect(broker.call("socket.listBundles")).resolves.toEqual([done]);
			expect(s.get).toHaveBeenLastCalledWith("queue/bundles/0/500");
		});

		it("pauses, resumes and deletes by priority and remove", async () => {
			const s = sockets[0];
			s.post.mockResolvedValue({});
			await broker.call("socket.controlBundle", { id: "77", op: "pause" });
			await broker.call("socket.controlBundle", { id: "77", op: "resume" });
			await broker.call("socket.controlBundle", { id: "77", op: "delete", deleteFiles: true });
			expect(s.post.mock.calls).toEqual([
				["queue/bundles/77/priority", { priority: 0 }],
				["queue/bundles/77/priority", { priority: -1 }],
				["queue/bundles/77/remove", { remove_finished: true }],
			]);
		});

		it("rejects a bad id or op before calling AirDC++", async () => {
			const s = sockets[0];
			s.post.mockClear();
			await expect(broker.call("socket.controlBundle", { id: "../x", op: "pause" })).rejects.toMatchObject({ code: 422 });
			await expect(broker.call("socket.controlBundle", { id: "77", op: "stop" })).rejects.toMatchObject({ code: 422 });
			expect(s.post).not.toHaveBeenCalled();
		});

		it("an AirDC++ failure becomes a fixed message without the host or login", async () => {
			const s = sockets[0];
			s.get.mockRejectedValueOnce({ code: 401, message: "ws://admin:pw@dc.local:5600 refused" });
			const err: any = await broker.call("socket.listBundles").catch((e) => e);
			expect(err.message).toBe("AirDC++ request failed (401)");
			expect(JSON.stringify(err)).not.toMatch(/pw|dc\.local/);
		});

		it("says unavailable when the watcher socket is not connected", async () => {
			const s = sockets[0];
			s.up = false;
			await expect(broker.call("socket.listBundles")).rejects.toMatchObject({ code: 503, message: "AirDC++ is not connected" });
			s.up = true;
		});
	});

	describe("recovery", () => {
		let timer: jest.SpyInstance;
		let warn: jest.SpyInstance;
		beforeEach(() => {
			timer = jest.spyOn(global, "setTimeout");
			warn = jest.spyOn(svc.logger, "warn");
		});
		afterEach(() => {
			timer.mockRestore();
			warn.mockRestore();
		});
		/** The delay of the last reconnect the watcher scheduled; runs it and lets it connect. */
		const runRetry = async () => {
			const [cb, ms] = timer.mock.calls.filter(([f]) => String(f).includes("watchBundles")).pop()!;
			await (cb as () => Promise<void>)();
			return ms;
		};
		const current = () => sockets[sockets.length - 1];

		it("a closed socket is replaced from fresh settings once, however often the close is seen", async () => {
			const old = current();
			settings["acquisition.airdcpp.hostname"] = "dc2.local";
			old.disconnected();
			old.disconnected();
			expect(old.disconnect).toHaveBeenCalledTimes(1);
			expect(svc.bundleSocket).toBeUndefined();
			expect(await runRetry()).toBe(5000);
			const s = current();
			expect(s).not.toBe(old);
			expect(s.config.hostname).toBe("dc2.local:5600");
			expect(s.addListener).toHaveBeenCalledTimes(1);
			// A late connect of the replaced socket adds no second listener.
			old.connected();
			expect(old.addListener).toHaveBeenCalledTimes(1);
			expect(svc.bundleSocket).toBe(s);
		});

		it("a refused login backs off (5 s, 10 s), logs only the code, and recovers", async () => {
			connects.push(() => Promise.reject({ code: 401, message: "Invalid password pw" }));
			current().disconnected();
			expect(await runRetry()).toBe(5000);
			expect(await runRetry()).toBe(10000);
			expect(current().addListener).toHaveBeenCalledTimes(1);
			const lines = warn.mock.calls.map(([l]) => l).join("\n");
			expect(lines).toContain("(401)");
			expect(lines).not.toMatch(/pw|dc2|admin/);
		});

		it("the poll rebuilds a dead socket, or one whose settings changed, instead of polling it", async () => {
			listDownloadWants.mockClear();
			current().up = false;
			await svc.pollBundles();
			expect(svc.bundleSocket).toBeUndefined();
			await runRetry();
			settings["acquisition.airdcpp.password"] = "pw2";
			await svc.pollBundles();
			expect(svc.bundleSocket).toBeUndefined();
			await runRetry();
			expect(current().config.password).toBe("pw2");
			expect(warn.mock.calls.map(([l]) => l)).toEqual([
				expect.stringContaining("(not connected)"),
				expect.stringContaining("(settings changed)"),
			]);
			expect(listDownloadWants).not.toHaveBeenCalled();
			await svc.pollBundles();
			expect(listDownloadWants).toHaveBeenCalledTimes(1);
		});
	});

	it("disconnects the watcher and clears the poll on stop", async () => {
		const s = sockets[sockets.length - 1];
		await broker.stop();
		expect(s.disconnect).toHaveBeenCalled();
		expect(svc.bundlePoll._destroyed).toBe(true);
	});
});
