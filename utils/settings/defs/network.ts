import type { ISettingDef } from "threetwo-ui-typings";

export const networkDefs: ISettingDef[] = [
	{
		key: "network.tor.enabled",
		group: "Network",
		label: "Route scraping through Tor",
		type: "boolean",
		default: false,
		env: "USE_TOR",
		apply: "restart",
	},
	{
		key: "network.tor.proxy",
		group: "Network",
		label: "Tor SOCKS proxy",
		help: "SOCKS URL of the Tor proxy, for example socks5://host:9050.",
		type: "url",
		default: "",
		env: "TOR_SOCKS_PROXY",
		apply: "restart",
		dependsOn: { key: "network.tor.enabled", equals: true },
	},
];
