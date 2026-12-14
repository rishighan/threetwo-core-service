import { toLegacy, fromLegacySave, seedChangesFromLegacy } from "../../../utils/settings/legacy-shim";

const host = { protocol: "http", hostname: "qb.local", port: "8080", username: "u", password: "pw" };

describe("legacy shim", () => {
	it("round-trips bittorrent", () => {
		const changes = fromLegacySave("bittorrent", host);
		expect(changes).toEqual({
			"acquisition.qbittorrent.protocol": "http",
			"acquisition.qbittorrent.hostname": "qb.local",
			"acquisition.qbittorrent.port": 8080,
			"acquisition.qbittorrent.username": "u",
			"acquisition.qbittorrent.password": "pw",
		});
		expect(toLegacy(changes).bittorrent).toEqual({ client: { host } });
	});

	it("round-trips prowlarr", () => {
		const changes = fromLegacySave("prowlarr", { protocol: "https", hostname: "p", port: "9696", apiKey: "k" });
		expect(changes["acquisition.prowlarr.apiKey"]).toBe("k");
		expect(toLegacy(changes).prowlarr).toEqual({
			client: { host: { protocol: "https", hostname: "p", port: "9696" }, apiKey: "k" },
		});
	});

	it("round-trips directConnect with hubs and airDCPPUserSettings", () => {
		const hubs = ["adcs://hub"];
		const airDCPPUserSettings = { a: 1 };
		const changes = fromLegacySave("directConnect", { ...host, hubs, airDCPPUserSettings });
		expect(changes["acquisition.airdcpp.hubs"]).toEqual(hubs);
		expect(changes["acquisition.airdcpp.userSettings"]).toEqual(airDCPPUserSettings);
		expect(toLegacy(changes).directConnect).toEqual({ client: { host, hubs, airDCPPUserSettings } });
	});

	it("omits groups with no values", () => {
		expect(toLegacy({})).toEqual({});
	});

	it("seeds from a legacy doc", () => {
		const out = seedChangesFromLegacy({ bittorrent: { client: { host } }, prowlarr: { client: { apiKey: "k" } } });
		expect(out["acquisition.qbittorrent.password"]).toBe("pw");
		expect(out["acquisition.prowlarr.apiKey"]).toBe("k");
		expect(seedChangesFromLegacy({})).toEqual({});
	});

	it("maps empty secret fields to null (clear) and skips other empty strings", () => {
		const c = fromLegacySave("bittorrent", { ...host, password: "", username: "" });
		expect(c["acquisition.qbittorrent.password"]).toBeNull();
		expect("acquisition.qbittorrent.username" in c).toBe(false);
		expect(fromLegacySave("prowlarr", { apiKey: "" })["acquisition.prowlarr.apiKey"]).toBeNull();
	});

	it("skips an empty or non-numeric port", () => {
		expect("acquisition.qbittorrent.port" in fromLegacySave("bittorrent", { ...host, port: "" })).toBe(false);
		expect("acquisition.qbittorrent.port" in fromLegacySave("bittorrent", { ...host, port: "abc" })).toBe(false);
	});
});
