import { createClient } from "redis";
import { requireEnv } from "../utils/env.utils";

// Use the full URI so a configured port, password, db or TLS scheme is kept.
const pubClient = createClient({ url: requireEnv("REDIS_URI") });
(async () => {
	await pubClient.connect();
})();
const subClient = pubClient.duplicate();

export { subClient, pubClient };
