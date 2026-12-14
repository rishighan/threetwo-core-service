jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
jest.mock("../../../models/settings.model", () => ({
	__esModule: true,
	default: {},
}));

import { randomBytes } from "crypto";
import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";
import { decryptSecret } from "../../../utils/settings/crypto";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

const SECRET = "p@ss:wörd/ünï-🔑:x";
const PW = "sources.metron.password";
const USER = "sources.metron.username";

describe("settings service write actions", () => {
	const broker = new ServiceBroker({ logger: false });
	const key = randomBytes(32);
	const saved = { ...process.env };
	let service: any;
	let store: InMemorySettingsStore;
	let events: any[];
	let logSpies: jest.SpyInstance[];
	let logged: string[];
	const metronTest = jest.fn();
	const gcdTest = jest.fn();

	beforeAll(async () => {
		service = broker.createService(SettingsService as any);
		broker.createService({
			name: "v1.metron",
			actions: { testConnection: (ctx: any) => metronTest(ctx.params) },
		});
		broker.createService({
			name: "v1.gcd",
			actions: { testConnection: (ctx: any) => gcdTest(ctx.params) },
		});
		broker.createService({
			name: "listener",
			events: { "settings.changed": (ctx: any) => { events.push(ctx.params); } },
		});
		await broker.start();
	});
	beforeEach(() => {
		delete process.env.METRON_PASSWORD;
		delete process.env.METRON_USERNAME;
		store = new InMemorySettingsStore();
		service.store = store;
		service.secretKey = key;
		events = [];
		logged = [];
		metronTest.mockReset();
		gcdTest.mockReset();
		logSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
			jest.spyOn(console, m).mockImplementation((...a: any[]) => {
				logged.push(JSON.stringify(a));
			})
		);
	});
	afterEach(() => logSpies.forEach((s) => s.mockRestore()));
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});
	const flush = () => new Promise((r) => setImmediate(r));

	describe("patch", () => {
		it("stores a valid change, bumps version, returns only changed keys, emits once", async () => {
			const out: any = await broker.call("settings.patch", {
				baseVersion: 0,
				changes: { [USER]: "bob", "sources.gcd.cacheSize": 5 },
			});
			await flush();
			expect(out.version).toBe(1);
			expect(Object.keys(out.values).sort()).toEqual([USER, "sources.gcd.cacheSize"].sort());
			expect(out.values[USER]).toMatchObject({ value: "bob", source: "db" });
			expect(events).toEqual([{ keys: expect.arrayContaining([USER, "sources.gcd.cacheSize"]), version: 1 }]);
			expect(events[0].keys).toHaveLength(2);
			expect(store.auditLog.map((a) => [a.key, a.action]).sort()).toEqual(
				[[USER, "set"], ["sources.gcd.cacheSize", "set"]].sort()
			);
		});

		it("one invalid key rejects the whole patch with 422 and stores nothing", async () => {
			await expect(
				broker.call("settings.patch", {
					baseVersion: 0,
					changes: { [USER]: "bob", "sources.gcd.cacheSize": -1 },
				})
			).rejects.toMatchObject({
				code: 422,
				type: "VALIDATION_ERROR",
				data: { errors: { "sources.gcd.cacheSize": expect.any(String) } },
			});
			await flush();
			expect((await store.load()).version).toBe(0);
			expect(store.auditLog).toEqual([]);
			expect(events).toEqual([]);
		});

		it("stale baseVersion gives 409 with currentVersion", async () => {
			await store.apply(0, { [USER]: "a" }, [], new Date());
			await expect(
				broker.call("settings.patch", { baseVersion: 0, changes: { [USER]: "b" } })
			).rejects.toMatchObject({
				code: 409,
				type: "VERSION_CONFLICT",
				data: { currentVersion: 1 },
			});
			expect(events).toEqual([]);
			expect(store.auditLog).toEqual([]);
		});

		it("encrypts a secret, never leaks it in response, audit, or console", async () => {
			const out: any = await broker.call("settings.patch", {
				baseVersion: 0,
				changes: { [PW]: SECRET },
			});
			await flush();
			const stored: any = (await store.load()).values;
			const enc = stored.sources.metron.password;
			expect(enc.startsWith("enc:v1:")).toBe(true);
			expect(decryptSecret(enc, key)).toBe(SECRET);
			expect(out.values[PW]).toEqual(
				expect.objectContaining({ hasValue: true, source: "db" })
			);
			expect(JSON.stringify(out)).not.toContain(SECRET);
			expect(JSON.stringify(store.auditLog)).not.toContain(SECRET);
			expect(JSON.stringify(events)).not.toContain(SECRET);
			expect(logged.join("")).not.toContain(SECRET);
		});

		it("does not leak a secret in a validation error", async () => {
			const err: any = await broker
				.call("settings.patch", {
					baseVersion: 0,
					changes: { [PW]: SECRET, "sources.gcd.cacheSize": "x" },
				})
				.catch((e) => e);
			expect(err.code).toBe(422);
			expect(JSON.stringify({ m: err.message, d: err.data })).not.toContain(SECRET);
			expect(logged.join("")).not.toContain(SECRET);
		});

		it("secretKey null: a secret change is 422, a separate non-secret patch saves", async () => {
			service.secretKey = null;
			await expect(
				broker.call("settings.patch", { baseVersion: 0, changes: { [PW]: SECRET } })
			).rejects.toMatchObject({
				code: 422,
				data: { errors: { [PW]: "secret storage unavailable" } },
			});
			expect((await store.load()).version).toBe(0);
			const out: any = await broker.call("settings.patch", {
				baseVersion: 0,
				changes: { [USER]: "bob" },
			});
			expect(out.version).toBe(1);
		});

		it("null resets: unsets the key and audits reset", async () => {
			await store.apply(0, { [USER]: "a" }, [], new Date());
			const out: any = await broker.call("settings.patch", {
				baseVersion: 1,
				changes: { [USER]: null },
			});
			await flush();
			expect(out.version).toBe(2);
			expect((await store.load()).values).toEqual({ sources: { metron: {} } });
			expect(store.auditLog).toEqual([{ key: USER, action: "reset", at: expect.any(Date) }]);
			expect(events).toEqual([{ keys: [USER], version: 2 }]);
		});
	});

	describe("test", () => {
		it("merges saved values with validated overrides and persists nothing", async () => {
			const { encryptSecret } = require("../../../utils/settings/crypto");
			await store.apply(0, { [USER]: "saved", [PW]: encryptSecret("savedpw", key) }, [], new Date());
			metronTest.mockResolvedValue({ ok: true, message: "fine" });
			const out = await broker.call("settings.test", {
				group: "Metadata sources/Metron",
				overrides: { [USER]: "typed" },
			});
			expect(out).toEqual({ ok: true, message: "fine" });
			expect(metronTest).toHaveBeenCalledWith({ username: "typed", password: "savedpw" });
			const doc = await store.load();
			expect(doc.version).toBe(1);
			expect(store.auditLog).toEqual([]);
		});

		it("invalid override is 422", async () => {
			await expect(
				broker.call("settings.test", {
					group: "Metadata sources/Grand Comics Database",
					overrides: { "sources.gcd.cacheSize": -5 },
				})
			).rejects.toMatchObject({ code: 422 });
			expect(gcdTest).not.toHaveBeenCalled();
		});

		it("group with no test id is 422", async () => {
			await expect(
				broker.call("settings.test", { group: "Library" })
			).rejects.toMatchObject({ code: 422 });
		});

		it("handler rejection becomes ok:false without leaking", async () => {
			metronTest.mockRejectedValue(new Error(`bad ${SECRET}`));
			const out: any = await broker.call("settings.test", {
				group: "Metadata sources/Metron",
				overrides: { [PW]: SECRET },
			});
			expect(out).toEqual({ ok: false, message: "test not available" });
			expect(logged.join("")).not.toContain(SECRET);
		});
	});
});
