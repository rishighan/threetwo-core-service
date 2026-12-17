// Short-lived AirDC++ sockets are closed when their call is done, so none is left reconnecting.
const sockets: any[] = [];
// What the next AirDC++ calls answer; each test sets it before its call.
const next: { get?: () => Promise<any>; post?: () => Promise<any> } = {};
jest.mock("../../shared/airdcpp.socket", () => ({
	__esModule: true,
	default: class {
		constructor(_c: object, public overrides: object = {}) {
			sockets.push(this);
		}
		onConnected = jest.fn();
		onDisconnected = jest.fn();
		connect = jest.fn(async () => undefined);
		disconnect = jest.fn(async () => undefined);
		get = jest.fn(async () => (next.get ? next.get() : []));
		post = jest.fn(async () => (next.post ? next.post() : { id: 9 }));
		addListener = jest.fn(async () => undefined);
	},
}));
jest.mock("moleculer-io", () => ({}));
jest.mock("../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));

import { ServiceBroker } from "moleculer";
import SocketService, { SEARCH_SOCKET_MS } from "../../services/socket.service";
import AirDCPPService from "../../services/airdcpp.service";

const settings = {
	"acquisition.airdcpp.protocol": "ws",
	"acquisition.airdcpp.hostname": "dc.local",
	"acquisition.airdcpp.port": 5600,
	"acquisition.airdcpp.username": "admin",
	"acquisition.airdcpp.password": "pw",
};

describe("short-lived AirDC++ sockets", () => {
	const broker = new ServiceBroker({ logger: false });
	const applyAirDCPPDownloadMetadata = jest.fn(async () => ({ _id: "c1" }));
	beforeAll(async () => {
		broker.createService({ name: "settings", actions: { get: () => settings } });
		broker.createService({ name: "library", actions: { applyAirDCPPDownloadMetadata, listDownloadWants: () => [] } });
		const svc: any = broker.createService(SocketService as any);
		svc.io = { on: jest.fn(), of: () => ({ emit: jest.fn(), on: jest.fn() }) };
		broker.createService(AirDCPPService as any);
		await broker.start();
	});
	afterAll(() => broker.stop());
	const last = () => sockets[sockets.length - 1];

	it("only the bundle watcher turns the library's reconnect off (it reconnects itself)", () => {
		expect(sockets[0].overrides).toEqual({ autoReconnect: false });
		expect(sockets.slice(1).every((s) => Object.keys(s.overrides).length === 0)).toBe(true);
	});

	it("getHubs disconnects after success and after failure", async () => {
		await broker.call("airdcpp.getHubs");
		expect(last().disconnect).toHaveBeenCalledTimes(1);
		next.get = async () => Promise.reject(new Error("down"));
		await expect(broker.call("airdcpp.getHubs")).rejects.toThrow("down");
		delete next.get;
		expect(last().disconnect).toHaveBeenCalledTimes(1);
	});

	it("download disconnects after success and after failure", async () => {
		next.post = async () => ({ bundle_info: { id: 5 } });
		await expect(broker.call("socket.download", { searchInstanceId: 9, resultId: "r1" })).resolves.toEqual({ bundleId: 5, comic: { _id: "c1" } });
		expect(last().disconnect).toHaveBeenCalledTimes(1);
		next.post = async () => ({});
		await expect(broker.call("socket.download", { searchInstanceId: 9, resultId: "r1" })).rejects.toThrow("Download failed");
		expect(last().disconnect).toHaveBeenCalledTimes(1);
		delete next.post;
	});

	it("search keeps its socket for SEARCH_SOCKET_MS, and disconnects at once on failure", async () => {
		const timer = jest.spyOn(global, "setTimeout");
		await expect(broker.call("socket.search", { query: {} })).resolves.toEqual({ searchInstanceId: 9 });
		const s = last();
		expect(s.disconnect).not.toHaveBeenCalled();
		const close = timer.mock.calls.find(([, ms]) => ms === SEARCH_SOCKET_MS)![0] as () => void;
		close();
		expect(s.disconnect).toHaveBeenCalledTimes(1);
		timer.mockRestore();

		next.post = async () => Promise.reject(new Error("down"));
		await expect(broker.call("socket.search", { query: {} })).rejects.toThrow("Search failed");
		expect(last().disconnect).toHaveBeenCalledTimes(1);
		delete next.post;
	});
});
