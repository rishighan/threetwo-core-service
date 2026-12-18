import type { ISettingDef } from "threetwo-ui-typings";
import { createRegistry, registry } from "../../../utils/settings/registry";

const base = (o: Partial<ISettingDef> = {}): ISettingDef => ({
	key: "a.b",
	group: "G",
	label: "L",
	type: "string",
	apply: "live",
	...o,
});

describe("createRegistry validation", () => {
	it("accepts a valid set and exposes get/groups", () => {
		const r = createRegistry([base(), base({ key: "a.c", group: "H" })]);
		expect(r.get("a.b")?.key).toBe("a.b");
		expect(r.get("nope")).toBeUndefined();
		expect(r.groups()).toEqual(["G", "H"]);
	});
	it("throws on duplicate key", () => {
		expect(() => createRegistry([base(), base()])).toThrow(/duplicate key/i);
	});
	it("throws on duplicate env", () => {
		expect(() =>
			createRegistry([base({ env: "X" }), base({ key: "a.c", env: "X" })])
		).toThrow(/duplicate env/i);
	});
	it("throws when a key is a dot-prefix of another", () => {
		expect(() => createRegistry([base(), base({ key: "a.b.c" })])).toThrow(/prefix/i);
	});
	it("does not treat a non-dot prefix as a prefix", () => {
		expect(() => createRegistry([base(), base({ key: "a.bc" })])).not.toThrow();
	});
	it("throws on empty group or label", () => {
		expect(() => createRegistry([base({ group: "" })])).toThrow(/group/i);
		expect(() => createRegistry([base({ label: "" })])).toThrow(/label/i);
	});
	it("throws when a secret has a default", () => {
		expect(() => createRegistry([base({ type: "secret", default: "x" })])).toThrow(/secret/i);
	});
	it("throws when a readOnly def is not apply=restart", () => {
		expect(() => createRegistry([base({ readOnly: true, apply: "live" })])).toThrow(/readOnly/i);
		expect(() => createRegistry([base({ readOnly: true, apply: "restart" })])).not.toThrow();
	});
});

describe("real registry", () => {
	const keys = registry.defs.map((d) => d.key).sort();
	const d = (k: string) => registry.get(k)!;

	it("contains exactly the design section 6 keys", () => {
		const expected = [
			"library.comicsDirectory",
			"library.userdataDirectory",
			"library.unrarBinPath",
			"library.sevenzBinPath",
			"library.watcher.forcePolling",
			"sources.comicvine.apiKey",
			"sources.metron.username",
			"sources.metron.password",
			"sources.metron.cacheTtl",
			"sources.gcd.databasePath",
			"sources.gcd.cacheSize",
			"network.tor.enabled",
			"network.tor.proxy",
			...["metadataUrl", "acquisitionUrl"].map((k) => `graphql.${k}`),
			...["protocol", "hostname", "port", "username", "password"].map(
				(k) => `acquisition.qbittorrent.${k}`
			),
			...["protocol", "hostname", "port", "apiKey", "indexerIds"].map(
				(k) => `acquisition.prowlarr.${k}`
			),
			...["enabled", "minScore"].map((k) => `acquisition.autodownload.${k}`),
			"acquisition.search.intervalMinutes",
			...["protocol", "hostname", "port", "username", "password", "hubs", "userSettings"].map(
				(k) => `acquisition.airdcpp.${k}`
			),
		].sort();
		expect(keys).toEqual(expected);
	});
	it("library.* and graphql.* are readOnly", () => {
		for (const def of registry.defs) {
			if (def.key.startsWith("library.") || def.key.startsWith("graphql.")) {
				expect(def.readOnly).toBe(true);
				expect(def.apply).toBe("restart");
			}
		}
	});
	it("source defs", () => {
		expect(d("sources.comicvine.apiKey")).toMatchObject({
			type: "secret",
			apply: "live",
			env: "COMICVINE_API_KEY",
			test: "comicvine",
		});
		expect(d("sources.metron.username")).toMatchObject({ apply: "live", test: "metron" });
		expect(d("sources.metron.password")).toMatchObject({ type: "secret", apply: "live", test: "metron" });
		expect(d("sources.metron.cacheTtl")).toMatchObject({ type: "duration", apply: "restart" });
		expect(d("sources.gcd.databasePath")).toMatchObject({ apply: "restart", test: "gcd" });
		expect(d("sources.gcd.cacheSize")).toMatchObject({ apply: "restart", test: "gcd", default: 10000 });
		expect(d("network.tor.enabled").apply).toBe("restart");
		expect(d("network.tor.proxy")).toMatchObject({ apply: "restart", default: "" });
	});
	it("acquisition types", () => {
		expect(d("acquisition.prowlarr.indexerIds").default).toEqual([]);
		expect(d("acquisition.prowlarr.indexerIds").itemType).toBe("number");
		expect(d("acquisition.airdcpp.hubs").type).toBe("list");
		expect(d("acquisition.airdcpp.userSettings").type).toBe("json");
	});
	it("has no dead graphql tuning knobs (getGraphQLConfig has no caller)", () => {
		for (const k of ["cacheEnabled", "cacheTtl", "maxQueryDepth", "executionTimeout", "remoteTimeout", "remoteRetries"]) {
			expect(registry.get(`graphql.${k}`)).toBeUndefined();
		}
	});
	it("library.watcher.forcePolling env parses like api.service (only \"true\" is true)", () => {
		const { resolvePlain } = require("../../../utils/settings/resolve");
		const k = "library.watcher.forcePolling";
		const get = (v: string) => resolvePlain(registry, { version: 0, values: {} }, { USE_POLLING: v }, null, [k])[k];
		expect(get("true")).toBe(true);
		expect(get("1")).toBe(false);
		expect(get("TRUE")).toBe(false);
		expect(get("yes")).toBe(false);
		expect(get("false")).toBe(false);
	});
	it("env values are unique and secrets are safe", () => {
		const envs = registry.defs.map((x) => x.env).filter(Boolean);
		expect(new Set(envs).size).toBe(envs.length);
		for (const def of registry.defs.filter((x) => x.type === "secret")) {
			expect(def.default).toBeUndefined();
			expect(def.env === undefined || /^[A-Z][A-Z0-9_]*$/.test(def.env)).toBe(true);
		}
	});
});
