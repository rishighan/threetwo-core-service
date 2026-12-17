import { resolveInside } from "./path.utils";
import { validateDownload } from "./wanted.utils";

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

const SAFE_ERRORS = ["Path is outside the allowed directory"];

/** A failure note safe to store and show: a known message without a path, else a generic one. */
export const importError = (err: any) => (SAFE_ERRORS.includes(err?.message) ? err.message : "Import failed");

/**
 * Import a finished download into the want it was started for. `extract` reads the archive
 * (the same extraction the library import runs). An unknown or already imported download
 * changes nothing. On failure the want stays wanted and carries wanted.download.error.
 * Updates go through findOneAndUpdate, whose mongoosastic hook re-indexes the doc.
 */
export const importIntoWant = async (
	model: any,
	download: unknown,
	file: string,
	root: string,
	extract: (filePath: string) => Promise<ReturnType<typeof fileImportFields>>
) => {
	const want = await model.findOne(downloadFilter(download)).lean();
	if (!want) return { ok: true, state: "none" };
	const stillWanted = { _id: want._id, "acquisition.source.wanted": true };
	try {
		const fields = await extract(resolveInside(root, file));
		const doc = await model.findOneAndUpdate(stillWanted, fulfilWantUpdate(want, fields), { new: true });
		return { ok: true, state: doc ? "imported" : "none", comic: doc };
	} catch (err) {
		await model.findOneAndUpdate(stillWanted, { $set: { "wanted.download.error": importError(err) } });
		return { ok: false, state: "error" };
	}
};
