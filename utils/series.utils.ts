import { isOwned, placeWant, validateWant, wantFilter } from "./wanted.utils";
import type { Want } from "./wanted.utils";

/** Most issue wants one series creates per run; the rest follow on the next runs. */
export const MAX_EXPANSION = 100;
/** Most issues accepted in one expansion call (the acquisition service sends at most 10 pages of 100). */
export const MAX_VOLUME_ISSUES = 2000;

/** One issue of a volume, as the acquisition service normalises it from the metadata source. */
export interface VolumeIssue {
	id: number | string;
	issueNumber?: string;
	coverDate?: string;
}

/** Throws unless the input is { source, volume: { id }, issues: [] } (at most MAX_VOLUME_ISSUES). */
export const validateExpansion = (input: any) => {
	const series = validateWant({ source: input?.source, kind: "series", volume: { id: input?.volume?.id } });
	if (series.volume?.id == null) throw new Error("volume.id is required");
	const issues = input?.issues;
	if (!Array.isArray(issues) || issues.length > MAX_VOLUME_ISSUES) {
		throw new Error(`issues must be an array of at most ${MAX_VOLUME_ISSUES}`);
	}
	return { series, issues: issues as VolumeIssue[] };
};

/** The issue want markWanted would build for this issue of the series, or null when the issue is invalid. */
const issueWant = (seriesWant: any, issue: VolumeIssue): Want | null => {
	try {
		const { source, volume } = seriesWant.wanted;
		return validateWant({ source, kind: "issue", volume, issue });
	} catch {
		return null;
	}
};

/**
 * Which issues of a wanted series become new issue wants. `existing` holds the records of this
 * volume (wants and owned imports, see existingFilter). An issue already wanted is skipped, an owned
 * one is counted and skipped, the rest are created in list order, at most `cap` per run.
 * Future issues are included: adding them is what a series want is for.
 */
export const planSeriesExpansion = (
	{ seriesWant, volumeIssues, existing }: { seriesWant: any; volumeIssues: VolumeIssue[]; existing: any[] },
	cap = MAX_EXPANSION
) => {
	const { source, volume } = seriesWant.wanted;
	const inVolume = (d: any) => d.wanted?.source === source && d.wanted?.volume?.id === volume.id;
	// A record of this volume is keyed by its wanted issue id (the series record itself has none);
	// any other owned record by its source id, as ownedFilter matches it.
	const issueId = (d: any) => (inVolume(d) ? d.wanted?.issue?.id : d.sourcedMetadata?.[source]?.id);
	const ids = (docs: any[]) => new Set(docs.map(issueId).filter((v) => v != null).map(Number));
	const owned = ids(existing.filter(isOwned));
	const wanted = ids(existing.filter(inVolume));
	const plan = { create: [] as Want[], owned: 0, skipped: 0, deferred: 0 };
	const seen = new Set<number>();
	for (const want of volumeIssues.map((i) => issueWant(seriesWant, i))) {
		const id = want?.issue?.id;
		if (id == null || seen.has(id)) continue;
		seen.add(id);
		if (owned.has(id)) plan.owned += 1;
		else if (wanted.has(id)) plan.skipped += 1;
		else if (plan.create.length < cap) plan.create.push(want);
		else plan.deferred += 1;
	}
	return plan;
};

/** Mongo filter for the records planSeriesExpansion compares against: this volume's wants and owned imports of its issues. */
export const existingFilter = (series: Want, issueIds: number[]) => ({
	$or: [
		{ "wanted.source": series.source, "wanted.volume.id": series.volume?.id },
		{ [`sourcedMetadata.${series.source}.id`]: { $in: issueIds }, "rawFileDetails.filePath": { $type: "string" } },
	],
});

/**
 * Expand a still-wanted series into issue wants. Each new issue goes through placeWant, so it is the
 * same record markWanted would create. Idempotent: a second call creates nothing. A series that is no
 * longer wanted (or is not a series) is not expanded. `canonicalFor` builds canonical metadata like markWanted.
 */
export const expandSeries = async (
	model: any,
	{ series, issues }: ReturnType<typeof validateExpansion>,
	canonicalFor: (w: Want) => any,
	cap = MAX_EXPANSION
) => {
	const seriesWant = await model
		.findOne({ ...wantFilter(series), "acquisition.source.wanted": true, "canonicalMetadata.format.value": "series" })
		.lean();
	if (!seriesWant) return { ok: true, state: "not-wanted", created: 0, skipped: 0, owned: 0, deferred: 0 };
	const issueIds = issues.map((i) => Number(i?.id)).filter(Number.isFinite);
	const existing = await model.find(existingFilter(series, issueIds)).lean();
	const plan = planSeriesExpansion({ seriesWant, volumeIssues: issues, existing }, cap);
	const counts = { created: 0, skipped: plan.skipped, owned: plan.owned };
	for (const want of plan.create) {
		// eslint-disable-next-line no-await-in-loop
		const { state } = await placeWant(model, want, canonicalFor(want));
		counts[state === "created" ? "created" : state === "owned" ? "owned" : "skipped"] += 1;
	}
	return { ok: true, state: "expanded", ...counts, deferred: plan.deferred };
};

/**
 * Derived state of a series from its issue records (wanted.volume.id equal to the series'):
 * owned (file imported), wanted (still wanted, no file), of which downloading (a download recorded
 * without an error) and missing (nothing in flight). complete: at least one issue and all owned.
 */
export const seriesState = (issueWants: any[]) => {
	const s = { total: issueWants.length, owned: 0, wanted: 0, downloading: 0, missing: 0, complete: false };
	for (const d of issueWants) {
		if (isOwned(d)) s.owned += 1;
		else if (d?.acquisition?.source?.wanted) {
			s.wanted += 1;
			if (d.wanted?.download && !d.wanted.download.error) s.downloading += 1;
			else s.missing += 1;
		}
	}
	s.complete = s.total > 0 && s.owned === s.total;
	return s;
};

/** seriesState of a wanted series, from the issue records of its volume (issue wants and the imports they became). */
export const seriesStateFor = async (model: any, source: string, volumeId: number) =>
	seriesState(
		await model.find({ "wanted.source": source, "wanted.volume.id": volumeId, "wanted.issue.id": { $type: "number" } }).lean()
	);
