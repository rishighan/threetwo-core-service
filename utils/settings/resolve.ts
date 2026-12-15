import type { ISettingDef, ISettingValueView } from "threetwo-ui-typings";
import type { Registry } from "./registry";
import { decryptSecret, isEncrypted } from "./crypto";

export interface StoredDoc {
	version: number;
	schemaVersion?: number;
	/** Set once the legacy-collection migration has run; never set via the patch API. */
	legacyMigratedAt?: Date;
	values: Record<string, unknown>;
	/** Per-setting metadata nested by key path like `values`, e.g. `{ a: { b: { updatedAt } } }`. */
	meta?: Record<string, unknown>;
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** Walk `values` by dotted key path, following own properties only. */
export function getStored(doc: StoredDoc, key: string): unknown {
	return walk(doc?.values, key);
}

function walk(root: unknown, key: string): unknown {
	let cur: unknown = root;
	for (const part of key.split(".")) {
		if (!isObj(cur) || !has(cur, part)) return undefined;
		cur = cur[part];
	}
	return cur;
}

const NONE = Symbol("none");

/**
 * Env names whose real reader treats only the exact string "true" as true
 * (api.service.ts: `process.env.USE_POLLING === "true"`). Display must match it.
 */
const STRICT_TRUE_ENV = new Set(["USE_POLLING"]);

/** Parse an env string by setting type; NONE when absent or unparseable. */
function parseEnv(def: ISettingDef, env: NodeJS.ProcessEnv): unknown {
	if (!def.env) return NONE;
	const raw = env[def.env];
	if (raw === undefined || raw === "") return NONE;
	switch (def.type) {
		case "number":
		case "duration": {
			const n = Number(raw);
			return Number.isFinite(n) ? n : NONE;
		}
		case "boolean": {
			if (STRICT_TRUE_ENV.has(def.env)) return raw === "true";
			const v = raw.trim().toLowerCase();
			if (v === "true" || v === "1") return true;
			if (v === "false" || v === "0") return false;
			return NONE;
		}
		case "list":
		case "json":
			try {
				const parsed = JSON.parse(raw);
				if (def.type === "list" && !Array.isArray(parsed)) return NONE;
				return parsed;
			} catch {
				return NONE;
			}
		default:
			return raw;
	}
}

/** A stored secret is only valid as an `enc:v1:` token; anything else is corrupt and ignored. */
const hasStoredSecret = (v: unknown): boolean => isEncrypted(v);

function updatedAt(doc: StoredDoc, key: string): string | undefined {
	const m = walk(doc.meta, key);
	if (typeof m === "string") return m;
	if (isObj(m) && typeof m.updatedAt === "string") return m.updatedAt;
	return undefined;
}

/** Plaintext of a stored secret, or undefined when absent/undecryptable. Never logs. */
function storedSecret(stored: unknown, secretKey: Buffer | null): string | undefined {
	if (!isEncrypted(stored)) return undefined;
	if (!secretKey) return undefined;
	try {
		return decryptSecret(stored, secretKey);
	} catch {
		return undefined;
	}
}

/** Resolve every registered setting for display; secrets expose only `{hasValue, source}`. */
export function resolveAll(
	reg: Registry,
	doc: StoredDoc,
	env: NodeJS.ProcessEnv,
	secretKey: Buffer | null,
): Record<string, ISettingValueView> {
	const out: Record<string, ISettingValueView> = Object.create(null);
	for (const def of reg.defs) {
		const stored = getStored(doc, def.key);
		const at = updatedAt(doc, def.key);
		const withAt = (v: ISettingValueView): ISettingValueView => (at ? { ...v, updatedAt: at } : v);
		const envVal = parseEnv(def, env);
		if (def.type === "secret") {
			if (hasStoredSecret(stored)) out[def.key] = withAt({ hasValue: true, source: "db" });
			else if (envVal !== NONE) out[def.key] = { hasValue: true, source: "env" };
			else out[def.key] = { hasValue: false, source: "default" };
			continue;
		}
		if (stored !== undefined && stored !== null) {
			out[def.key] = withAt({ value: stored, source: "db" });
		} else if (envVal !== NONE) {
			out[def.key] = { value: envVal, source: "env" };
		} else if (def.default !== undefined) {
			out[def.key] = { value: def.default, source: "default" };
		} else {
			out[def.key] = { source: "default" };
		}
	}
	return out;
}

/**
 * Resolve the requested keys to plaintext for internal consumers.
 * Keys with no value (or an undecryptable secret) are omitted.
 * @throws for a key not in the registry.
 */
export function resolvePlain(
	reg: Registry,
	doc: StoredDoc,
	env: NodeJS.ProcessEnv,
	secretKey: Buffer | null,
	keys: string[],
): Record<string, unknown> {
	const out: Record<string, unknown> = Object.create(null);
	for (const key of keys) {
		const { value } = resolveOne(reg, doc, env, secretKey, key);
		if (value !== undefined) out[key] = value;
	}
	return { ...out };
}

export type SettingSource = "db" | "env" | "default";

/**
 * Where each requested key's plaintext value (as `resolvePlain` returns it) came from.
 * An undecryptable stored secret reports the env/default source actually used.
 * @throws for a key not in the registry.
 */
export function resolveSources(
	reg: Registry,
	doc: StoredDoc,
	env: NodeJS.ProcessEnv,
	secretKey: Buffer | null,
	keys: string[],
): Record<string, SettingSource> {
	const out: Record<string, SettingSource> = {};
	for (const key of keys) out[key] = resolveOne(reg, doc, env, secretKey, key).source;
	return out;
}

function resolveOne(
	reg: Registry,
	doc: StoredDoc,
	env: NodeJS.ProcessEnv,
	secretKey: Buffer | null,
	key: string,
): { value: unknown; source: SettingSource } {
	const def = reg.get(key);
	if (!def) throw new Error(`Unknown setting key "${key}"`);
	const stored = getStored(doc, key);
	const envVal = parseEnv(def, env);
	if (def.type === "secret") {
		const plain = storedSecret(stored, secretKey);
		if (plain !== undefined) return { value: plain, source: "db" };
		if (envVal !== NONE) return { value: envVal, source: "env" };
		return { value: undefined, source: "default" };
	}
	if (stored !== undefined && stored !== null) return { value: stored, source: "db" };
	if (envVal !== NONE) return { value: envVal, source: "env" };
	return { value: def.default, source: "default" };
}
