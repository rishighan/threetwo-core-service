import { InMemorySettingsStore } from "../../utils/in-memory-settings-store";
import { MongoSettingsStore, VersionConflictError, assertNoOverlap } from "../../../utils/settings/store";

const at = new Date("2026-01-01T00:00:00Z");

const overlaps: [string, Record<string, unknown>, string[]][] = [
	["prefix within set", { "a.b": 1, "a.b.c": 2 }, []],
	["same key in set and unset", { a: 1 }, ["a"]],
	["set parent, unset child", { a: 1 }, ["a.b"]],
	["set child, unset parent", { "a.b": 1 }, ["a"]],
	["prefix within unset", {}, ["a", "a.b"]],
];

describe("assertNoOverlap", () => {
	it("rejects equal and dot-prefix keys, naming only keys", () => {
		expect(() => assertNoOverlap(["a.b", "a.b.c"], [])).toThrow(/a\.b.*a\.b\.c/);
		expect(() => assertNoOverlap(["a"], ["a"])).toThrow();
	});
	it("accepts non-prefix siblings", () => {
		expect(() => assertNoOverlap(["a.b"], ["a.bc"])).not.toThrow();
		expect(() => assertNoOverlap(["a.bc", "a.b"], [])).not.toThrow();
	});
});

describe("InMemorySettingsStore", () => {
	it.each(overlaps)("rejects overlap: %s", async (_n, set, unset) => {
		const s = new InMemorySettingsStore();
		await expect(s.apply(0, set, unset, at)).rejects.toThrow(/overlapping/);
	});
	it("accepts non-prefix siblings", async () => {
		const s = new InMemorySettingsStore();
		await s.apply(0, { "a.bc": 1 }, [], at);
		await expect(s.apply(1, { "a.b": 1 }, ["a.bc"], at)).resolves.toMatchObject({ version: 2 });
	});
	it("loads an empty doc when fresh", async () => {
		const s = new InMemorySettingsStore();
		expect(await s.load()).toEqual({ version: 0, values: {} });
	});
	it("applies a set and bumps the version", async () => {
		const s = new InMemorySettingsStore();
		const d = await s.apply(0, { "a.b": 1 }, [], at);
		expect(d.version).toBe(1);
		expect((d.values as any).a.b).toBe(1);
		expect((d.meta as any).a.b.updatedAt).toEqual(at);
	});
	it("throws VersionConflictError on a stale base", async () => {
		const s = new InMemorySettingsStore();
		await s.apply(0, { "a.b": 1 }, [], at);
		await expect(s.apply(0, { "a.b": 2 }, [], at)).rejects.toMatchObject({
			name: "VersionConflictError",
			currentVersion: 1,
		});
		await expect(s.apply(0, {}, [], at)).rejects.toBeInstanceOf(VersionConflictError);
	});
	it("unset removes value and meta", async () => {
		const s = new InMemorySettingsStore();
		await s.apply(0, { "a.b": 1, "a.c": 2 }, [], at);
		const d = await s.apply(1, {}, ["a.b"], at);
		expect(d.version).toBe(2);
		expect(d.values).toEqual({ a: { c: 2 } });
		expect((d.meta as any).a.b).toBeUndefined();
		expect((d.meta as any).a.c.updatedAt).toEqual(at);
	});
	it("rejects dangerous keys", async () => {
		const s = new InMemorySettingsStore();
		for (const k of ["__proto__.x", "a.constructor", "$a", "a..b", "", "a.$b", "a.prototype"]) {
			await expect(s.apply(0, { [k]: 1 }, [], at)).rejects.toThrow();
			await expect(s.apply(0, {}, [k], at)).rejects.toThrow();
		}
		expect(({} as any).x).toBeUndefined();
	});
	it("records audit entries without values", async () => {
		const s = new InMemorySettingsStore();
		await s.audit([{ key: "a.b", action: "set", at }]);
		expect(s.auditLog).toEqual([{ key: "a.b", action: "set", at }]);
	});
});

describe("MongoSettingsStore", () => {
	const mk = (impl: any = async () => ({ _id: "app", version: 1, values: {} })) => {
		const model = { findOneAndUpdate: jest.fn(impl), findOne: jest.fn(async () => null) };
		const auditModel = { insertMany: jest.fn(async () => undefined) };
		return { model, auditModel, store: new MongoSettingsStore(model, auditModel) };
	};
	it("load defaults when no doc", async () => {
		const { store } = mk();
		expect(await store.load()).toEqual({ version: 0, values: {} });
	});
	it("apply builds an optimistic atomic update", async () => {
		const { store, model } = mk();
		await store.apply(3, { "a.b": 1 }, ["c.d"], at);
		const [filter, update, opts] = model.findOneAndUpdate.mock.calls[0] as any[];
		expect(filter).toEqual({ _id: "app", version: 3 });
		expect(update.$set).toEqual({ "values.a.b": 1, "meta.a.b.updatedAt": at });
		expect(update.$unset).toEqual({ "values.c.d": "", "meta.c.d": "" });
		expect(update.$inc).toEqual({ version: 1 });
		expect(opts.new).toBe(true);
		expect(opts.upsert).toBeFalsy();
	});
	it("upserts when base is 0", async () => {
		const { store, model } = mk();
		await store.apply(0, { "a.b": 1 }, [], at);
		expect((model.findOneAndUpdate.mock.calls[0] as any[])[2].upsert).toBe(true);
	});
	it("maps duplicate key to VersionConflictError", async () => {
		const { store, model } = mk(async () => {
			throw Object.assign(new Error("dup"), { code: 11000 });
		});
		model.findOne.mockResolvedValue({ version: 4, values: {} } as any);
		await expect(store.apply(0, { a: 1 }, [], at)).rejects.toMatchObject({ currentVersion: 4 });
	});
	it("maps a null result (no match) to VersionConflictError", async () => {
		const { store, model } = mk(async () => null);
		model.findOne.mockResolvedValue({ version: 7, values: {} } as any);
		await expect(store.apply(2, { a: 1 }, [], at)).rejects.toBeInstanceOf(VersionConflictError);
		await expect(store.apply(2, { a: 1 }, [], at)).rejects.toMatchObject({ currentVersion: 7 });
	});
	it.each(overlaps)("rejects overlap before touching the db: %s", async (_n, set, unset) => {
		const { store, model } = mk();
		await expect(store.apply(0, set, unset, at)).rejects.toThrow(/overlapping/);
		expect(model.findOneAndUpdate).not.toHaveBeenCalled();
	});
	it("accepts non-prefix siblings", async () => {
		const { store, model } = mk();
		await store.apply(1, { "a.b": 1 }, ["a.bc"], at);
		expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
	});
	it("rejects dangerous keys before touching the db", async () => {
		const { store, model } = mk();
		await expect(store.apply(0, { "__proto__.x": 1 }, [], at)).rejects.toThrow();
		await expect(store.apply(0, {}, ["$where"], at)).rejects.toThrow();
		expect(model.findOneAndUpdate).not.toHaveBeenCalled();
	});
	it("audit inserts entries", async () => {
		const { store, auditModel } = mk();
		await store.audit([{ key: "a", action: "reset", at }]);
		expect(auditModel.insertMany).toHaveBeenCalledWith([{ key: "a", action: "reset", at }]);
		await store.audit([]);
		expect(auditModel.insertMany).toHaveBeenCalledTimes(1);
	});
});
