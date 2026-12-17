/**
 * wanted-split: one want record per wanted thing (see utils/wanted.migration.utils.ts).
 *
 *   MONGO_URI=... npx ts-node migrations/wanted-split.ts            # dry run (default): counts only
 *   MONGO_URI=... npx ts-node migrations/wanted-split.ts --apply    # writes
 *
 * Back up Mongo first. Idempotent: a second run plans nothing.
 * Writes go to the raw collection, so no Elasticsearch hooks fire (reindex afterwards).
 * The models are imported only for their defaults, so ELASTICSEARCH_PASSWORD must be set.
 * They are loaded lazily in run(), so a missing variable gives a clear message, not a stack trace.
 */
import mongoose from "mongoose";
import { LOCG_WANT_UNIQUE_INDEX, WANTED_UNIQUE_INDEX } from "../utils/wanted.utils";
import {
	CANDIDATES_FILTER, hasIndex, LEGACY_CLEANUP_FILTER, LEGACY_FIELDS, planMigration, summarize, toUpdateDoc,
} from "../utils/wanted.migration.utils";

const INDEXES = [WANTED_UNIQUE_INDEX, LOCG_WANT_UNIQUE_INDEX];
const PROJECTION = {
	createdAt: 1, wanted: 1, acquisition: 1, importStatus: 1, "rawFileDetails.filePath": 1,
	"sourcedMetadata.comicvine": 1, "sourcedMetadata.metron": 1, "sourcedMetadata.gcd": 1, "sourcedMetadata.locg": 1,
};

const RUN_ORDER = [
	"Run order: 1. stop core  2. mongodump  3. --apply  4. run reindex-comics-es",
	"  5. delete the logged deleted ids from the Elasticsearch index (ES keeps ghosts of deleted docs;",
	"     the Wanted and Dashboard pages read wants from ES, so new wants show only after the reindex).",
	"If createIndex fails with IndexOptionsConflict, drop that index by hand and re-run --apply.",
];

/** Load the models and preference converter, which need the Elasticsearch environment. */
async function loadModels() {
	if (!process.env.ELASTICSEARCH_PASSWORD) throw new Error("ELASTICSEARCH_PASSWORD is required (the models import the Elasticsearch client).");
	try {
		const [comic, prefs, resolution] = await Promise.all([
			import("../models/comic.model"),
			import("../models/userpreferences.model"),
			import("../utils/metadata.resolution.utils"),
		]);
		return { Comic: comic.default, UserPreferences: prefs.default, convertPreferences: resolution.convertPreferences };
	} catch (err: any) {
		throw new Error(`Could not load the models (check the Elasticsearch environment): ${err?.code ?? err?.name ?? "error"}`);
	}
}

async function run(apply: boolean): Promise<number> {
	RUN_ORDER.forEach((line) => console.log(line));
	const uri = process.env.MONGO_URI;
	if (!uri) {
		console.error("MONGO_URI is required.");
		return 1;
	}
	let models: Awaited<ReturnType<typeof loadModels>>;
	try {
		models = await loadModels();
	} catch (err: any) {
		console.error(err.message);
		return 1;
	}
	const { Comic, UserPreferences, convertPreferences } = models;
	await mongoose.connect(uri);
	try {
		const comics = mongoose.connection.collection("comics");
		const prefs = (await UserPreferences.findOne({ userId: "default" })) ?? new UserPreferences(); // as markWanted
		const docs = await comics.find(CANDIDATES_FILTER, { projection: PROJECTION }).toArray();
		const result = planMigration(docs, convertPreferences(prefs));
		summarize(result).forEach((line) => console.log(line));
		if (!apply) {
			const indexes = await comics.listIndexes().toArray();
			INDEXES.forEach((s) => console.log(`index ${JSON.stringify(s.keys)}: ${hasIndex(indexes, s) ? "present" : "missing"}`));
			console.log("Dry run: nothing written. Re-run with --apply to write.");
			return 0;
		}
		const { plan } = result;
		const now = new Date();
		// new Comic(d).toObject() fills the schema defaults; nothing is saved through the model.
		const inserts = plan.insert.map((d) => ({ ...new Comic(d).toObject(), createdAt: now, updatedAt: now }));
		if (inserts.length) await comics.insertMany(inserts);
		for (const u of plan.update) await comics.updateOne(u.filter, toUpdateDoc(u));
		if (plan.delete.length) await comics.deleteMany({ _id: { $in: plan.delete } });
		plan.delete.forEach((id) => console.log(`deleted ${id}`)); // for the Elasticsearch cleanup
		for (const { keys, options } of INDEXES) await comics.createIndex({ ...keys }, { ...options });
		const indexes = await comics.listIndexes().toArray();
		const missing = INDEXES.filter((s) => !hasIndex(indexes, s));
		if (missing.length) {
			console.error(`Unique index missing after createIndex: ${missing.map((s) => JSON.stringify(s.keys)).join(", ")}`);
			return 1;
		}
		const cleaned = await comics.updateMany(LEGACY_CLEANUP_FILTER, { $unset: LEGACY_FIELDS });
		console.log(`indexes verified; legacy fields removed from ${cleaned.modifiedCount} docs. Done.`);
		return 0;
	} finally {
		await mongoose.disconnect();
	}
}

if (require.main === module) {
	run(process.argv.includes("--apply"))
		.then((code) => process.exit(code))
		.catch((err) => {
			console.error("wanted-split failed:", err?.message ?? err);
			process.exit(1);
		});
}
