/**
 * Migration script to reindex every comic into Elasticsearch
 *
 * Backfills the derived `hasExternalMetadata`, `hasEmbeddedMetadata` and
 * `createdAt` fields that the
 * library view sorts on (see utils/search.utils.ts). New and updated comics are
 * indexed automatically; this only needs to run once for existing documents.
 *
 * Run this script once against an existing database:
 * npx ts-node migrations/reindex-comics-es.ts
 */

import mongoose from "mongoose";
import Comic from "../models/comic.model";

// Suppress Mongoose 7 deprecation warning
mongoose.set('strictQuery', false);

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017/threetwo";

async function reindexComics() {
	try {
		console.log("Connecting to MongoDB...");
		await mongoose.connect(MONGO_URI);
		console.log("Connected successfully");

		console.log("\nReindexing Comic collection into Elasticsearch...");
		let indexed = 0;
		let failed = 0;

		await new Promise<void>((resolve) => {
			const stream = (Comic as any).synchronize();
			stream.on("data", () => {
				indexed += 1;
				if (indexed % 500 === 0) {
					console.log(`  - ${indexed} comics indexed`);
				}
			});
			stream.on("error", (error: unknown) => {
				failed += 1;
				console.error("  - Failed to index a comic:", error);
			});
			stream.on("close", () => resolve());
		});

		console.log(`\n✅ Reindexed ${indexed} comics (${failed} failed)`);
	} catch (error) {
		console.error("\n❌ Migration failed:", error);
		throw error;
	} finally {
		await mongoose.disconnect();
		console.log("\nDisconnected from MongoDB");
	}
}

// Run the migration
if (require.main === module) {
	reindexComics()
		.then(() => {
			console.log("\nMigration script completed");
			process.exit(0);
		})
		.catch((error) => {
			console.error("\nMigration script failed:", error);
			process.exit(1);
		});
}

export default reindexComics;
