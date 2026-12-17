import type { ServiceBroker } from "moleculer";
import { Errors } from "moleculer";

export interface AirDCPPHost {
	protocol: string;
	hostname: string;
	port: string;
	username: string;
	password: string;
}

const KEYS = ["protocol", "hostname", "port", "username", "password"].map(
	(k) => `acquisition.airdcpp.${k}`
);

/**
 * Resolve the AirDC++ connection. A supplied host wins (back-compat);
 * otherwise it is read from the settings registry. Never logs credentials.
 */
export async function resolveAirDCPPHost(
	broker: { call: ServiceBroker["call"] },
	host?: Record<string, any>
): Promise<AirDCPPHost> {
	if (host) return host as AirDCPPHost;
	const s: Record<string, any> = await broker.call("settings.get", { keys: KEYS });
	const hostname = s["acquisition.airdcpp.hostname"];
	if (typeof hostname !== "string" || hostname.trim() === "") {
		// Name only the setting key; never include values.
		throw new Errors.MoleculerClientError(
			"AirDC++ not configured (acquisition.airdcpp.hostname)",
			422,
			"NOT_CONFIGURED"
		);
	}
	return {
		protocol: s["acquisition.airdcpp.protocol"],
		hostname,
		port: String(s["acquisition.airdcpp.port"]),
		username: s["acquisition.airdcpp.username"],
		password: s["acquisition.airdcpp.password"],
	};
}

/** The AirDCPPSocket configuration for a resolved host. */
export const airdcppConfig = (h: AirDCPPHost) => ({
	protocol: h.protocol,
	hostname: `${h.hostname}:${h.port}`,
	username: h.username,
	password: h.password,
});
