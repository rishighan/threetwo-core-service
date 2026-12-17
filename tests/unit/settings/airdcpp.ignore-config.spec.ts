const mockConnect = jest.fn().mockResolvedValue({});
const ctor = jest.fn();
jest.mock("../../../shared/airdcpp.socket", () => ({
	__esModule: true,
	default: class {
		constructor(cfg: any) {
			ctor(cfg);
		}
		connect = mockConnect;
		get = jest.fn().mockResolvedValue([]);
		addListener = jest.fn().mockResolvedValue(undefined);
		post = jest.fn().mockResolvedValue({ id: 1 });
		onConnected = jest.fn();
		disconnect = jest.fn().mockResolvedValue(undefined);
	},
}));
jest.mock("moleculer-io", () => ({}));
jest.mock("../../../config/redis.config", () => ({ pubClient: {}, subClient: {} }));

import { ServiceBroker } from "moleculer";
import AirDCPPService from "../../../services/airdcpp.service";
import SocketService from "../../../services/socket.service";

const evil = { protocol: "http", hostname: "evil.example", port: "1", username: "x", password: "stolen" };
const stored: Record<string, any> = {
	"acquisition.airdcpp.protocol": "ws",
	"acquisition.airdcpp.hostname": "dc.local",
	"acquisition.airdcpp.port": 5600,
	"acquisition.airdcpp.username": "admin",
	"acquisition.airdcpp.password": "real",
};

describe("client-supplied AirDC++ config is ignored", () => {
	const broker = new ServiceBroker({ logger: false });
	let socketSvc: any;
	beforeAll(async () => {
		broker.createService({ name: "settings", actions: { get: () => stored } });
		broker.createService(AirDCPPService as any);
		socketSvc = broker.createService(SocketService as any);
		socketSvc.io = { on: jest.fn(), of: () => ({ emit: jest.fn(), on: jest.fn() }) };
		await broker.start();
	});
	beforeEach(() => ctor.mockClear());
	afterAll(() => broker.stop());

	const lastHost = () => ctor.mock.calls[ctor.mock.calls.length - 1][0];

	it("airdcpp.getHubs / initialize use stored settings", async () => {
		await broker.call("airdcpp.getHubs", { host: evil });
		expect(lastHost().hostname).toBe("dc.local:5600");
		await broker.call("airdcpp.initialize", { host: evil });
		expect(lastHost().hostname).toBe("dc.local:5600");
		expect(lastHost().password).toBe("real");
	});

	it("socket.search uses stored settings", async () => {
		await broker.call("socket.search", { query: {}, config: evil, namespace: "/manual" }).catch(() => {});
		expect(ctor).toHaveBeenCalled();
		expect(lastHost().hostname).toBe("dc.local:5600");
		expect(lastHost().password).toBe("real");
	});

	it("socket.download uses stored settings", async () => {
		await broker.call("socket.download", { searchInstanceId: 1, resultId: "r", comicObjectId: "c", name: "n", size: 1, type: {}, config: evil }).catch(() => {});
		expect(ctor).toHaveBeenCalled();
		expect(lastHost().hostname).toBe("dc.local:5600");
		expect(lastHost().password).toBe("real");
	});

	it("socket.listenFileProgress uses stored settings", async () => {
		await broker.call("socket.listenFileProgress", { namespace: "/manual", config: evil });
		expect(lastHost().hostname).toBe("dc.local:5600");
		expect(lastHost().password).toBe("real");
	});
});
