import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
} from "crypto";
import * as fs from "fs";
import * as path from "path";

const PREFIX = "enc:v1:";
const KEY_FILE = ".settings.key";

/** Encrypt with AES-256-GCM; returns `enc:v1:<iv>:<tag>:<ciphertext>` (base64 parts). */
export function encryptSecret(plain: string, key: Buffer): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

/** Decrypt a token; any failure throws a generic error that never includes secret material. */
export function decryptSecret(token: string, key: Buffer): string {
	try {
		if (!isEncrypted(token)) throw new Error();
		const parts = token.slice(PREFIX.length).split(":");
		if (parts.length !== 3) throw new Error();
		const [iv, tag, ct] = parts.map((p) => Buffer.from(p, "base64"));
		if (iv.length !== 12 || tag.length !== 16) throw new Error();
		const d = createDecipheriv("aes-256-gcm", key, iv);
		d.setAuthTag(tag);
		return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
	} catch {
		throw new Error("invalid secret token");
	}
}

export function isEncrypted(v: unknown): v is string {
	return typeof v === "string" && v.startsWith(PREFIX);
}

/**
 * Resolve the encryption key: env var first, else a 0600 key file in userdataDir
 * (created if missing). Returns null when the directory cannot be written.
 */
export function loadSecretKey(opts: {
	envKey?: string;
	userdataDir: string;
}): Buffer | null {
	if (opts.envKey) {
		const k = Buffer.from(opts.envKey, "base64");
		if (k.length !== 32) {
			throw new Error("SETTINGS_SECRET_KEY must be base64 for 32 bytes");
		}
		return k;
	}
	const file = path.join(opts.userdataDir, KEY_FILE);
	try {
		if (fs.existsSync(file)) {
			const k = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
			if (k.length === 32) return k;
			return null;
		}
		fs.mkdirSync(opts.userdataDir, { recursive: true });
		const k = randomBytes(32);
		// Write to a unique temp file, then hard-link into place: link() is atomic
		// and fails with EEXIST rather than overwriting, so the final file is never
		// observable empty and racing processes agree on one key.
		const tmp = path.join(
			opts.userdataDir,
			`${KEY_FILE}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
		);
		try {
			fs.writeFileSync(tmp, k.toString("base64"), { mode: 0o600, flag: "wx" });
			fs.linkSync(tmp, file);
		} catch (e: any) {
			if (e?.code === "EEXIST") {
				const existing = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
				return existing.length === 32 ? existing : null;
			}
			throw e;
		} finally {
			try {
				fs.unlinkSync(tmp);
			} catch {
				/* temp file may not exist */
			}
		}
		return k;
	} catch {
		return null;
	}
}
