import type { ISettingDef } from "threetwo-ui-typings";
import { createRegistry } from "../../../utils/settings/registry";
import { encryptSecret } from "../../../utils/settings/crypto";
import { resolveAll, resolvePlain, StoredDoc } from "../../../utils/settings/resolve";

const d = (o: Partial<ISettingDef>): ISettingDef => ({
	key: "a.b", group: "G", label: "L", type: "string", apply: "live", ...o,
});
const reg = createRegistry([
	d({ key: "s.str", env: "E_STR", default: "def" }),
	d({ key: "s.num", type: "number", env: "E_NUM", default: 1 }),
	d({ key: "s.bool", type: "boolean", env: "E_BOOL", default: false }),
	d({ key: "s.list", type: "list", env: "E_LIST" }),
	d({ key: "s.nodef" }),
	d({ key: "sec.token", type: "secret", env: "E_SEC" }),
]);
const key = Buffer.alloc(32, 7);
const doc = (values: Record<string, unknown> = {}, meta?: Record<string, unknown>): StoredDoc => ({
	version: 1, values, meta,
});

describe("resolveAll precedence", () => {
	it("default when nothing set", () => {
		const r = resolveAll(reg, doc(), {}, key);
		expect(r["s.str"]).toEqual({ value: "def", source: "default" });
		expect(r["s.nodef"]).toEqual({ source: "default" });
	});
	it("env beats default and parses by type", () => {
		const r = resolveAll(reg, doc(), { E_STR: "x", E_NUM: "5000", E_BOOL: "true", E_LIST: '["a","b"]' }, key);
		expect(r["s.str"]).toEqual({ value: "x", source: "env" });
		expect(r["s.num"]).toEqual({ value: 5000, source: "env" });
		expect(r["s.bool"]).toEqual({ value: true, source: "env" });
		expect(r["s.list"]).toEqual({ value: ["a", "b"], source: "env" });
	});
	it("db beats env, reading nested values; updatedAt from meta", () => {
		const r = resolveAll(reg, doc({ s: { str: "dbv", num: 9 } }, { s: { str: { updatedAt: "2026-01-01T00:00:00Z" } } }), { E_STR: "x" }, key);
		expect(r["s.str"]).toEqual({ value: "dbv", source: "db", updatedAt: "2026-01-01T00:00:00Z" });
		expect(r["s.num"]).toEqual({ value: 9, source: "db" });
	});
	it("ignores inherited/prototype keys", () => {
		const r = resolveAll(reg, doc(), {}, key);
		expect(r["s.str"].source).toBe("default");
		expect(() => resolveAll(createRegistry([d({ key: "__proto__.x" })]), doc(), {}, key)).not.toThrow();
		expect(({} as any).x).toBeUndefined();
	});
});

describe("secrets", () => {
	const SECRET = "S3CR3T-xyz";
	const stored = doc({ sec: { token: encryptSecret(SECRET, key) } });
	it("resolveAll masks and never contains plaintext or token", () => {
		const r = resolveAll(reg, stored, { E_SEC: "ENVSECRET" }, key);
		expect(r["sec.token"]).toEqual({ hasValue: true, source: "db" });
		const s = JSON.stringify(r);
		expect(s).not.toContain(SECRET);
		expect(s).not.toContain("enc:v1:");
		expect(s).not.toContain("ENVSECRET");
	});
	it("env-only secret reports hasValue/env; none reports false", () => {
		expect(resolveAll(reg, doc(), { E_SEC: "z" }, key)["sec.token"]).toEqual({ hasValue: true, source: "env" });
		expect(resolveAll(reg, doc(), {}, key)["sec.token"]).toEqual({ hasValue: false, source: "default" });
	});
	it("resolvePlain decrypts", () => {
		expect(resolvePlain(reg, stored, {}, key, ["sec.token"])).toEqual({ "sec.token": SECRET });
	});
	it("null key: hasValue true in resolveAll, omitted/env in resolvePlain", () => {
		expect(resolveAll(reg, stored, {}, null)["sec.token"]).toEqual({ hasValue: true, source: "db" });
		expect(resolvePlain(reg, stored, {}, null, ["sec.token"])).toEqual({});
		expect(resolvePlain(reg, stored, { E_SEC: "envv" }, null, ["sec.token"])).toEqual({ "sec.token": "envv" });
	});
	it("unprefixed stored secret is ignored by both and falls back to env", () => {
		const raw = doc({ sec: { token: "PLAINLEAK" } });
		const env = { E_SEC: "envv" };
		expect(resolvePlain(reg, raw, env, key, ["sec.token"])).toEqual({ "sec.token": "envv" });
		expect(resolveAll(reg, raw, env, key)["sec.token"]).toEqual({ hasValue: true, source: "env" });
		expect(JSON.stringify(resolveAll(reg, raw, env, key))).not.toContain("PLAINLEAK");
		expect(resolvePlain(reg, raw, {}, key, ["sec.token"])).toEqual({});
		expect(resolveAll(reg, raw, {}, key)["sec.token"]).toEqual({ hasValue: false, source: "default" });
	});
	it("decrypt failure falls back to env value", () => {
		const bad = doc({ sec: { token: "enc:v1:AAAA:BBBB:CCCC" } });
		expect(resolvePlain(reg, bad, { E_SEC: "envv" }, key, ["sec.token"])).toEqual({ "sec.token": "envv" });
	});
	it("decrypt failure does not leak and falls back", () => {
		const bad = doc({ sec: { token: "enc:v1:AAAA:BBBB:CCCC" } });
		expect(resolvePlain(reg, bad, {}, key, ["sec.token"])).toEqual({});
	});
});

describe("resolvePlain", () => {
	it("returns plaintext values with precedence", () => {
		expect(resolvePlain(reg, doc({ s: { num: 3 } }), { E_STR: "x" }, key, ["s.num", "s.str", "s.bool"]))
			.toEqual({ "s.num": 3, "s.str": "x", "s.bool": false });
	});
	it("throws on unknown key", () => {
		expect(() => resolvePlain(reg, doc(), {}, key, ["nope"])).toThrow(/unknown/i);
	});
});
