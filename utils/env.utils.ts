/**
 * Returns a required environment variable or throws a startup error that names
 * the variable (never its value).
 */
export const requireEnv = (name: string, env: NodeJS.ProcessEnv = process.env): string => {
	const value = env[name];
	if (!value) throw new Error(`Missing required environment variable ${name}`);
	return value;
};

export const DEFAULT_ELASTICSEARCH_URI = "http://localhost:9200";

/**
 * Elasticsearch basic auth from env. Credentials embedded in ELASTICSEARCH_URI
 * win (the client reads them from the URL); otherwise ELASTICSEARCH_PASSWORD is
 * required and ELASTICSEARCH_USERNAME defaults to "elastic".
 */
export const elasticsearchAuth = (
	env: NodeJS.ProcessEnv = process.env
): { username: string; password: string } | undefined => {
	if (new URL(env.ELASTICSEARCH_URI || DEFAULT_ELASTICSEARCH_URI).username) return undefined;
	return {
		username: env.ELASTICSEARCH_USERNAME || "elastic",
		password: requireEnv("ELASTICSEARCH_PASSWORD", env),
	};
};
