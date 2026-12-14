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
			default: jest.fn().mockImplementation(() => ({ connect, get })),
		}));
		const AirDCPPService = require("../../../services/airdcpp.service").default;
		const broker = new ServiceBroker({ logger: false });
		broker.createService(AirDCPPService);
		await broker.start();
		const res = await broker.call("airdcpp.getHubs", {});
		expect(resolve).toHaveBeenCalledWith(expect.anything(), undefined);
		expect(res).toEqual([{ id: 1 }]);
		await broker.stop();
	});
});

describe("socket.search params", () => {
	it("declares config optional", () => {
		jest.resetModules();
		jest.doMock("../../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));
		jest.doMock("@socket.io/redis-adapter", () => ({ createAdapter: jest.fn() }));
		jest.doMock("moleculer-io", () => ({ name: "io", settings: {}, actions: {} }));
		const SocketService = require("../../../services/socket.service").default;
		const broker = new ServiceBroker({ logger: false });
		const svc: any = broker.createService(SocketService);
		expect(svc.schema.actions.search.params.config).toEqual({ type: "object", optional: true });
	});
});
