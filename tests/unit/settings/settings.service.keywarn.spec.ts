jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
jest.mock("../../../models/settings.model", () => ({
	__esModule: true,
	default: { findOneAndUpdate: jest.fn().mockResolvedValue({}), findOne: jest.fn().mockReturnValue({ lean: async () => null }) },
}));

import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";

describe("invalid SETTINGS_SECRET_KEY startup warning", () => {
	const saved = { ...process.env };
	afterEach(() => {
		process.env = { ...saved };
	});

	it("explains the key format problem without printing the key", async () => {
		const bad = "not-a-valid-key-AAAA";
		process.env.SETTINGS_SECRET_KEY = bad;
		const broker = new ServiceBroker({ logger: false });
		const service: any = broker.createService(SettingsService as any);
		const warn = jest.spyOn(service.logger, "warn");
		await broker.start();
		const msg = warn.mock.calls.map((c) => String(c[0])).join("\n");
		expect(msg).toMatch(/SETTINGS_SECRET_KEY/);
		expect(msg).toMatch(/base64/);
		expect(msg).toMatch(/32 bytes/);
		expect(msg).not.toContain(bad);
		await broker.stop();
	});
});
