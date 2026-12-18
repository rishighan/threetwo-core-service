/**
 * @fileoverview Helpers for building Elasticsearch documents and queries for the
 * `comics` index.
 * @module utils/search.utils
 */

import { isEmpty, isNil } from "lodash";

/**
 * `sourcedMetadata` keys that come from an external lookup, as opposed to
 * `comicInfo`, which is read out of the archive itself.
 */
export const EXTERNAL_METADATA_SOURCES = [
	"comicvine",
	"metron",
	"gcd",
	"locg",
] as const;

/**
 * Whether a comic has metadata from at least one external source.
 * @param sourcedMetadata - Plain-object `sourcedMetadata` of a comic.
 * @returns `true` if any external source holds a non-empty value.
 */
export const hasExternalMetadata = (
	sourcedMetadata?: Record<string, unknown> | null
): boolean =>
	EXTERNAL_METADATA_SOURCES.some(
		(source) => !isEmpty(sourcedMetadata?.[source])
	);

/**
 * ComicInfo.xml fields that must be non-blank for an archive to count as
 * tagged. Keys are lowercase because the XML parser normalizes tag names.
 */
export const EMBEDDED_METADATA_REQUIRED_FIELDS = ["series", "number"] as const;

/**
 * Whether a comic's ComicInfo.xml carries usable metadata, i.e. every field in
 * `EMBEDDED_METADATA_REQUIRED_FIELDS` is non-blank. A ComicInfo.xml holding
 * only a page list or blank tags does not count.
 * @param sourcedMetadata - Plain-object `sourcedMetadata` of a comic.
 * @returns `true` if `comicInfo` has all required fields.
 */
export const hasEmbeddedMetadata = (
	sourcedMetadata?: Record<string, unknown> | null
): boolean => {
	const comicInfo = sourcedMetadata?.comicInfo as
		| Record<string, unknown>
		| null
		| undefined;
	return EMBEDDED_METADATA_REQUIRED_FIELDS.every((field) => {
		const raw = comicInfo?.[field];
		const value = Array.isArray(raw) ? raw[0] : raw;
		return !isNil(value) && String(value).trim() !== "";
	});
};

/**
 * Builds the Elasticsearch `sort` clause for a `searchIssue` query type.
 * The library view (`"all"`) lists comics with external metadata first, then
 * tagged archives, then the rest, newest import first within each group.
 * Other types keep relevance ordering.
 * @param type - The `searchIssue` query type.
 * @returns The sort clause, or `undefined` to keep relevance ordering.
 */
export const buildSearchSort = (type: string) => {
	if (type !== "all") {
		return undefined;
	}
	return [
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
	];
};
