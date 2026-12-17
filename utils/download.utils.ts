import fs from "fs";
import path from "path";
import { resolveInside } from "./path.utils";

/** Comic archive extensions a finished download is imported from. */
export const COMIC_EXTENSIONS = [".cbz", ".cbr", ".cb7"];

export const isComicFile = (name: unknown) =>
	typeof name === "string" && COMIC_EXTENSIONS.includes(path.extname(name).toLowerCase());

/** The comic archive to import from a download's files: the largest one, or null when there is none. */
export const pickComicFile = (files: { name: string; size: number }[]): string | null =>
	files.filter((f) => isComicFile(f.name)).sort((a, b) => b.size - a.size)[0]?.name ?? null;

export type PathMap = { from: string; to: string } | null;

/** DOWNLOAD_PATH_MAP "clientPrefix=>coreDir" -> { from, to }; unset or malformed -> null (paths are used unchanged). */
export const parsePathMap = (raw: unknown): PathMap => {
	const [from, to, extra] = String(raw ?? "").split("=>").map((s) => s.trim());
	return from && to && extra === undefined ? { from, to } : null;
};

/** Rewrites a path the download client reports into the same file as this container sees it. */
export const mapDownloadPath = (p: string, map: PathMap): string => {
	if (!map) return p;
	const from = map.from.replace(/[\\/]+$/, "");
	if (p !== from && !p.startsWith(`${from}/`) && !p.startsWith(`${from}\\`)) return p;
	return path.posix.join(map.to, p.slice(from.length).replace(/\\/g, "/"));
};

/** AirDC++ bundle status ids that mean the bundle is fully downloaded. */
export const BUNDLE_DONE = ["completed", "shared"];

/** Whether an AirDC++ `queue_bundle_status` event (a bundle) says the bundle is fully downloaded. */
export const bundleDone = (bundle: any) =>
	bundle?.id != null && (bundle.status?.completed === true || BUNDLE_DONE.includes(bundle.status?.id));

/**
 * A finished bundle as { id, target, directory }, or null. `directory` is true for a
 * directory bundle, whose target is the folder holding the files.
 */
export const bundleCompleted = (bundle: any) => {
	if (!bundleDone(bundle) || typeof bundle.target !== "string" || !bundle.target) return null;
	const directory = bundle.type?.id === "directory" || /[\\/]$/.test(bundle.target);
	return { id: String(bundle.id), target: bundle.target, directory };
};

/** The comic archive to import from a downloaded folder (searched recursively, inside root), or null. */
export const comicFileIn = async (root: string, dir: string) => {
	const full = resolveInside(root, dir);
	const names = (await fs.promises.readdir(full, { recursive: true })).filter(isComicFile);
	const files = await Promise.all(
		names.map(async (n) => ({ name: path.join(full, n), size: (await fs.promises.stat(path.join(full, n))).size }))
	);
	return pickComicFile(files);
};

type StatLike = { isFile(): boolean; size: number; mtimeMs: number };
export type Landing = { ok: boolean; reason?: "missing" | "not-a-file" | "not-comic" | "empty" | "size-mismatch" | "unstable" };

/**
 * Has the finished download's file landed? `file` is already resolved inside the comics
 * directory. It must be a regular comic archive, non-empty, of the size the client reports
 * (when it reports one), and stable: two stats `stableMs` apart with the same size and mtime.
 */
export const verifyLanding = async (
	file: string,
	opts: { expectedSize?: number; stableMs: number },
	deps: { stat: (p: string) => Promise<StatLike>; sleep: (ms: number) => Promise<unknown> }
): Promise<Landing> => {
	const stat = (p: string) => deps.stat(p).catch(() => null);
	const a = await stat(file);
	if (!a) return { ok: false, reason: "missing" };
	if (!a.isFile()) return { ok: false, reason: "not-a-file" };
	if (!isComicFile(file)) return { ok: false, reason: "not-comic" };
	if (a.size <= 0) return { ok: false, reason: "empty" };
	if (opts.expectedSize > 0 && a.size !== opts.expectedSize) return { ok: false, reason: "size-mismatch" };
	await deps.sleep(opts.stableMs);
	const b = await stat(file);
	if (!b || b.size !== a.size || b.mtimeMs !== a.mtimeMs) return { ok: false, reason: "unstable" };
	return { ok: true };
};

/** Every client signal ({ progress: true, ... }) says complete; no signals is not complete. */
export const clientComplete = (signals: Record<string, boolean>) => {
	const v = Object.values(signals ?? {});
	return v.length > 0 && v.every((s) => s === true);
};

/**
 * A download is finished only when every signal its client gave says complete AND its file
 * has landed. "waiting": the client says complete but the file is not there or not stable yet.
 */
export const isFinished = ({ clientSignals, landing }: { clientSignals: Record<string, boolean>; landing: Landing }) => {
	if (!clientComplete(clientSignals)) return "not-complete";
	if (landing.ok) return "finished";
	return landing.reason === "not-comic" ? "no-comic" : "waiting";
};

/** A duration from env (milliseconds, a positive integer), else the default. */
export const envMs = (name: string, def: number, env: NodeJS.ProcessEnv = process.env) => {
	const n = Number(env[name]);
	return Number.isInteger(n) && n > 0 ? n : def;
};
