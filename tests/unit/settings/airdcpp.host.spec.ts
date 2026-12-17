import { ServiceBroker } from "moleculer";
import { resolveAirDCPPHost } from "../../../utils/airdcpp.host";

const settings = {
	"acquisition.airdcpp.protocol": "https",
	"acquisition.airdcpp.hostname": "dc.local",
	"acquisition.airdcpp.port": 5601,
	"acquisition.airdcpp.username": "u",
	"acquisition.airdcpp.password": "p",
};

describe("resolveAirDCPPHost", () => {
	it("uses a supplied host without calling settings.get", async () => {
		const call = jest.fn();
		const host = { protocol: "http", hostname: "h", port: "1", username: "a", password: "b" };
		expect(await resolveAirDCPPHost({ call } as any, host)).toBe(host);
		expect(call).not.toHaveBeenCalled();
	});

	it("builds the host from settings when none is supplied", async () => {
		const call = jest.fn().mockResolvedValue(settings);
		const h = await resolveAirDCPPHost({ call } as any);
		expect(call).toHaveBeenCalledWith("settings.get", {
			keys: expect.arrayContaining([
				"acquisition.airdcpp.protocol",
				"acquisition.airdcpp.hostname",
				"acquisition.airdcpp.port",
				"acquisition.airdcpp.username",
				"acquisition.airdcpp.password",
			]),
		});
		expect(h).toEqual({
			protocol: "https",
			hostname: "dc.local",
			port: "5601",
			username: "u",
			password: "p",
		});
	});
});

describe("airdcpp.getHubs without host", () => {
	it("resolves the host through resolveAirDCPPHost", async () => {
		jest.resetModules();
		const resolve = jest.fn().mockResolvedValue({
			protocol: "http", hostname: "h", port: "1", username: "a", password: "b",
		});
		const connect = jest.fn().mockResolvedValue(undefined);
		const get = jest.fn().mockResolvedValue([{ id: 1 }]);
		jest.doMock("../../../utils/airdcpp.host", () => ({ resolveAirDCPPHost: resolve }));
		jest.doMock("../../../shared/airdcpp.socket", () => ({
			__esModule: true,
			default: jest.fn().mockImplementation(() => ({ connect, get, disconnect: async () => undefined })),
		}));
		const AirDCPPService = require("../../../services/airdcpp.service").default;
		const broker = new ServiceBroker({ logger: false });
		broker.createService(AirDCPPService);
		await broker.start();
		const res = await broker.call("airdcpp.getHubs", {});
		expect(resolve).toHaveBeenCalledWith(expect.anything());
		expect(res).toEqual([{ id: 1 }]);
		await broker.stop();
	});
});

