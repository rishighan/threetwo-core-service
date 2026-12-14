/**
 * @jest-environment node
 */
import { describe, it, expect, jest, afterEach } from "@jest/globals";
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

// eslint-disable-next-line @typescript-eslint/no-var-requires
const fsMod = require("fs");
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
	it("throws on a truncated tag and on a wrong part count", () => {
		const k = key();
		const parts = encryptSecret("secret", k).split(":");
		const short = [...parts];
		short[3] = randomBytes(12).toString("base64");
		expect(() => decryptSecret(short.join(":"), k)).toThrow("invalid secret token");
		expect(() => decryptSecret("enc:v1:a:b", k)).toThrow("invalid secret token");
		expect(() => decryptSecret("enc:v1:a:b:c:d", k)).toThrow("invalid secret token");
	});
	it("isEncrypted rejects non-tokens", () => {
		expect(isEncrypted("plain")).toBe(false);
		expect(isEncrypted(5)).toBe(false);
	});
});

describe("loadSecretKey", () => {
	afterEach(() => jest.restoreAllMocks());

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
	it("returns an existing key (race) and leaves no temp files", () => {
		const dir = tmp();
		const existing = key();
		fs.writeFileSync(path.join(dir, ".settings.key"), existing.toString("base64"), { mode: 0o600 });
		expect(loadSecretKey({ userdataDir: dir })).toEqual(existing);
		expect(fs.readdirSync(dir)).toEqual([".settings.key"]);
	});
	it("leaves only the key file after a normal create", () => {
		const dir = tmp();
		loadSecretKey({ userdataDir: dir });
		expect(fs.readdirSync(dir)).toEqual([".settings.key"]);
	});
	it("agrees with the winner when link hits EEXIST", () => {
		const dir = tmp();
		const winner = key();
		jest.spyOn(fsMod, "linkSync").mockImplementation(() => {
			fs.writeFileSync(path.join(dir, ".settings.key"), winner.toString("base64"));
			throw Object.assign(new Error("exists"), { code: "EEXIST" });
		});
		expect(loadSecretKey({ userdataDir: dir })).toEqual(winner);
		expect(fs.readdirSync(dir)).toEqual([".settings.key"]);
	});
	it("returns null and leaves no temp file when link fails", () => {
		const dir = tmp();
		jest.spyOn(fsMod, "linkSync").mockImplementation(() => {
			throw Object.assign(new Error("boom"), { code: "EIO" });
		});
		expect(loadSecretKey({ userdataDir: dir })).toBeNull();
		expect(fs.readdirSync(dir)).toEqual([]);
	});
	it.each(["EPERM", "ENOTSUP", "EXDEV"])("falls back to exclusive create when link fails with %s", (code) => {
		const dir = tmp();
		jest.spyOn(fsMod, "linkSync").mockImplementation(() => {
			throw Object.assign(new Error("nolink"), { code });
		});
		const a = loadSecretKey({ userdataDir: dir })!;
		expect(a.length).toBe(32);
		expect(fs.statSync(path.join(dir, ".settings.key")).mode & 0o777).toBe(0o600);
		expect(fs.readdirSync(dir)).toEqual([".settings.key"]);
		expect(loadSecretKey({ userdataDir: dir })).toEqual(a);
	});
	it("fallback converges on the winner when exclusive create hits EEXIST", () => {
		const dir = tmp();
		const winner = key();
		jest.spyOn(fsMod, "linkSync").mockImplementation(() => {
			throw Object.assign(new Error("nolink"), { code: "EPERM" });
		});
		const realOpen = fs.openSync;
		jest.spyOn(fsMod, "openSync").mockImplementation(((p: any, f: any, m: any) => {
			if (String(p).endsWith(".settings.key") && f === "wx") {
				fs.writeFileSync(path.join(dir, ".settings.key"), winner.toString("base64"));
			}
			return realOpen(p, f, m);
		}) as any);
		expect(loadSecretKey({ userdataDir: dir })).toEqual(winner);
		expect(fs.readdirSync(dir)).toEqual([".settings.key"]);
	});
});
