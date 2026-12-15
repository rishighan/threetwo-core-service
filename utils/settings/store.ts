import type { StoredDoc } from "./resolve";

export class VersionConflictError extends Error {
	currentVersion: number;
	constructor(currentVersion: number) {
		super(`Settings version conflict (current version ${currentVersion})`);
		this.name = "VersionConflictError";
		this.currentVersion = currentVersion;
	}
}

export interface SettingsStore {
	load(): Promise<StoredDoc>;
	apply(
		baseVersion: number,
		set: Record<string, unknown>,
		unset: string[],
		at: Date
	): Promise<StoredDoc>;
	audit(entries: { key: string; action: "set" | "reset"; at: Date }[]): Promise<void>;
	/** Record that the legacy migration is done. Does not change `version`. */
	markLegacyMigrated(at: Date): Promise<void>;
}

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/** Reject keys that are unsafe as a Mongo update path or as a JS property path. */
export function assertSafeKey(key: string): void {
	if (typeof key !== "string" || key.length === 0) {
		throw new Error("Invalid settings key: empty");
	}
	for (const seg of key.split(".")) {
		if (seg.length === 0 || seg.startsWith("$") || FORBIDDEN_SEGMENTS.has(seg)) {
			throw new Error(`Invalid settings key: ${JSON.stringify(key)}`);
		}
	}
}

/**
 * Reject set/unset key lists where two keys are equal or one is a dot-prefix of
 * another (`a.b` vs `a.b.c`; `a.bc` is not a prefix of `a.b`). Mongo fails such
 * updates with a raw path-conflict error.
 */
export function assertNoOverlap(setKeys: string[], unsetKeys: string[]): void {
	const all = [...setKeys, ...unsetKeys];
	for (let i = 0; i < all.length; i++) {
		for (let j = i + 1; j < all.length; j++) {
			const a = all[i];
			const b = all[j];
			if (a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)) {
				throw new Error(
					`Invalid settings update: overlapping keys ${JSON.stringify(a)} and ${JSON.stringify(b)}`
				);
			}
		}
	}
}

export const SETTINGS_DOC_ID = "app";
export const SETTINGS_SCHEMA_VERSION = 1;

export class MongoSettingsStore implements SettingsStore {
	constructor(private model: any, private auditModel: any) {}

	async load(): Promise<StoredDoc> {
		const doc = await this.model.findOne({ _id: SETTINGS_DOC_ID }, null, { lean: true });
		return toDoc(doc);
	}

	async apply(
		baseVersion: number,
		set: Record<string, unknown>,
		unset: string[],
		at: Date
	): Promise<StoredDoc> {
		Object.keys(set).forEach(assertSafeKey);
		unset.forEach(assertSafeKey);
		assertNoOverlap(Object.keys(set), unset);

		const $set: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(set)) {
			$set[`values.${k}`] = v;
			$set[`meta.${k}.updatedAt`] = at;
		}
		const $unset: Record<string, ""> = {};
		for (const k of unset) {
			$unset[`values.${k}`] = "";
			$unset[`meta.${k}`] = "";
		}
		const update: Record<string, unknown> = { $inc: { version: 1 } };
		if (Object.keys($set).length) update.$set = $set;
		if (Object.keys($unset).length) update.$unset = $unset;
		if (baseVersion === 0) {
			update.$setOnInsert = { schemaVersion: SETTINGS_SCHEMA_VERSION };
		}

		let res: any;
		try {
			res = await this.model.findOneAndUpdate(
				{ _id: SETTINGS_DOC_ID, version: baseVersion },
				update,
				{ new: true, upsert: baseVersion === 0, lean: true }
			);
		} catch (err: any) {
			// Upsert against an existing doc with a different version: duplicate _id.
			if (err && err.code === 11000) throw new VersionConflictError((await this.load()).version);
			throw err;
		}
		if (!res) throw new VersionConflictError((await this.load()).version);
		return toDoc(res);
	}

	async markLegacyMigrated(at: Date): Promise<void> {
		try {
			await this.model.updateOne(
				{ _id: SETTINGS_DOC_ID },
				{
					$set: { legacyMigratedAt: at },
					$setOnInsert: { version: 0, schemaVersion: SETTINGS_SCHEMA_VERSION },
				},
				{ upsert: true }
			);
		} catch (err: any) {
			// Concurrent first insert: the other writer created the doc; set the marker on it.
			if (err && err.code === 11000) {
				await this.model.updateOne({ _id: SETTINGS_DOC_ID }, { $set: { legacyMigratedAt: at } });
				return;
			}
			throw err;
		}
	}

	async audit(entries: { key: string; action: "set" | "reset"; at: Date }[]): Promise<void> {
		if (!entries.length) return;
		await this.auditModel.insertMany(
			entries.map(({ key, at, action }) => ({ key, at, action }))
		);
	}
}

function toDoc(raw: any): StoredDoc {
	if (!raw) return { version: 0, values: {} };
	const doc: StoredDoc = { version: raw.version ?? 0, values: raw.values ?? {} };
	if (raw.schemaVersion !== undefined) doc.schemaVersion = raw.schemaVersion;
	if (raw.meta !== undefined) doc.meta = raw.meta;
	if (raw.legacyMigratedAt) doc.legacyMigratedAt = raw.legacyMigratedAt;
	return doc;
}
