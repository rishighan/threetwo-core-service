jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
jest.mock("../../../models/settings.model", () => ({
	__esModule: true,
	default: { findOneAndUpdate: jest.fn().mockResolvedValue({}), findOne: jest.fn().mockReturnValue({ lean: async () => null }) },
}));

import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

describe("settings service secrets hygiene", () => {
	const broker = new ServiceBroker({ logger: false });
	const saved = { ...process.env };

	let service: any;
	beforeAll(async () => {
		process.env.SETTINGS_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
		service = broker.createService(SettingsService as any);
		await broker.start();
		service.store = new InMemorySettingsStore();
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	it("does not leak secrets from getEnvironmentVariables", async () => {
		process.env.COMICVINE_API_KEY = "abc123";
		process.env.MONGO_URI = "mongodb://u:p4ss@h/db";
		const out = await broker.call("settings.getEnvironmentVariables");
		const json = JSON.stringify(out);
		expect(json).not.toContain("abc123");
		expect(json).not.toContain("p4ss");
	});

	it("never logs the saveSettings payload", async () => {
		const spy = jest.spyOn(console, "log").mockImplementation(() => {});
		await broker.call("settings.saveSettings", {
			settingsKey: "bittorrent",
			settingsPayload: {
				hostname: "h",
				protocol: "http",
				port: "80",
				username: "u",
				password: "hunter2",
			},
		});
		expect(JSON.stringify(spy.mock.calls)).not.toContain("hunter2");
		spy.mockRestore();
	});
});
