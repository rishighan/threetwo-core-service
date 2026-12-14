import type { ISettingDef } from "threetwo-ui-typings";
import { createRegistry } from "../../../utils/settings/registry";
import { validateValue, validatePatch } from "../../../utils/settings/validate";

const d = (o: Partial<ISettingDef> = {}): ISettingDef => ({
	key: "a.b",
	group: "G",
	label: "L",
	type: "string",
	apply: "live",
	...o,
});

describe("validateValue", () => {
	it("rejects readOnly", () => {
		expect(validateValue(d({ readOnly: true, apply: "restart" }), "x")).toBe("read-only");
	});
	it("accepts null as reset", () => {
		expect(validateValue(d({ type: "number" }), null)).toBeNull();
	});
	it("number", () => {
		const def = d({ type: "number", min: 1, max: 10 });
		for (const v of [NaN, Infinity, "5"]) {
			expect(validateValue(def, v)).toBe("must be a finite number");
		}
		expect(validateValue(def, 0)).toBe("must be >= 1");
		expect(validateValue(def, 11)).toBe("must be <= 10");
		expect(validateValue(def, 5)).toBeNull();
	});
	it("boolean", () => {
		expect(validateValue(d({ type: "boolean" }), "true")).not.toBeNull();
		expect(validateValue(d({ type: "boolean" }), true)).toBeNull();
	});
	it("enum", () => {
		const def = d({ type: "enum", options: [{ value: "a", label: "A" }] });
		expect(validateValue(def, "b")).not.toBeNull();
		expect(validateValue(def, "a")).toBeNull();
	});
	it("url", () => {
		expect(validateValue(d({ type: "url" }), "example.com")).not.toBeNull();
		expect(validateValue(d({ type: "url" }), "socks5://h:9050")).toBeNull();
	});
	it("path", () => {
		expect(validateValue(d({ type: "path" }), "")).not.toBeNull();
		expect(validateValue(d({ type: "path" }), "a\0b")).not.toBeNull();
		expect(validateValue(d({ type: "path" }), "/comics")).toBeNull();
	});
	it("duration", () => {
		expect(validateValue(d({ type: "duration" }), -1)).not.toBeNull();
		expect(validateValue(d({ type: "duration" }), 1.5)).not.toBeNull();
		expect(validateValue(d({ type: "duration" }), 1000)).toBeNull();
	});
	it("list", () => {
		expect(validateValue(d({ type: "list" }), "a")).not.toBeNull();
		expect(validateValue(d({ type: "list" }), ["a"])).toBeNull();
	});
	it("json", () => {
		expect(validateValue(d({ type: "json" }), [])).not.toBeNull();
		expect(validateValue(d({ type: "json" }), { a: 1 })).toBeNull();
	});
	it("too long", () => {
		expect(validateValue(d(), "x".repeat(4097))).toBe("too long");
		expect(validateValue(d({ type: "url" }), "http://" + "x".repeat(4100))).toBe("too long");
		expect(validateValue(d(), "x".repeat(4096))).toBeNull();
	});
	it("secret", () => {
		expect(validateValue(d({ type: "secret" }), "")).not.toBeNull();
		expect(validateValue(d({ type: "secret" }), "s3cret")).toBeNull();
	});
	it("pattern", () => {
		expect(validateValue(d({ pattern: "^[a-z]+$" }), "AB1")).toBe("invalid format");
		expect(validateValue(d({ pattern: "^[a-z]+$" }), "ab")).toBeNull();
	});
});

describe("validatePatch", () => {
	const reg = createRegistry([
		d({ key: "n.one", type: "number" }),
		d({ key: "n.two", type: "boolean" }),
		d({ key: "n.ro", readOnly: true, apply: "restart" }),
	]);
	it("reports every bad key at once", () => {
		expect(
			validatePatch(reg, { "n.one": "x", "n.two": "y", "n.ro": "z", nope: 1 })
		).toEqual({
			"n.one": "must be a finite number",
			"n.two": "must be a boolean",
			"n.ro": "read-only",
			nope: "unknown setting",
		});
	});
	it("returns {} when valid", () => {
		expect(validatePatch(reg, { "n.one": 3, "n.two": null })).toEqual({});
	});
});
