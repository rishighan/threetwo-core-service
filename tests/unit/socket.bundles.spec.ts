const sockets: any[] = [];
jest.mock("../../shared/airdcpp.socket", () => ({
	__esModule: true,
	default: class {
		handlers: Record<string, (b: any) => void> = {};
		connected?: () => void;
		constructor() {
			sockets.push(this);
		}
		onConnected = (h: () => void) => (this.connected = h);
		connect = jest.fn(async () => this.connected?.());
		disconnect = jest.fn(async () => undefined);
		get = jest.fn();
		addListener = jest.fn(async (_m: string, ev: string, cb: any) => {
			this.handlers[ev] = cb;
		});
	},
}));
jest.mock("moleculer-io", () => ({}));
jest.mock("../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));

import { ServiceBroker } from "moleculer";
import SocketService from "../../services/socket.service";

const settings = {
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

	it("disconnects the watcher and clears the poll on stop", async () => {
		await broker.stop();
		expect(sockets[0].disconnect).toHaveBeenCalled();
		expect(svc.bundlePoll._destroyed).toBe(true);
	});
});
