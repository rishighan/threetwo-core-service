jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
const mockLegacy: { findOne: jest.Mock; find: jest.Mock; findOneAndUpdate: jest.Mock } = {
	findOne: jest.fn(),
	find: jest.fn(),
	findOneAndUpdate: jest.fn(),
};
jest.mock("../../../models/settings.model", () => ({ __esModule: true, default: mockLegacy }));

import { randomBytes } from "crypto";
import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

const PW = "pä:ss/wörd☃:1";
const KEY = "ключ:api☃key";
const UPW = "us3r:päss☃";
const TOKEN = "tök:en☃";

const legacyDoc = {
	bittorrent: {
		client: { host: { protocol: "http", hostname: "qb.local", port: "8080", username: "u", password: PW } },
	},
	directConnect: {
		client: {
			host: { protocol: "ws", hostname: "dc.local", port: "5600", username: "admin", password: UPW },
			airDCPPUserSettings: { nick: "me", nested: { Password: UPW, deeper: [{ accessToken: TOKEN }] } },
			hubs: [{ value: "adcs://hub" }],
		},
	},
	prowlarr: { client: { host: { protocol: "http", hostname: "pr.local", port: "9696", apiKey: KEY } } },
};

const secrets = [PW, KEY, UPW, TOKEN];

describe("settings service cutover", () => {
	const broker = new ServiceBroker({ logger: false });
	const key = randomBytes(32);
	const saved = { ...process.env };
	let service: any;
	let store: InMemorySettingsStore;

	beforeAll(async () => {
		process.env.SETTINGS_SECRET_KEY = key.toString("base64");
		mockLegacy.findOne.mockReturnValue({ lean: async () => null });
		service = broker.createService(SettingsService as any);
		await broker.start();
	});
	beforeEach(() => {
		store = new InMemorySettingsStore();
		service.store = store;
		service.secretKey = key;
		mockLegacy.findOne.mockReset().mockReturnValue({ lean: async () => legacyDoc });
		mockLegacy.find.mockReset().mockResolvedValue([legacyDoc]);
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	it("getSettings is public (not browser-reachable) and has no rest", () => {
		const a = service.schema.actions.getSettings;
		expect(a.visibility).toBe("public");
		expect(a.rest).toBeUndefined();
	});

	it("getEnvironmentVariables no longer exists", async () => {
		expect(service.schema.actions.getEnvironmentVariables).toBeUndefined();
		await expect(broker.call("settings.getEnvironmentVariables")).rejects.toThrow();
	});

	it("getAllSettings is exposed over GET", () => {
		expect(service.schema.actions.getAllSettings.rest).toBe("GET /getAllSettings");
	});

	it("legacy-collection mode masks passwords and apiKeys", async () => {
		expect((await store.load()).version).toBe(0);
		const out: any = await broker.call("settings.getAllSettings", {});
		const json = JSON.stringify(out);
		for (const s of secrets) expect(json).not.toContain(s);
		expect(out.bittorrent.client.host.password).toEqual({ hasValue: true });
		expect(out.bittorrent.client.host.hostname).toBe("qb.local");
		expect(out.prowlarr.client.host.apiKey).toEqual({ hasValue: true });
		expect(out.directConnect.client.airDCPPUserSettings.nested.Password).toEqual({ hasValue: true });
		expect(out.directConnect.client.airDCPPUserSettings.nested.deeper[0].accessToken).toEqual({
			hasValue: true,
		});
		expect(out.directConnect.client.airDCPPUserSettings.nick).toBe("me");
	});

	it("store mode (version > 0) masks passwords and apiKeys", async () => {
		await service.seedFromLegacy();
		expect((await store.load()).version).toBeGreaterThan(0);
		const out: any = await broker.call("settings.getAllSettings", {});
		const json = JSON.stringify(out);
		for (const s of secrets) expect(json).not.toContain(s);
		expect(out.bittorrent.client.host.password).toEqual({ hasValue: true });
		expect(out.bittorrent.client.host.username).toBe("u");
	});

	it("reports hasValue false for an empty secret and honours settingsKey", async () => {
		mockLegacy.find.mockResolvedValue([
			{ bittorrent: { client: { host: { hostname: "h", password: "" } } } },
		]);
		const out: any = await broker.call("settings.getAllSettings", { settingsKey: "bittorrent" });
		expect(out.client.host.password).toEqual({ hasValue: false });
	});
});
