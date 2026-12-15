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
import { VersionConflictError } from "../../../utils/settings/store";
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

	it("seed swallows a version conflict", async () => {
		const spy = jest.spyOn(store, "apply").mockRejectedValueOnce(new VersionConflictError(1));
		await expect(service.seedFromLegacy()).resolves.toBeUndefined();
		spy.mockRestore();
	});

	it("failed seed then save keeps the other legacy clients' data", async () => {
		const full = {
			bittorrent: { client: { host } },
			directConnect: { client: { host: { ...host, hostname: "dc" }, hubs: ["adcs://hub"] } },
		};
		mockLegacy.findOne.mockReturnValue({ lean: async () => full });
		const spy = jest.spyOn(store, "apply").mockRejectedValueOnce(new Error("db down"));
		await service.seedFromLegacy();
		spy.mockRestore();
		expect((await store.load()).version).toBe(0);
		await broker.call("settings.saveSettings", {
			settingsKey: "bittorrent",
			settingsPayload: { ...host, hostname: "new" },
		});
		const out: any = await broker.call("settings.getSettings", {});
		expect(out.bittorrent.client.host.hostname).toBe("new");
		expect(out.directConnect.client.hubs).toEqual(["adcs://hub"]);
		expect(out.directConnect.client.host.hostname).toBe("dc");
	});

	it("a bad legacy value is dropped from the merge, not fatal", async () => {
		mockLegacy.findOne.mockReturnValue({
			lean: async () => ({
				bittorrent: { client: { host: { ...host, protocol: "gopher" } } },
				prowlarr: { client: { apiKey: "k" } },
			}),
		});
		await service.seedFromLegacy();
		const out: any = await broker.call("settings.getSettings", {});
		expect(out.prowlarr.client.apiKey).toBe("k");
	});

	it("store mode omits unconfigured clients", async () => {
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		const out: any = await broker.call("settings.getSettings", {});
		expect(out.bittorrent).toBeDefined();
		expect(out.prowlarr).toBeUndefined();
		expect(out.directConnect).toBeUndefined();
		expect(await broker.call("settings.getSettings", { settingsKey: "prowlarr" })).toEqual({});
	});

	it("an empty password clears the stored secret", async () => {
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: { ...host, password: "" } });
		const out: any = await broker.call("settings.getSettings", { settingsKey: "bittorrent" });
		expect(out.client.host.password).toBeUndefined();
	});

	it("saveSettings retries once on a version conflict", async () => {
		const real = store.apply.bind(store);
		const spy = jest.spyOn(store, "apply").mockImplementationOnce(async () => {
			throw new VersionConflictError(0);
		});
		await broker.call("settings.saveSettings", { settingsKey: "bittorrent", settingsPayload: host });
		expect(spy).toHaveBeenCalledTimes(2);
		expect((await store.load()).version).toBe(1);
		void real;
	});
});

describe("settings service late legacy migration", () => {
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
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	it("migrates legacy credentials when the key appears after a keyless v1 patch, without overwriting", async () => {
		store = new InMemorySettingsStore();
		service.store = store;
		mockLegacy.findOne.mockReset().mockReturnValue({ lean: async () => legacyDoc });
		service.secretKey = null;
		await service.applyPatch(0, { "network.tor.enabled": true });
		expect((await store.load()).version).toBe(1);
		service.secretKey = key;
		await service.seedFromLegacy();
		const got: any = await broker.call("settings.get", {
			keys: ["acquisition.qbittorrent.password", "acquisition.qbittorrent.hostname", "network.tor.enabled"],
		});
		expect(got["acquisition.qbittorrent.password"]).toBe("pw");
		expect(got["acquisition.qbittorrent.hostname"]).toBe("qb.local");
		expect(got["network.tor.enabled"]).toBe(true);
		// A stored value is never overwritten, and a second run is a no-op.
		await service.applyPatch((await store.load()).version, { "acquisition.qbittorrent.hostname": "other" });
		const v = (await store.load()).version;
		await service.seedFromLegacy();
		expect((await store.load()).version).toBe(v);
		const again: any = await broker.call("settings.get", { keys: ["acquisition.qbittorrent.hostname"] });
		expect(again["acquisition.qbittorrent.hostname"]).toBe("other");
	});

	const lateSetup = async () => {
		store = new InMemorySettingsStore();
		service.store = store;
		mockLegacy.findOne.mockReset().mockReturnValue({
			lean: async () => ({ ...legacyDoc, prowlarr: { client: { host: { protocol: "http", hostname: "pr.local", port: "9696" }, apiKey: "pk" } } }),
		});
		service.secretKey = null;
	};

	it("a client with partial store values is not seeded (no mixed old/new config)", async () => {
		await lateSetup();
		await service.applyPatch(0, { "acquisition.qbittorrent.hostname": "new.local" });
		service.secretKey = key;
		await service.seedFromLegacy();
		const got: any = await broker.call("settings.get", {
			keys: ["acquisition.qbittorrent.hostname", "acquisition.qbittorrent.port", "acquisition.qbittorrent.password", "acquisition.prowlarr.hostname", "acquisition.prowlarr.apiKey"],
		});
		expect(got["acquisition.qbittorrent.hostname"]).toBe("new.local");
		const stored: any = (await store.load()).values;
		expect(stored.acquisition.qbittorrent.port).toBeUndefined();
		expect(stored.acquisition.qbittorrent.username).toBeUndefined();
		expect(stored.acquisition.qbittorrent.password).toBeUndefined();
		// An untouched client is seeded.
		expect(got["acquisition.prowlarr.hostname"]).toBe("pr.local");
		expect(got["acquisition.prowlarr.apiKey"]).toBe("pk");
	});

	it("migration runs once: a cleared key stays cleared across restarts, no version bump or audit", async () => {
		await lateSetup();
		service.secretKey = key;
		await service.seedFromLegacy();
		const after = await store.load();
		await service.applyPatch(after.version, { "acquisition.prowlarr.apiKey": null });
		const cleared = await store.load();
		const auditLen = store.auditLog.length;
		await service.seedFromLegacy();
		await service.seedFromLegacy();
		const end = await store.load();
		expect(end.version).toBe(cleared.version);
		expect(store.auditLog.length).toBe(auditLen);
		const got: any = await broker.call("settings.get", { keys: ["acquisition.prowlarr.apiKey"] });
		expect(got["acquisition.prowlarr.apiKey"]).toBeUndefined();
	});

	it("fresh install with nothing to migrate marks done without bumping version", async () => {
		store = new InMemorySettingsStore();
		service.store = store;
		service.secretKey = key;
		mockLegacy.findOne.mockReset().mockReturnValue({ lean: async () => null });
		await service.seedFromLegacy();
		const d = await store.load();
		expect(d.version).toBe(0);
		expect(d.legacyMigratedAt).toBeTruthy();
	});
});
