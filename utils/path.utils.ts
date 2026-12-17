import path from "path";

/**
 * Resolves `p` against `base` (an absolute `p` stays as is) and returns the
 * absolute result, or throws if it falls outside `base`. Lexical only: `..`
 * segments are normalised, symlinks are not followed.
 */
export const resolveInside = (base: string, p: string): string => {
	const root = path.resolve(base);
	const full = path.resolve(root, String(p));
	const rel = path.relative(root, full);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new Error("Path is outside the allowed directory");
	}
	return full;
};
