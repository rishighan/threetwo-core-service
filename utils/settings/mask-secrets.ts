const SECRET_KEY_RE = /(password|apikey|token|secret)/i;

/** Replace every password/apiKey/token/secret value, at any depth, with `{ hasValue }`. */
export function maskSecrets(value: any): any {
	if (Array.isArray(value)) return value.map(maskSecrets);
	if (value && typeof value === "object") {
		// Leave ObjectIds, Dates and other non-plain values to serialise as they do today.
		if (value instanceof Date || typeof value.toHexString === "function") return value;
		const plain = typeof value.toObject === "function" ? value.toObject() : value;
		const out: Record<string, any> = {};
		for (const [k, v] of Object.entries(plain)) {
			if (SECRET_KEY_RE.test(k)) {
				const has =
					v !== null && v !== undefined && v !== "" && !(typeof v === "object" && Object.keys(v as object).length === 0);
				out[k] = { hasValue: has };
			} else out[k] = maskSecrets(v);
		}
		return out;
	}
	return value;
}

/**
 * GraphQL shape: masked `password` / `apiKey` become `passwordSet` / `apiKeySet`
 * booleans so the schema never carries a secret field.
 */
export function toGraphQLSettings(value: any): any {
	const masked = maskSecrets(value);
	const walk = (v: any): any => {
		if (Array.isArray(v)) return v.map(walk);
		if (v && typeof v === "object" && !(v instanceof Date) && typeof v.toHexString !== "function") {
			const out: Record<string, any> = {};
			for (const [k, x] of Object.entries(v)) {
				if ((k === "password" || k === "apiKey") && x && typeof x === "object" && "hasValue" in (x as any)) {
					out[`${k}Set`] = (x as any).hasValue;
				} else out[k] = walk(x);
			}
			return out;
		}
		return v;
	};
	return walk(masked);
}
