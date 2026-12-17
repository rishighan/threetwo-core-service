import { resolveInside } from "./path.utils";
import { DOWNLOAD_KINDS, REINDEX, validateDownload } from "./wanted.utils";
import { clientComplete, isFinished, Landing } from "./download.utils";

/** Mongo filter for the still-wanted record a finished download (DC++ bundle id or torrent infoHash) belongs to. */
export const downloadFilter = (download: unknown) => {
	const { kind, id } = validateDownload(download);
	return { "wanted.download.kind": kind, "wanted.download.id": id, "acquisition.source.wanted": true };
};

/** The fields a library import writes for a file (jobqueue enqueue.async), from extractFromArchive's result. */
export const fileImportFields = (result: any, inferredIssue: unknown) => {
	const { name, filePath, fileSize, extension, mimeType, containedIn, cover, comicInfoJSON } = result;
	return {
		importStatus: { isImported: true, tagged: false, matchedResult: { score: "0" } },
		rawFileDetails: { name, filePath, fileSize, extension, mimeType, containedIn, cover },
		inferredMetadata: { issue: inferredIssue },
		comicInfo: comicInfoJSON,
	};
};

/**
 * Puts an imported file into its want and clears the want. Canonical metadata, the other
 * sourced metadata and wanted.* stay; wanted.download stays as the audit of what was fetched.
 */
export const fulfilWantUpdate = (want: any, f: ReturnType<typeof fileImportFields>) => ({
	$set: {
		importStatus: f.importStatus,
		rawFileDetails: f.rawFileDetails,
		inferredMetadata: f.inferredMetadata,
		"sourcedMetadata.comicInfo": f.comicInfo ?? {},
		"acquisition.source.wanted": false,
		// A null lastSearch has no candidates, and Mongo cannot set a field inside null.
		...(want?.wanted?.lastSearch ? { "wanted.lastSearch.candidates": [] } : {}),
	},
	$unset: { "wanted.download.error": "" },
});

/** Stored when a download finished but holds no comic archive (the client passes file: null). */
export const NO_COMIC_FILE = "No comic file in the download";
/** Stored when the client said complete but the file never landed within the wait. */
export const FILE_NOT_FOUND = "File not found after completion";
/** Stored when another library record already holds the file (e.g. a library import ran first). */
export const ALREADY_IN_LIBRARY = "File already in the library";

const SAFE_ERRORS = ["Path is outside the allowed directory", NO_COMIC_FILE, FILE_NOT_FOUND, ALREADY_IN_LIBRARY];

/** A failure note safe to store and show: a known message without a path, else a generic one. */
export const importError = (err: any) => (SAFE_ERRORS.includes(err?.message) ? err.message : "Import failed");

export type FinishedDownload = {
	download: unknown;
	/** The comic archive, relative to or inside root; null when the download holds none. */
	file: string | null;
	/** The file size the client reports, when it reports one. */
	size?: number;
	/** The client's completion signals, e.g. { progress: true, state: true }. */
	signals: Record<string, boolean>;
};

export type ImportDeps = {
	root: string;
	extract: (filePath: string) => Promise<ReturnType<typeof fileImportFields>>;
	verify: (filePath: string, expectedSize?: number) => Promise<Landing>;
	/** How long a completed download may wait for its file before the want records FILE_NOT_FOUND. */
	waitMs: number;
	now?: Date;
};

/**
 * Import a finished download into the want it was started for, only when every client signal
 * says complete AND the file has landed (isFinished). `extract` reads the archive (the same
 * extraction the library import runs). An unknown or already imported download changes nothing.
 * A completed download whose file is not there or not stable yet is "waiting" (retried by the
 * caller's next poll) until waitMs after the first such call. On failure the want stays wanted
 * and carries wanted.download.error. Writes use findOneAndUpdate (its mongoosastic hook re-indexes).
 */
export const importIntoWant = async (model: any, d: FinishedDownload, deps: ImportDeps) => {
	if (!clientComplete(d.signals)) return { ok: true, state: "not-complete" };
	const want = await model.findOne(downloadFilter(d.download)).lean();
	if (!want) return { ok: true, state: "none" };
	const stillWanted = { _id: want._id, "acquisition.source.wanted": true };
	const now = deps.now ?? new Date();
	try {
		if (!d.file) throw new Error(NO_COMIC_FILE);
		const full = resolveInside(deps.root, d.file);
		if (await model.exists({ "rawFileDetails.filePath": full, _id: { $ne: want._id } })) throw new Error(ALREADY_IN_LIBRARY);
		const landing = await deps.verify(full, d.size);
		const verdict = isFinished({ clientSignals: d.signals, landing });
		if (verdict === "no-comic") throw new Error(NO_COMIC_FILE);
		if (verdict === "waiting") {
			const since = want.wanted?.download?.completedAt;
			if (since && now.getTime() - new Date(since).getTime() > deps.waitMs) throw new Error(FILE_NOT_FOUND);
			if (!since) await model.findOneAndUpdate(stillWanted, { $set: { "wanted.download.completedAt": now } }, REINDEX);
			return { ok: true, state: "waiting", reason: landing.reason };
		}
		const fields = await deps.extract(full);
		const doc = await model.findOneAndUpdate(stillWanted, fulfilWantUpdate(want, fields), REINDEX);
		return { ok: true, state: doc ? "imported" : "none", comic: doc };
	} catch (err) {
		await model.findOneAndUpdate(stillWanted, { $set: { "wanted.download.error": importError(err) } }, REINDEX);
		return { ok: false, state: "error", reason: importError(err) };
	}
};

/** Most download wants one poll looks at. */
export const MAX_DOWNLOAD_WANTS = 100;

/**
 * Still-wanted records waiting on a download of `kind`, as { id, _id }, for the completion
 * pollers (DC++ bundle id / torrent infoHash). A want whose import already failed is left out
 * until a new download is recorded, so a broken download is not re-extracted on every poll.
 */
export const listDownloadWants = async (model: any, kind: unknown, limit = MAX_DOWNLOAD_WANTS) => {
	if (!DOWNLOAD_KINDS.includes(kind as any)) throw new Error("download.kind must be one of " + DOWNLOAD_KINDS.join("|"));
	const docs = await model
		.find(
			{ "wanted.download.kind": kind, "acquisition.source.wanted": true, "wanted.download.error": null },
			{ "wanted.download.id": 1 }
		)
		.limit(Math.min(limit, MAX_DOWNLOAD_WANTS))
		.lean();
	return docs.map((d: any) => ({ id: d.wanted.download.id, _id: String(d._id) }));
};
