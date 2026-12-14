jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
jest.mock("../../../models/settings.model", () => ({
	__esModule: true,
	default: {},
}));

import { randomBytes } from "crypto";
import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";
import { registry } from "../../../utils/settings/registry";
import { encryptSecret } from "../../../utils/settings/crypto";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

const SECRET = "hunter2-plain";

describe("settings service read actions", () => {
	const broker = new ServiceBroker({ logger: false });
	const saved = { ...process.env };
	const key = randomBytes(32);
	let service: any;
	let store: InMemorySettingsStore;

	beforeAll(async () => {
		service = broker.createService(SettingsService as any);
		await broker.start();
	});
	beforeEach(async () => {
		delete process.env.METRON_PASSWORD;
		store = new InMemorySettingsStore();
		service.store = store;
		service.secretKey = key;
		await store.apply(
			0,
			{ "sources.metron.password": encryptSecret(SECRET, key) },
			[],
			new Date()
		);
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	it("registry returns every def and a version", async () => {
		const out: any = await broker.call("settings.registry");
		expect(out.defs).toHaveLength(registry.defs.length);
		expect(typeof out.version).toBe("number");
	});

	it("values reports source per key and never a plaintext secret", async () => {
		const out: any = await broker.call("settings.values");
		expect(out.version).toBe(1);
		expect(out.values["sources.metron.password"]).toMatchObject({
			hasValue: true,
			source: "db",
		});
		for (const def of registry.defs) expect(out.values[def.key].source).toBeDefined();
		expect(JSON.stringify(out)).not.toContain(SECRET);
	});

	it("get returns plaintext from DB", async () => {
		const out = await broker.call("settings.get", { keys: ["sources.metron.password"] });
		expect(out).toEqual({ "sources.metron.password": SECRET });
	});

	it("get falls back to env then default", async () => {
		store = new InMemorySettingsStore();
		service.store = store;
		const def = registry.defs.find((d) => d.key === "sources.metron.password")!;
		process.env[def.env!] = "from-env";
		const out = await broker.call("settings.get", { keys: ["sources.metron.password"] });
		expect(out).toEqual({ "sources.metron.password": "from-env" });
	});

	it("get rejects an unknown key", async () => {
		await expect(broker.call("settings.get", { keys: ["nope.nothing"] })).rejects.toThrow();
	});

	it("get is public with no rest", () => {
		const actions: any = broker.getLocalService("settings").schema.actions;
		expect(actions.get.visibility).toBe("public");
		expect(actions.get.rest).toBeUndefined();
		expect(actions.registry.rest).toBe("GET /registry");
		expect(actions.values.rest).toBe("GET /values");
	});
});
