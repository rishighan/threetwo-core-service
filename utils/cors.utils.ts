const LAN_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/**
 * CORS origin check for the gateway. With CORS_ORIGINS set (comma-separated,
 * e.g. "http://192.168.1.5:5173"), only those exact origins pass. Unset, only
 * http(s) origins on loopback or private LAN addresses pass. Never "*".
 */
export const isAllowedOrigin = (
	origin: string,
	env: NodeJS.ProcessEnv = process.env
): boolean => {
	const configured = (env.CORS_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
	if (configured.length) return configured.includes(origin);
	try {
		const { protocol, hostname } = new URL(origin);
		return (protocol === "http:" || protocol === "https:") && LAN_HOST.test(hostname);
	} catch {
		return false;
	}
};
