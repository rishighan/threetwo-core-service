import { maskUri, maskSecretString } from "../../../utils/settings/mask";

describe("maskUri", () => {
	it("masks the password in userinfo", () => {
		expect(maskUri("mongodb://u:p4ss@h:27017/db")).toBe("mongodb://u:***@h:27017/db");
	});
	it("returns URIs without userinfo unchanged", () => {
		expect(maskUri("redis://h:6379")).toBe("redis://h:6379");
	});
	it("returns undefined for undefined", () => {
		expect(maskUri(undefined)).toBeUndefined();
	});
	it("returns (set) for unparseable strings", () => {
		expect(maskUri("not a uri")).toBe("(set)");
	});
});

describe("maskSecretString", () => {
	it("reports set / not set", () => {
		expect(maskSecretString("x")).toBe("(set)");
		expect(maskSecretString("")).toBe("(not set)");
		expect(maskSecretString(undefined)).toBe("(not set)");
	});
});
