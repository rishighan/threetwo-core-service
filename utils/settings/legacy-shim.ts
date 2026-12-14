/** Mapping between the legacy `Settings` document shapes and registry keys. */

type LegacyKey = "bittorrent" | "directConnect" | "prowlarr";

const PREFIX: Record<LegacyKey, string> = {
	bittorrent: "acquisition.qbittorrent",
	directConnect: "acquisition.airdcpp",
	prowlarr: "acquisition.prowlarr",
};

const HOST_FIELDS: Record<LegacyKey, string[]> = {
	bittorrent: ["protocol", "hostname", "port", "username", "password"],
	directConnect: ["protocol", "hostname", "port", "username", "password"],
	prowlarr: ["protocol", "hostname", "port"],
};

const SECRET_FIELDS = new Set(["password"]);

const present = (v: unknown) => v !== undefined && v !== null;

export function fromLegacySave(
	settingsKey: LegacyKey,
	payload: Record<string, any>
): Record<string, unknown> {
	const prefix = PREFIX[settingsKey];
	const out: Record<string, unknown> = {};
	if (!prefix || !payload) return out;
	for (const f of HOST_FIELDS[settingsKey]) {
		let v = payload[f];
		if (!present(v)) continue;
		if (v === "") {
			// An empty secret means the user cleared it; other empty strings are ignored.
			if (SECRET_FIELDS.has(f)) out[`${prefix}.${f}`] = null;
			continue;
		}
		if (f === "port") {
			v = Number(v);
			if (Number.isNaN(v)) continue;
		}
		out[`${prefix}.${f}`] = v;
	}
	if (settingsKey === "prowlarr" && present(payload.apiKey)) {
		out[`${prefix}.apiKey`] = payload.apiKey === "" ? null : payload.apiKey;
	}
	if (settingsKey === "directConnect") {
		if (present(payload.hubs)) out[`${prefix}.hubs`] = payload.hubs;
		if (present(payload.airDCPPUserSettings)) out[`${prefix}.userSettings`] = payload.airDCPPUserSettings;
	}
	return out;
}

function hostOf(key: LegacyKey, plain: Record<string, unknown>): Record<string, unknown> {
	const host: Record<string, unknown> = {};
	for (const f of HOST_FIELDS[key]) {
		const v = plain[`${PREFIX[key]}.${f}`];
		if (present(v)) host[f] = f === "port" ? String(v) : v;
	}
	return host;
}

export function toLegacy(plain: Record<string, unknown>): {
	bittorrent?: object;
	prowlarr?: object;
	directConnect?: object;
} {
	const out: { bittorrent?: object; prowlarr?: object; directConnect?: object } = {};
	const bt = hostOf("bittorrent", plain);
	if (Object.keys(bt).length) out.bittorrent = { client: { host: bt } };

	const pHost = hostOf("prowlarr", plain);
	const apiKey = plain["acquisition.prowlarr.apiKey"];
	if (Object.keys(pHost).length || present(apiKey)) {
		const client: Record<string, unknown> = { host: pHost };
		if (present(apiKey)) client.apiKey = apiKey;
		out.prowlarr = { client };
	}

	const dcHost = hostOf("directConnect", plain);
	const hubs = plain["acquisition.airdcpp.hubs"];
	const us = plain["acquisition.airdcpp.userSettings"];
	if (Object.keys(dcHost).length || present(hubs) || present(us)) {
		const client: Record<string, unknown> = { host: dcHost };
		if (present(hubs)) client.hubs = hubs;
		if (present(us)) client.airDCPPUserSettings = us;
		out.directConnect = { client };
	}
	return out;
}

/** Registry changes equivalent to a legacy settings document. */
export function seedChangesFromLegacy(doc: any): Record<string, unknown> {
	const src = doc && typeof doc.toObject === "function" ? doc.toObject() : doc;
	const out: Record<string, unknown> = {};
	if (!src) return out;
	for (const k of ["bittorrent", "directConnect", "prowlarr"] as LegacyKey[]) {
		const client = src[k]?.client;
		if (!client) continue;
		const mapped = fromLegacySave(k, {
				...(client.host ?? {}),
				apiKey: client.apiKey,
				hubs: client.hubs,
				airDCPPUserSettings: client.airDCPPUserSettings,
			});
		// Seeding never clears anything.
		for (const [key, v] of Object.entries(mapped)) if (v !== null) out[key] = v;
	}
	return out;
}
