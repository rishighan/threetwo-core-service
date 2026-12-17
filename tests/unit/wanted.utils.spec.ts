import { WANTED_UNIQUE_INDEX, wantedKey } from "../../utils/wanted.utils";

const want = (issue?: any) => ({
	wanted: { source: "comicvine", volume: { id: 4050 }, issue },
});

describe("wantedKey", () => {
	it("keys an issue want by source, volume and issue", () => {
		expect(wantedKey(want({ id: 99 }))).toBe("comicvine:4050:99");
	});

	it("keys a series want without an issue", () => {
		expect(wantedKey(want(null))).toBe("comicvine:4050:");
	});

	it("keeps a trade (own volume) apart from its series", () => {
		const trade = { wanted: { source: "comicvine", volume: { id: 7 }, issue: { id: 1 } } };
		expect(wantedKey(trade)).not.toBe(wantedKey(want({ id: 1 })));
	});

	it("keys a pull-list want by locg id", () => {
		expect(wantedKey({ sourcedMetadata: { locg: { id: "abc" } } })).toBe("locg:abc");
	});

	it("prefers the volume key over locg.id", () => {
		const doc = { ...want({ id: 1 }), sourcedMetadata: { locg: { id: "abc" } } };
		expect(wantedKey(doc)).toBe("comicvine:4050:1");
	});

	it("falls back to locg.id when the source has no volume id", () => {
		const doc = { wanted: { source: "locg" }, sourcedMetadata: { locg: { id: "abc" } } };
		expect(wantedKey(doc)).toBe("locg:abc");
	});

	it("returns null when there is nothing to key on", () => {
		expect(wantedKey({})).toBeNull();
		expect(wantedKey(null)).toBeNull();
		expect(wantedKey({ wanted: { source: "comicvine", volume: {} } })).toBeNull();
	});
});

describe("WANTED_UNIQUE_INDEX", () => {
	it("is unique per source, volume and issue, only for numeric-volume wants", () => {
		expect(Object.keys(WANTED_UNIQUE_INDEX.keys)).toEqual([
			"wanted.source",
			"wanted.volume.id",
			"wanted.issue.id",
		]);
		expect(WANTED_UNIQUE_INDEX.options.unique).toBe(true);
		expect(WANTED_UNIQUE_INDEX.options.partialFilterExpression).toEqual({
			"acquisition.source.wanted": true,
			"wanted.volume.id": { $type: "number" },
		});
	});
});
