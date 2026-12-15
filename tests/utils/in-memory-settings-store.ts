import type { StoredDoc } from "../../utils/settings/resolve";
import { SettingsStore, VersionConflictError, assertSafeKey, assertNoOverlap } from "../../utils/settings/store";

const clone = <T>(v: T): T => structuredClone(v);

/** Test double mirroring MongoSettingsStore's version/conflict semantics. */
export class InMemorySettingsStore implements SettingsStore {
	private doc: StoredDoc = { version: 0, values: {} };
	auditLog: { key: string; action: "set" | "reset"; at: Date }[] = [];

	async load(): Promise<StoredDoc> {
		return clone(this.doc);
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
		if (baseVersion !== this.doc.version) throw new VersionConflictError(this.doc.version);

		const next = clone(this.doc);
		if (baseVersion === 0) next.schemaVersion = 1;
		next.meta = next.meta ?? {};
		for (const [k, v] of Object.entries(set)) {
			put(next.values, k, v);
			put(next.meta as Record<string, unknown>, `${k}.updatedAt`, at);
		}
		for (const k of unset) {
			del(next.values, k);
			del(next.meta as Record<string, unknown>, k);
		}
		next.version = baseVersion + 1;
		this.doc = next;
		return clone(next);
	}

	async markLegacyMigrated(at: Date): Promise<void> {
		this.doc = { ...this.doc, legacyMigratedAt: at };
	}

	async audit(entries: { key: string; action: "set" | "reset"; at: Date }[]): Promise<void> {
		this.auditLog.push(...entries.map(({ key, action, at }) => ({ key, action, at })));
	}
}

function put(root: Record<string, any>, path: string, value: unknown): void {
	const parts = path.split(".");
	let cur = root;
	for (const p of parts.slice(0, -1)) {
		if (cur[p] === null || typeof cur[p] !== "object") cur[p] = {};
		cur = cur[p];
	}
	cur[parts[parts.length - 1]] = value;
}

function del(root: Record<string, any>, path: string): void {
	const parts = path.split(".");
	let cur = root;
	for (const p of parts.slice(0, -1)) {
		if (cur[p] === null || typeof cur[p] !== "object") return;
		cur = cur[p];
	}
	delete cur[parts[parts.length - 1]];
}
