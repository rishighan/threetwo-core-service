import type { ISettingDef } from "threetwo-ui-typings";

const PROTOCOLS = [
	{ value: "http", label: "http" },
	{ value: "https", label: "https" },
];

/** Connection fields shared by every acquisition client. */
const connection = (
	prefix: string,
	group: string,
	port: number,
	cred: "userpass" | "apiKey"
): ISettingDef[] => [
	{
		key: `${prefix}.protocol`,
		group,
		label: "Protocol",
		type: "enum",
		options: PROTOCOLS,
		default: "http",
		apply: "live",
	},
	{ key: `${prefix}.hostname`, group, label: "Hostname", type: "string", apply: "live" },
	{
		key: `${prefix}.port`,
		group,
		label: "Port",
		type: "number",
		default: port,
		min: 1,
		max: 65535,
		apply: "live",
	},
	...(cred === "userpass"
		? ([
				{ key: `${prefix}.username`, group, label: "Username", type: "string", apply: "live" },
				{ key: `${prefix}.password`, group, label: "Password", type: "secret", apply: "live" },
			] as ISettingDef[])
		: ([
				{ key: `${prefix}.apiKey`, group, label: "API key", type: "secret", apply: "live" },
			] as ISettingDef[])),
];

export const acquisitionDefs: ISettingDef[] = [
	...connection("acquisition.qbittorrent", "Acquisition/qBittorrent", 8080, "userpass"),
	...connection("acquisition.prowlarr", "Acquisition/Prowlarr", 9696, "apiKey"),
	{
		key: "acquisition.prowlarr.indexerIds",
		group: "Acquisition/Prowlarr",
		label: "Indexer IDs",
		help: "Prowlarr indexers to search. Leave empty to search all.",
		type: "list",
		itemType: "number",
		default: [],
		apply: "live",
	},
	{
		key: "acquisition.autodownload.enabled",
		group: "Acquisition/Auto-download",
		label: "Enable auto-download",
		help: "Download automatically when the best match scores at least the minimum score. Below it, matches wait for you to pick.",
		type: "boolean",
		default: false,
		apply: "live",
	},
	{
		key: "acquisition.autodownload.minScore",
		group: "Acquisition/Auto-download",
		label: "Minimum match score",
		help: "Candidates below this score are listed for manual pick. Candidates with no year in the title are never downloaded automatically.",
		type: "number",
		default: 80,
		min: 0,
		max: 100,
		apply: "live",
	},
	{
		key: "acquisition.search.intervalMinutes",
		group: "Acquisition/Auto-download",
		label: "Wanted search interval (minutes)",
		help: "How often wanted comics are searched for candidates. 0 turns the periodic search off.",
		type: "number",
		default: 60,
		min: 0,
		apply: "live",
	},
	...connection("acquisition.airdcpp", "Acquisition/AirDC++", 5600, "userpass"),
	{
		key: "acquisition.airdcpp.hubs",
		group: "Acquisition/AirDC++",
		label: "Hubs",
		help: "Hubs to search, as { value, label } objects. Edited in the AirDC++ Hubs panel.",
		type: "list",
		apply: "live",
	},
	{
		key: "acquisition.airdcpp.userSettings",
		group: "Acquisition/AirDC++",
		label: "User settings",
		help: "Legacy AirDC++ user settings carried over from the old settings document. No generic field; kept for the legacy shim.",
		type: "json",
		apply: "live",
	},
];
