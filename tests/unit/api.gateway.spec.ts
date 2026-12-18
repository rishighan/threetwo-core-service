import { Validators } from "moleculer";
import { API_WHITELIST } from "../../services/api.service";
import { ENQUEUE_PARAMS } from "../../constants/jobqueue";

describe("API gateway whitelist", () => {
	it("is explicit: no wildcards", () => {
		for (const name of API_WHITELIST) expect(name).not.toMatch(/\*/);
	});

	it.each([
		"search.deleteElasticSearchIndices",
		"search.searchComic",
		"jobqueue.enqueue",
		"jobqueue.toggle",
		"library.newImport",
		"library.importDownloadedComic",
		"library.markFileAsMissing",
		"imagetransformation.resize",
		"settings.get",
		"settings.getSettings",
		"library.setWantedSearch",
		"library.setWantedDownload",
		"library.listDownloadWants",
		"library.expandSeriesWant",
	])("does not expose %s", (action) => {
		expect(API_WHITELIST).not.toContain(action);
	});

	it("keeps the actions the frontend calls", () => {
		expect(API_WHITELIST).toEqual(
			expect.arrayContaining([
				"library.getComicBooks",
				"library.rawImportToDB",
				"library.markWanted",
				"library.unmarkWanted",
				"library.pickWantedCandidate",
				"library.flushDB",
				"search.issue",
				"settings.patch",
				"imagetransformation.analyze",
				"torrentjobs.getTorrentData",
			])
		);
	});
});

describe("jobqueue.enqueue params", () => {
	const check = new Validators.Fastest().compile(ENQUEUE_PARAMS as any);

	it("accepts the queue's own job names", () => {
		expect(check({ action: "enqueue.async" })).toBe(true);
		expect(check({ action: "uncompressFullArchive.async" })).toBe(true);
	});

	it("rejects any other action", () => {
		expect(check({ action: "toggle" })).not.toBe(true);
		expect(check({ action: "library.flushDB" })).not.toBe(true);
	});
});
