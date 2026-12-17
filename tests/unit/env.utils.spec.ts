import { elasticsearchAuth, requireEnv } from "../../utils/env.utils";

describe("requireEnv", () => {
	it("returns the value when set", () => {
		expect(requireEnv("A", { A: "x" })).toBe("x");
	});

	it("throws naming the variable when missing or empty", () => {
		expect(() => requireEnv("A", {})).toThrow("Missing required environment variable A");
		expect(() => requireEnv("A", { A: "" })).toThrow("A");
	});
});

describe("elasticsearchAuth", () => {
	it("reads username and password from env", () => {
		expect(
			elasticsearchAuth({ ELASTICSEARCH_USERNAME: "reader", ELASTICSEARCH_PASSWORD: "pw" })
		).toEqual({ username: "reader", password: "pw" });
	});

	it("defaults the username to elastic", () => {
		expect(elasticsearchAuth({ ELASTICSEARCH_PASSWORD: "pw" })?.username).toBe("elastic");
	});

	it("leaves auth to the URI when it carries credentials", () => {
		expect(elasticsearchAuth({ ELASTICSEARCH_URI: "http://u:p@es:9200" })).toBeUndefined();
	});

	it("throws a startup error without leaking values when the password is missing", () => {
		expect(() => elasticsearchAuth({ ELASTICSEARCH_USERNAME: "reader" })).toThrow(
			"Missing required environment variable ELASTICSEARCH_PASSWORD"
		);
	});
});
