import {
	buildCanonicalMetadata,
	resolveMetadataField,
	toFormat,
} from "../../utils/metadata.resolution.utils";

// The real model needs utils/search.utils, which only exists in the owner's WIP.
jest.mock("../../models/comic.model", () => ({
	MetadataSource: {
		COMICVINE: "comicvine",
		METRON: "metron",
		GRAND_COMICS_DATABASE: "gcd",
		LOCG: "locg",
		COMICINFO_XML: "comicinfo",
	},
}));
import { MetadataSource } from "../../models/comic.model";

const prefs: any = {
	sourcePriorities: Object.values(MetadataSource).map((source, i) => ({
		source,
		priority: i + 1,
		enabled: true,
	})),
	conflictResolution: "priority",
	minConfidenceThreshold: 0,
	preferRecent: false,
};
const format = (sm: any) => buildCanonicalMetadata(sm, prefs).format;

describe("toFormat", () => {
	it.each([
		["Trade Paperback", "trade"],
		["Hardcover", "trade"],
		["Collects #1-6", "trade"],
		["TPB", "trade"],
		["collector", "issue"],
		["collection", "issue"],
		["trade secrets", "issue"],
		["Ongoing Series", "issue"],
		[undefined, "issue"],
	])("%s -> %s", (text, expected) => expect(toFormat(text)).toBe(expected));
});

describe("canonical format", () => {
	it("ComicVine: a TPB deck is a trade", () => {
		const f = format({ comicvine: { deck: "Collects issues #1-6 in trade paperback" } });
		expect(f.value).toBe("trade");
		expect(f.provenance.source).toBe("comicvine");
	});

	it("ComicVine: a long description is ignored, only the deck counts", () => {
		const description = "A collection of tales. Collects #1-6 in a trade paperback. ".repeat(20);
		expect(format({ comicvine: { description } })).toBeUndefined();
	});

	it("ComicVine: a plain deck is an issue", () => {
		expect(format({ comicvine: { deck: "Spidey fights" } }).value).toBe("issue");
	});

	it("Metron: series_type.name", () => {
		expect(format({ metron: { series: { series_type: { name: "Hardcover" } } } }).value).toBe("trade");
		expect(format({ metron: { series: { series_type: { name: "Ongoing Series" } } } }).value).toBe("issue");
	});

	it("GCD: story_set[0].type", () => {
		expect(format({ gcd: { story_set: [{ type: "graphic novel" }] } }).value).toBe("trade");
		expect(format({ gcd: { story_set: [{ type: "comic story" }] } }).value).toBe("issue");
	});

	it("is absent when no source has format data", () => {
		expect(format({ metron: { series: {} } })).toBeUndefined();
	});

	it("resolveMetadataField honours a userOverride over a wrong guess", () => {
		const prov = (source: any) => ({ source, confidence: 0.9, fetchedAt: new Date() });
		const guess = { value: "trade", provenance: prov("comicvine") };
		const override = { value: "issue", provenance: prov("comicvine"), userOverride: true };
		expect(resolveMetadataField("format", [guess, override], prefs).value).toBe("issue");
	});
});
