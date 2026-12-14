/**
 * @jest-environment node
 */
import { describe, it, expect } from "@jest/globals";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { randomBytes } from "crypto";
import {
	encryptSecret,
	decryptSecret,
	isEncrypted,
	loadSecretKey,
} from "../../../utils/settings/crypto";

const key = () => randomBytes(32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tt-key-"));

describe("encryptSecret/decryptSecret", () => {
	it.each(["pässwörd:with:colons", "x".repeat(4096)])("round trips %#", (s) => {
		const k = key();
		const t = encryptSecret(s, k);
		expect(t.startsWith("enc:v1:")).toBe(true);
		expect(isEncrypted(t)).toBe(true);
		expect(decryptSecret(t, k)).toBe(s);
	});
	it("uses a random IV", () => {
		const k = key();
		expect(encryptSecret("a", k)).not.toBe(encryptSecret("a", k));
	});
	it("throws on tamper", () => {
		const k = key();
		const parts = encryptSecret("secret", k).split(":");
		const ct = Buffer.from(parts[4], "base64");
		ct[0] ^= 1;
		parts[4] = ct.toString("base64");
		expect(() => decryptSecret(parts.join(":"), k)).toThrow("invalid secret token");
	});
	it("throws on wrong key and bad format", () => {
		const t = encryptSecret("secret", key());
		expect(() => decryptSecret(t, key())).toThrow("invalid secret token");
		expect(() => decryptSecret("garbage", key())).toThrow("invalid secret token");
	});
	it("isEncrypted rejects non-tokens", () => {
		expect(isEncrypted("plain")).toBe(false);
		expect(isEncrypted(5)).toBe(false);
	});
});

describe("loadSecretKey", () => {
	it("prefers env", () => {
		const k = key();
		expect(loadSecretKey({ envKey: k.toString("base64"), userdataDir: tmp() })).toEqual(k);
	});
	it("throws on a 16-byte env key", () => {
		expect(() =>
			loadSecretKey({ envKey: randomBytes(16).toString("base64"), userdataDir: tmp() }),
		).toThrow("SETTINGS_SECRET_KEY must be base64 for 32 bytes");
	});
	it("creates a 0600 file and reuses it", () => {
		const dir = tmp();
		const a = loadSecretKey({ userdataDir: dir })!;
		expect(a.length).toBe(32);
		expect(fs.statSync(path.join(dir, ".settings.key")).mode & 0o777).toBe(0o600);
		expect(loadSecretKey({ userdataDir: dir })).toEqual(a);
	});
	it("returns null when the directory is not writable", () => {
		const dir = tmp();
		const file = path.join(dir, "afile");
		fs.writeFileSync(file, "x");
		// a path beneath a regular file can never be created, even as root
		expect(loadSecretKey({ userdataDir: path.join(file, "sub") })).toBeNull();
	});
});
