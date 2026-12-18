/**
 * @jest-environment node
 */
import { describe, it, expect } from "@jest/globals";
import {
	buildSearchSort,
	hasEmbeddedMetadata,
	hasExternalMetadata,
	EXTERNAL_METADATA_SOURCES,
} from "../../utils/search.utils";

describe("hasExternalMetadata", () => {
	it.each(EXTERNAL_METADATA_SOURCES)(
		"returns true when only %s is populated",
		(source) => {
			expect(
				hasExternalMetadata({
					comicInfo: {},
					comicvine: {},
					metron: {},
					gcd: {},
					locg: {},
					[source]: { name: "Saga" },
				})
			).toBe(true);
		}
	);

	it("ignores comicInfo, which comes from the archive itself", () => {
		expect(
			hasExternalMetadata({
				comicInfo: { series: ["Saga"] },
				comicvine: {},
				metron: {},
				gcd: {},
				locg: {},
			})
		).toBe(false);
	});

	it("returns false for empty, null or missing sources", () => {
		expect(
			hasExternalMetadata({ comicvine: null, metron: undefined, gcd: {} })
		).toBe(false);
		expect(hasExternalMetadata({})).toBe(false);
		expect(hasExternalMetadata(undefined)).toBe(false);
		expect(hasExternalMetadata(null)).toBe(false);
	});
});

describe("hasEmbeddedMetadata", () => {
	it("returns true when ComicInfo.xml has a series and number", () => {
		expect(
			hasEmbeddedMetadata({
				comicInfo: { series: ["Saga"], number: ["1"] },
			})
		).toBe(true);
	});

	it("accepts scalar values", () => {
		expect(
			hasEmbeddedMetadata({ comicInfo: { series: "Saga", number: "1" } })
		).toBe(true);
	});

	it("requires both series and number", () => {
		expect(hasEmbeddedMetadata({ comicInfo: { series: ["Saga"] } })).toBe(
			false
		);
		expect(hasEmbeddedMetadata({ comicInfo: { number: ["1"] } })).toBe(
			false
		);
	});

	it("returns false for blank tags or a page list only", () => {
		expect(
			hasEmbeddedMetadata({ comicInfo: { series: [""], number: ["1"] } })
		).toBe(false);
		expect(
			hasEmbeddedMetadata({ comicInfo: { series: ["Saga"], number: ["  "] } })
		).toBe(false);
		expect(
			hasEmbeddedMetadata({ comicInfo: { pages: [{ page: [] }] } })
		).toBe(false);
	});

	it("returns false for empty, null or missing comicInfo", () => {
		expect(hasEmbeddedMetadata({ comicInfo: {} })).toBe(false);
		expect(hasEmbeddedMetadata({ comicInfo: null })).toBe(false);
		expect(hasEmbeddedMetadata({})).toBe(false);
		expect(hasEmbeddedMetadata(undefined)).toBe(false);
		expect(hasEmbeddedMetadata(null)).toBe(false);
	});

	it("ignores external sources", () => {
		expect(
			hasEmbeddedMetadata({ comicInfo: {}, comicvine: { name: "Saga" } })
		).toBe(false);
	});
});

describe("buildSearchSort", () => {
	it("sorts the library view by external, then embedded metadata, then newest import", () => {
		expect(buildSearchSort("all")).toEqual([
			{
				hasExternalMetadata: {
					order: "desc",
					missing: "_last",
					unmapped_type: "boolean",
				},
			},
			{
				hasEmbeddedMetadata: {
					order: "desc",
					missing: "_last",
					unmapped_type: "boolean",
				},
			},
			{
				createdAt: {
					order: "desc",
					missing: "_last",
					unmapped_type: "date",
				},
			},
		]);
	});

	it.each(["volumeName", "wanted", "volumes", "missingFiles"])(
		"keeps relevance ordering for %s",
		(type) => {
			expect(buildSearchSort(type)).toBeUndefined();
		}
	);
});
