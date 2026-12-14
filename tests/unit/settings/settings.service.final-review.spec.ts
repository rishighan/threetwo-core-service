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
import { encryptSecret } from "../../../utils/settings/crypto";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

const QB_PW = "qb-pä:ss☃";
const DC_PW = "dc-pä:ss☃";
const API_KEY = "prowlarr-kéy☃";
const legacyDoc = {
	bittorrent: {
		client: { host: { protocol: "http", hostname: "qb.local", port: "8080", username: "u", password: QB_PW } },
	},
	directConnect: {
		client: {
			host: { protocol: "http", hostname: "dc.local", port: "5600", username: "a", password: DC_PW },
			hubs: [{ value: "adcs://hub", label: "Hub" }],
		},
	},
	prowlarr: { client: { host: { protocol: "http", hostname: "pr.local", port: "9696" }, apiKey: API_KEY } },
};
const SECRETS = [QB_PW, DC_PW, API_KEY];

describe("settings service final-review fixes", () => {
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
		delete process.env.METRON_USERNAME;
		delete process.env.GCD_CACHE_SIZE;
		store = new InMemorySettingsStore();
		service.store = store;
		service.secretKey = key;
		mockLegacy.findOne.mockReset().mockReturnValue({ lean: async () => legacyDoc });
		mockLegacy.find.mockReset().mockResolvedValue([legacyDoc]);
		mockLegacy.findOneAndUpdate.mockReset().mockResolvedValue(legacyDoc);
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	describe("CRITICAL 1: saveSettings", () => {
		it("is public with no rest route", () => {
			const a = service.schema.actions.saveSettings;
			expect(a.visibility).toBe("public");
			expect(a.rest).toBeUndefined();
		});

		it("an empty patch returns no plaintext secret", async () => {
			await service.seedFromLegacy();
			const out = await broker.call("settings.saveSettings", { settingsKey: "prowlarr" });
			const json = JSON.stringify(out);
			for (const s of SECRETS) expect(json).not.toContain(s);
			expect((out as any).prowlarr.client.apiKey).toEqual({ hasValue: true });
		});

		it("a store save returns no plaintext secret", async () => {
			const out = await broker.call("settings.saveSettings", {
				settingsKey: "bittorrent",
				settingsPayload: { ...legacyDoc.bittorrent.client.host, hostname: "new" },
			});
			const json = JSON.stringify(out);
			for (const s of SECRETS) expect(json).not.toContain(s);
			expect((out as any).bittorrent.client.host.password).toEqual({ hasValue: true });
		});

		it("the legacy write (no secret key) returns no plaintext secret", async () => {
			service.secretKey = null;
			const out = await broker.call("settings.saveSettings", {
				settingsKey: "bittorrent",
				settingsPayload: legacyDoc.bittorrent.client.host,
			});
			const json = JSON.stringify(out);
			for (const s of SECRETS) expect(json).not.toContain(s);
		});

		it("a legacy write failure does not echo the error", async () => {
			service.secretKey = null;
			mockLegacy.findOneAndUpdate.mockRejectedValueOnce(
				Object.assign(new Error("write failed"), { query: { password: QB_PW } })
			);
			let caught: any;
			try {
				await broker.call("settings.saveSettings", {
					settingsKey: "bittorrent",
					settingsPayload: legacyDoc.bittorrent.client.host,
				});
			} catch (e) {
				caught = e;
			}
			expect(caught).toBeDefined();
			expect(JSON.stringify({ m: caught.message, d: caught.data })).not.toContain(QB_PW);
		});
	});

	describe("IMPORTANT 4: first write and the null key", () => {
		it("a v0 patch carries the legacy data over", async () => {
			await broker.call("settings.patch", {
				baseVersion: 0,
				changes: { "acquisition.qbittorrent.hostname": "typed" },
			});
			const out: any = await broker.call("settings.getSettings", {});
			expect(out.bittorrent.client.host.hostname).toBe("typed");
			expect(out.bittorrent.client.host.password).toBe(QB_PW);
			expect(out.directConnect.client.hubs).toEqual([{ value: "adcs://hub", label: "Hub" }]);
			expect(out.directConnect.client.host.password).toBe(DC_PW);
			expect(out.prowlarr.client.apiKey).toBe(API_KEY);
		});

		it("the v0 patch response lists only the caller's keys", async () => {
			const out: any = await broker.call("settings.patch", {
				baseVersion: 0,
				changes: { "acquisition.qbittorrent.hostname": "typed" },
			});
			expect(Object.keys(out.values)).toEqual(["acquisition.qbittorrent.hostname"]);
		});

		it("a later patch does not re-merge the legacy doc", async () => {
			await broker.call("settings.patch", { baseVersion: 0, changes: { "sources.gcd.cacheSize": 5 } });
			mockLegacy.findOne.mockClear();
			await broker.call("settings.patch", { baseVersion: 1, changes: { "sources.gcd.cacheSize": 6 } });
			expect(mockLegacy.findOne).not.toHaveBeenCalled();
		});

		it("with no secret key, getSettings keeps serving the legacy doc after a patch", async () => {
			service.secretKey = null;
			await broker.call("settings.patch", { baseVersion: 0, changes: { "sources.gcd.cacheSize": 5 } });
			expect((await store.load()).version).toBe(1);
			const out: any = await broker.call("settings.getSettings", {});
			expect(out).toBe(legacyDoc);
			const qb: any = await broker.call("settings.getSettings", { settingsKey: "bittorrent" });
			expect(qb).toBe(legacyDoc.bittorrent);
		});
	});

	describe("MINOR: settings.changed is broadcast", () => {
		it("uses broker.broadcast so every instance invalidates", async () => {
			const bc = jest.spyOn(broker, "broadcast");
			const em = jest.spyOn(broker, "emit");
			await broker.call("settings.patch", { baseVersion: 0, changes: { "sources.gcd.cacheSize": 5 } });
			expect(bc).toHaveBeenCalledWith("settings.changed", expect.objectContaining({ version: 1 }));
			expect(em).not.toHaveBeenCalledWith("settings.changed", expect.anything());
			bc.mockRestore();
			em.mockRestore();
		});
	});

	describe("IMPORTANT 2: settings.get reports sources", () => {
		const KEYS = ["sources.metron.username", "sources.gcd.cacheSize", "network.tor.enabled", "sources.metron.password"];

		it("without withSources the shape is unchanged", async () => {
			const out: any = await broker.call("settings.get", { keys: ["sources.gcd.cacheSize"] });
			expect(out).toEqual({ "sources.gcd.cacheSize": 10000 });
		});

		it("withSources adds $sources: db, env, default", async () => {
			mockLegacy.findOne.mockReturnValue({ lean: async () => null });
			await store.apply(
				0,
				{ sources: { metron: { username: "dbuser", password: encryptSecret("pw", key) } } } as any,
				[],
				new Date()
			);
			process.env.GCD_CACHE_SIZE = "42";
			const out: any = await broker.call("settings.get", { keys: KEYS, withSources: true });
			expect(out["sources.metron.username"]).toBe("dbuser");
			expect(out["sources.gcd.cacheSize"]).toBe(42);
			expect(out["network.tor.enabled"]).toBe(false);
			expect(out.$sources).toEqual({
				"sources.metron.username": "db",
				"sources.metron.password": "db",
				"sources.gcd.cacheSize": "env",
				"network.tor.enabled": "default",
			});
		});

		it("an undecryptable stored secret reports the env/default source it actually used", async () => {
			await store.apply(
				0,
				{ sources: { metron: { password: encryptSecret("pw", randomBytes(32)) } } } as any,
				[],
				new Date()
			);
			const out: any = await broker.call("settings.get", { keys: ["sources.metron.password"], withSources: true });
			expect(out["sources.metron.password"]).toBeUndefined();
			expect(out.$sources["sources.metron.password"]).toBe("default");
		});
	});
});
