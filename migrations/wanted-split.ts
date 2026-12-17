/**
 * wanted-split: one want record per wanted thing (see utils/wanted.migration.utils.ts).
 *
 *   MONGO_URI=... npx ts-node migrations/wanted-split.ts            # dry run (default): counts only
 *   MONGO_URI=... npx ts-node migrations/wanted-split.ts --apply    # writes
 *
 * Back up Mongo first. Idempotent: a second run plans nothing.
 * Uses the raw collection (no model): no Elasticsearch hooks, no ES env needed.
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

async function run(apply: boolean): Promise<number> {
	console.log("BACKUP FIRST: take a mongodump of the comics collection before running with --apply.");
	const uri = process.env.MONGO_URI;
	if (!uri) {
		console.error("MONGO_URI is required.");
		return 1;
	}
	await mongoose.connect(uri);
	try {
		const comics = mongoose.connection.collection("comics");
		const result = planMigration(await comics.find(CANDIDATES_FILTER, { projection: PROJECTION }).toArray());
		summarize(result).forEach((line) => console.log(line));
		if (!apply) {
			const indexes = await comics.listIndexes().toArray();
			INDEXES.forEach((s) => console.log(`index ${JSON.stringify(s.keys)}: ${hasIndex(indexes, s) ? "present" : "missing"}`));
			console.log("Dry run: nothing written. Re-run with --apply to write.");
			return 0;
		}
		const { plan } = result;
		const now = new Date();
		if (plan.insert.length) await comics.insertMany(plan.insert.map((d) => ({ ...d, createdAt: now, updatedAt: now })));
		for (const u of plan.update) await comics.updateOne(u.filter, toUpdateDoc(u));
		if (plan.delete.length) await comics.deleteMany({ _id: { $in: plan.delete } });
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
