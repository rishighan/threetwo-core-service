import { isAllowedOrigin } from "../../utils/cors.utils";

describe("isAllowedOrigin", () => {
	it.each([
		"http://localhost:5173",
		"http://127.0.0.1:3000",
		"http://[::1]:5173",
		"http://192.168.1.122:8050",
		"https://10.0.0.4",
		"http://172.20.1.1:5173",
	])("allows LAN origin %s by default", (origin) => {
		expect(isAllowedOrigin(origin, {})).toBe(true);
	});

	it.each([
		"https://evil.example",
		"http://172.32.0.1",
		"http://192.168.1.1.evil.example",
		"file://localhost",
		"null",
		"*",
	])("rejects %s by default", (origin) => {
		expect(isAllowedOrigin(origin, {})).toBe(false);
	});

	it("uses only CORS_ORIGINS when set", () => {
		const env = { CORS_ORIGINS: "https://comics.example, http://192.168.1.5:5173" };
		expect(isAllowedOrigin("https://comics.example", env)).toBe(true);
		expect(isAllowedOrigin("http://192.168.1.5:5173", env)).toBe(true);
		expect(isAllowedOrigin("http://localhost:5173", env)).toBe(false);
	});
});
