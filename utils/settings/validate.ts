import type { ISettingDef } from "threetwo-ui-typings";
import type { Registry } from "./registry";

const MAX_STRING = 4096;

const isPlainObject = (v: unknown): boolean =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Validate one value against its definition.
 * @returns an error message, or `null` when the value is valid.
 * `null` as a value means "reset to default" and is valid unless readOnly.
 */
export function validateValue(def: ISettingDef, value: unknown): string | null {
	if (def.readOnly) return "read-only";
	if (value === null) return null;
	if (typeof value === "string" && value.length > MAX_STRING) return "too long";

	switch (def.type) {
		case "number": {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				return "must be a finite number";
			}
			if (def.min !== undefined && value < def.min) return `must be >= ${def.min}`;
			if (def.max !== undefined && value > def.max) return `must be <= ${def.max}`;
			return null;
		}
		case "boolean":
			return typeof value === "boolean" ? null : "must be a boolean";
		case "enum":
			return typeof value === "string" && (def.options ?? []).some((o) => o.value === value)
				? null
				: "must be one of the allowed options";
		case "url": {
			if (typeof value !== "string") return "must be a string";
			try {
				new URL(value);
			} catch {
				return "must be a valid URL";
			}
			break;
		}
		case "path":
			if (typeof value !== "string") return "must be a string";
			if (value === "") return "must not be empty";
			if (value.includes("\0")) return "invalid path";
			break;
		case "duration":
			if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
				return "must be a non-negative integer";
			}
			return null;
		case "list":
			return Array.isArray(value) ? null : "must be a list";
		case "json":
			return isPlainObject(value) ? null : "must be an object";
		case "secret":
			if (typeof value !== "string") return "must be a string";
			if (value === "") return "must not be empty";
			break;
		case "string":
			if (typeof value !== "string") return "must be a string";
			break;
	}

	if (def.pattern !== undefined && typeof value === "string") {
		if (!new RegExp(def.pattern).test(value)) return "invalid format";
	}
	return null;
}

/**
 * Validate a whole patch, collecting an error for every bad key.
 * @returns a map of key to message; `{}` means the patch is valid.
 */
export function validatePatch(
	reg: Registry,
	changes: Record<string, unknown>
): Record<string, string> {
	const errors: Record<string, string> = {};
	for (const [key, value] of Object.entries(changes)) {
		const def = reg.get(key);
		if (!def) {
			errors[key] = "unknown setting";
			continue;
		}
		const err = validateValue(def, value);
		if (err) errors[key] = err;
	}
	return errors;
}
