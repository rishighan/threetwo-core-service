import path from "path";
import { resolveInside } from "../../utils/path.utils";

const base = path.resolve("/srv/userdata");

describe("resolveInside", () => {
	it("resolves relative paths under the base", () => {
		expect(resolveInside(base, "expanded/analysis/x")).toBe(path.join(base, "expanded/analysis/x"));
		expect(resolveInside("/srv/userdata/", "a/./b/../c")).toBe(path.join(base, "a/c"));
	});

	it("accepts the base itself and absolute paths inside it", () => {
		expect(resolveInside(base, "")).toBe(base);
		expect(resolveInside(base, "/srv/userdata/covers/c.png")).toBe(path.join(base, "covers/c.png"));
	});

	it("allows names that merely start with dots", () => {
		expect(resolveInside(base, "..hidden")).toBe(path.join(base, "..hidden"));
	});

	it.each(["..", "../x", "a/../../x", "/etc/passwd", "/srv/userdata-evil/x", "/srv"])(
		"throws on escape: %s",
		(p) => {
			expect(() => resolveInside(base, p)).toThrow("outside the allowed directory");
		}
	);

	it("does not echo the offending path in the error", () => {
		expect(() => resolveInside(base, "../secret")).toThrow(/^Path is outside the allowed directory$/);
	});
});