describe("socket.search params", () => {
	it("declares no client-controllable config param", () => {
		jest.resetModules();
		jest.doMock("../../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));
		jest.doMock("@socket.io/redis-adapter", () => ({ createAdapter: jest.fn() }));
		jest.doMock("moleculer-io", () => ({ name: "io", settings: {}, actions: {} }));
		const SocketService = require("../../../services/socket.service").default;
		const broker = new ServiceBroker({ logger: false });
		const svc: any = broker.createService(SocketService);
		expect(svc.schema.actions.search.params.config).toBeUndefined();
		expect(svc.schema.actions.listenFileProgress.params.config).toBeUndefined();
	});
});

describe("resolveAirDCPPHost unconfigured guard", () => {
	it("throws NOT_CONFIGURED naming only the key when hostname is unset", async () => {
		const call = jest.fn().mockResolvedValue({ ...settings, "acquisition.airdcpp.hostname": undefined });
		const err: any = await resolveAirDCPPHost({ call } as any).catch((e) => e);
		expect(err.type).toBe("NOT_CONFIGURED");
		expect(err.code).toBe(422);
		expect(err.message).toBe("AirDC++ not configured (acquisition.airdcpp.hostname)");
	});
	it("treats an empty hostname as unset", async () => {
		const call = jest.fn().mockResolvedValue({ ...settings, "acquisition.airdcpp.hostname": "" });
		await expect(resolveAirDCPPHost({ call } as any)).rejects.toMatchObject({ type: "NOT_CONFIGURED" });
	});
});

describe("service wiring", () => {
	const host = { protocol: "http", hostname: "h", port: "1", username: "a", password: "SECRET_PW" };
	const load = () => {
		jest.resetModules();
		const resolve = jest.fn();
		const connect = jest.fn().mockResolvedValue("connected");
		const post = jest.fn().mockResolvedValue({ id: 9 });
		const addListener = jest.fn().mockResolvedValue(undefined);
		const Ctor = jest.fn().mockImplementation(() => ({ connect, post, addListener }));
		jest.doMock("../../../utils/airdcpp.host", () => ({ resolveAirDCPPHost: resolve }));
		jest.doMock("../../../shared/airdcpp.socket", () => ({ __esModule: true, default: Ctor }));
		jest.doMock("../../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));
		jest.doMock("@socket.io/redis-adapter", () => ({ createAdapter: jest.fn() }));
		jest.doMock("moleculer-io", () => ({ name: "io", settings: {}, actions: {} }));
		return { resolve, connect, post, Ctor };
	};

	it("initialize calls the helper and connects with the resolved host", async () => {
		const m = load();
		m.resolve.mockResolvedValue(host);
		const S = require("../../../services/airdcpp.service").default;
		const broker = new ServiceBroker({ logger: false });
		broker.createService(S);
		await broker.start();
		expect(await broker.call("airdcpp.initialize", {})).toBe("connected");
		expect(m.resolve).toHaveBeenCalledWith(expect.anything());
		expect(m.Ctor).toHaveBeenCalledWith(expect.objectContaining({ hostname: "h:1" }));
		await broker.stop();
	});

	it("initialize rethrows a settings rejection and does not print credentials", async () => {
		const m = load();
		m.resolve.mockRejectedValue(new Error("settings down"));
		const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
		const S = require("../../../services/airdcpp.service").default;
		const broker = new ServiceBroker({ logger: false });
		broker.createService(S);
		await broker.start();
		await expect(broker.call("airdcpp.initialize", {})).rejects.toThrow("settings down");
		m.resolve.mockResolvedValue(host);
		m.connect.mockRejectedValue(Object.assign(new Error("conn failed"), { options: { password: "SECRET_PW" } }));
		await broker.call("airdcpp.initialize", {});
		expect(JSON.stringify(spy.mock.calls)).not.toContain("SECRET_PW");
		spy.mockRestore();
		await broker.stop();
	});

	it("airdcpp.search calls the helper", async () => {
		const m = load();
		m.resolve.mockResolvedValue(host);
		const S = require("../../../services/airdcpp.service").default;
		const broker = new ServiceBroker({ logger: false });
		const svc: any = broker.createService(S);
		await broker.start();
		svc.sleep = () => Promise.resolve();
		m.post.mockResolvedValue({ id: 1 });
		const get = jest.fn().mockResolvedValue([]);
		m.Ctor.mockImplementation(() => ({ connect: m.connect, post: m.post, get }));
		await broker.call("airdcpp.search", { dcppSearchQuery: { q: "x" } });
		expect(m.resolve).toHaveBeenCalledWith(expect.anything());
		await broker.stop();
	});

	it("socket.search resolves via the helper when config omitted, and surfaces settings errors", async () => {
		const m = load();
		const SS = require("../../../services/socket.service").default;
		const broker = new ServiceBroker({ logger: false });
		const svc: any = broker.createService(SS);
		const emit = jest.fn();
		const self = { broker, io: { of: () => ({ emit }) }, sleep: jest.fn() };
		const handler = svc.schema.actions.search.handler;
		m.resolve.mockResolvedValue(host);
		await handler.call(self, { params: { query: {} } });
		expect(m.resolve).toHaveBeenCalled();
		expect(m.Ctor).toHaveBeenCalledWith(expect.objectContaining({ hostname: "h:1", password: "SECRET_PW" }));
		m.resolve.mockRejectedValue(new Error("not configured"));
		await expect(handler.call(self, { params: { query: {} } })).rejects.toThrow("Search failed");
		expect(emit).toHaveBeenCalledWith("searchError", "not configured");
	});
});
