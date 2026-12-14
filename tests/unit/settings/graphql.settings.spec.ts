jest.mock("../../../mixins/db.mixin", () => ({ DbMixin: () => ({}) }));
const mockLegacy: { findOne: jest.Mock; find: jest.Mock; findOneAndUpdate: jest.Mock } = {
	findOne: jest.fn(),
	find: jest.fn(),
	findOneAndUpdate: jest.fn(),
};
jest.mock("../../../models/settings.model", () => ({ __esModule: true, default: mockLegacy }));

import { randomBytes } from "crypto";
import { graphql } from "graphql";
import { makeExecutableSchema } from "@graphql-tools/schema";
import { ServiceBroker } from "moleculer";
import SettingsService from "../../../services/settings.service";
import { typeDefs } from "../../../models/graphql/typedef";
import { resolvers } from "../../../models/graphql/resolvers";
import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";

const PW = "pä:ss/wörd☃:1";
const KEY = "ключ:api☃key";
const UPW = "us3r:päss☃";
const legacyDoc = {
	bittorrent: { client: { host: { protocol: "http", hostname: "qb.local", port: "8080", username: "u", password: PW } } },
	directConnect: {
		client: {
			host: { protocol: "ws", hostname: "dc.local", port: "5600", username: "admin", password: UPW },
			hubs: [{ value: "adcs://hub" }],
		},
	},
	prowlarr: { client: { host: { protocol: "http", hostname: "pr.local", port: "9696" }, apiKey: KEY } },
};
const QUERY = `{ settings {
  bittorrent { client { host { hostname username passwordSet } } }
  directConnect { client { host { hostname passwordSet } } }
  prowlarr { client { apiKeySet host { hostname } } } } }`;

describe("GraphQL settings query never exposes secrets", () => {
	const broker = new ServiceBroker({ logger: false });
	const key = randomBytes(32);
	const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as any });
	const saved = { ...process.env };
	let service: any;

	beforeAll(async () => {
		process.env.SETTINGS_SECRET_KEY = key.toString("base64");
		mockLegacy.findOne.mockReturnValue({ lean: async () => null });
		service = broker.createService(SettingsService as any);
		await broker.start();
	});
	beforeEach(() => {
		service.store = new InMemorySettingsStore();
		service.secretKey = key;
		mockLegacy.findOne.mockReset().mockReturnValue({ lean: async () => legacyDoc });
		mockLegacy.find.mockReset().mockResolvedValue([legacyDoc]);
	});
	afterAll(async () => {
		process.env = saved;
		await broker.stop();
	});

	const run = (source: string) => graphql({ schema, source, contextValue: { broker } });

	const check = async () => {
		const res: any = await run(QUERY);
		expect(res.errors).toBeUndefined();
		const json = JSON.stringify(res);
		for (const s of [PW, KEY, UPW]) expect(json).not.toContain(s);
		expect(res.data.settings.bittorrent.client.host.passwordSet).toBe(true);
		expect(res.data.settings.bittorrent.client.host.hostname).toBe("qb.local");
		expect(res.data.settings.directConnect.client.host.passwordSet).toBe(true);
		expect(res.data.settings.prowlarr.client.apiKeySet).toBe(true);
	};

	it("legacy-collection mode", async () => {
		await check();
	});
	it("store mode", async () => {
		await service.seedFromLegacy();
		await check();
	});
	it("plaintext fields are gone from the schema", async () => {
		const res: any = await run(`{ settings { bittorrent { client { host { password } } } } }`);
		expect(res.errors?.length).toBeGreaterThan(0);
		const res2: any = await run(`{ settings { prowlarr { client { apiKey } } } }`);
		expect(res2.errors?.length).toBeGreaterThan(0);
	});
});
