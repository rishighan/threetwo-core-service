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

const host = { protocol: "http", hostname: "qb.local", port: "8080", username: "u", password: "pw" };
const legacyDoc = { bittorrent: { client: { host } } };

describe("settings service legacy shim", () => {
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
		mockLegacy.findOneAndUpdate.mockReset().mockResolvedValue({ legacy: true });
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	it("deleteSettings is protected", () => {
		expect(service.schema.actions.deleteSettings.visibility).toBe("protected");
	});

	it("seeds once from the legacy doc; second seed is a no-op", async () => {
		await service.seedFromLegacy();
		const doc = await store.load();
		expect(doc.version).toBe(1);
		await expect(service.seedFromLegacy()).resolves.toBeUndefined();
		expect((await store.load()).version).toBe(1);
		const got: any = await broker.call("settings.get", { keys: ["acquisition.qbittorrent.password"] });
		expect(got["acquisition.qbittorrent.password"]).toBe("pw");
	});

	it("skips seeding without a secret key and getSettings serves legacy", async () => {
		service.secretKey = null;
		await service.seedFromLegacy();
		expect((await store.load()).version).toBe(0);
		const out: any = await broker.call("settings.getSettings", {});
		expect(out).toBe(legacyDoc);
	});

	it("getSettings serves from the store when version > 0", async () => {
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		const out: any = await broker.call("settings.getSettings", { settingsKey: "bittorrent" });
		expect(out.client.host).toEqual(host);
		expect(mockLegacy.find).not.toHaveBeenCalled();
	});

	it("saveSettings writes through patch and ends in settings.get", async () => {
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		expect((await store.load()).version).toBe(1);
		const got: any = await broker.call("settings.get", { keys: ["acquisition.qbittorrent.hostname", "acquisition.qbittorrent.port"] });
		expect(got).toEqual({ "acquisition.qbittorrent.hostname": "qb.local", "acquisition.qbittorrent.port": 8080 });
		expect(mockLegacy.findOneAndUpdate).not.toHaveBeenCalled();
	});

	it("saveSettings uses the legacy write when secretKey is null", async () => {
		service.secretKey = null;
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		expect(mockLegacy.findOneAndUpdate).toHaveBeenCalled();
		expect((await store.load()).version).toBe(0);
	});
});
