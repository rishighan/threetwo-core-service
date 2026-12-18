/*
 * MIT License
 *
 * Copyright (c) 2022 Rishi Ghan
 *
 The MIT License (MIT)

Copyright (c) 2022 Rishi Ghan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
 */

/*
 * Revision History:
 *     Initial:        2022/01/28        Rishi Ghan
 */

"use strict";
import { isNil } from "lodash";
import {
	Context,
	Service,
	ServiceBroker,
	ServiceSchema,
	Errors,
} from "moleculer";
import { DbMixin } from "../mixins/db.mixin";
import Comic from "../models/comic.model";
import UserPreferences from "../models/userpreferences.model";
import { buildCanonicalMetadata, convertPreferences } from "../utils/metadata.resolution.utils";
import { expandSeries, validateExpansion } from "../utils/series.utils";
import { findCandidate, placeUnwant, placeWant, recordDownload, recordSearch, searchNewWants, validateCandidates, validateDownload, validateOutcome, validateWant, wantFilter, wantSourcedMetadata } from "../utils/wanted.utils";
import { walkFolder, getSizeOfDirectory } from "../utils/file.utils";
import { extractFromArchive } from "../utils/uncompression.utils";
import { refineQuery } from "filename-parser";
import { FinishedDownload, fileImportFields, importIntoWant, listDownloadWants } from "../utils/importback.utils";
import { envMs, verifyLanding } from "../utils/download.utils";
import { convertXMLToJSON } from "../utils/xml.utils";
import {
	IExtractComicBookCoverErrorResponse,
	IExtractedComicBookCoverFile,
	IExtractionOptions,
} from "threetwo-ui-typings";
const ObjectId = require("mongoose").Types.ObjectId;
import { pubClient } from "../config/redis.config";
import fsExtra from "fs-extra";
import fs from "fs";
const through2 = require("through2");
import klaw from "klaw";
import path from "path";
import { COMICS_DIRECTORY, USERDATA_DIRECTORY } from "../constants/directories";
import { safePaginationOptions, safePredicate, wantedQuery } from "../utils/query.utils";
import { resolveInside } from "../utils/path.utils";
import AirDCPPSocket from "../shared/airdcpp.socket";
import { resolveAirDCPPHost } from "../utils/airdcpp.host";
import { importComicViaGraphQL } from "../utils/import.graphql.utils";
import { getImportStatistics as getImportStats } from "../utils/import.utils";

/** The word the Settings "Flush DB" button must send, so a stray request cannot wipe the library. */
export const FLUSH_CONFIRM = "flush-library";

console.log(`MONGO -> ${process.env.MONGO_URI}`);

/**
 * Moleculer service that owns the comic library lifecycle: scanning the
 * on-disk comics directory, importing new files into MongoDB, reconciling
 * DB records against what's actually present on disk, applying sourced
 * metadata (ComicVine/Metron/GCD) to comic documents, and exposing
 * library-wide statistics and maintenance actions (flush, unrar, etc.).
 */
export default class ImportService extends Service {
	public constructor(public broker: ServiceBroker) {
		super(broker);
		this.parseServiceSchema({
			name: "library",
			mixins: [DbMixin("comics", Comic)],
			hooks: {},
			actions: {
				/**
				 * Health check. Returns the broker's registered node/service
				 * list, or an Error if the call itself fails.
				 */
				getHealthInformation: {
					rest: "GET /getHealthInformation",
					params: {},
					handler: async (ctx: Context<{}>) => {
						try {
							return await ctx.broker.call("$node.services");
						} catch (error) {
							return new Error("Service is down.");
						}
					},
				},
				/**
				 * Recursively walks `basePathToWalk` and returns every file
				 * matching the comic archive extensions (.cbz/.cbr/.cb7),
				 * plus any additional extensions passed in `params.extensions`.
				 */
				walkFolders: {
					rest: "POST /walkFolders",
					params: {},
					async handler(
						ctx: Context<{
							basePathToWalk: string;
							extensions?: string[];
						}>
					) {
						console.log(ctx.params);
						// Only expanded archives etc. under userdata may be listed.
						resolveInside(USERDATA_DIRECTORY, path.resolve(ctx.params.basePathToWalk));
						return await walkFolder(ctx.params.basePathToWalk, [
							".cbz",
							".cbr",
							".cb7",
							...(ctx.params.extensions || []),
						]);
					},
				},
				/**
				 * Debug/dev-only action that runs `convertXMLToJSON` against
				 * a hardcoded "lagos" argument. Params are currently unused.
				 */
				convertXMLToJSON: {
					rest: "POST /convertXmlToJson",
					params: {},
					async handler(ctx: Context<{}>) {
						return convertXMLToJSON("lagos");
					},
				},
				/**
				 * Enqueues a job to fully uncompress a comic archive at
				 * `filePath` via the `jobqueue.enqueue` action (async,
				 * fire-and-forget — does not wait for the job to complete).
				 */
				uncompressFullArchive: {
					rest: "POST /uncompressFullArchive",
					params: {},
					handler: async (
						ctx: Context<{
							filePath: string;
							comicObjectId: string;
							options: any;
						}>
					) => {
						resolveInside(COMICS_DIRECTORY, path.resolve(ctx.params.filePath));
						this.broker.call("jobqueue.enqueue", {
							filePath: ctx.params.filePath,
							comicObjectId: ctx.params.comicObjectId,
							options: ctx.params.options,
							action: "uncompressFullArchive.async",
							description: `Job for uncompressing archive at ${ctx.params.filePath}`,
						});
					},
				},
				/**
				 * A download finished: { download: { kind: "dc++"|"torrent", id }, file, size?, signals }
				 * imports `file` (inside the comics directory) into the want whose wanted.download
				 * matches and clears the want, only when every client signal is true AND the file has
				 * landed (verifyLanding). `file: null`: the download holds no comic archive. A file that
				 * has not landed yet answers "waiting" (call again later). Broker-only. See importIntoWant.
				 */
				importDownloadedComic: {
					visibility: "public",
					params: {},
					async handler(ctx: Context<FinishedDownload>) {
						const { download, file, size, signals } = ctx.params;
						try {
							validateDownload(download);
							if (file !== null && (typeof file !== "string" || !file)) throw new Error("file must be a path or null");
							if (typeof signals !== "object" || !signals) throw new Error("signals are required");
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_DOWNLOAD");
						}
						const res: any = await importIntoWant(Comic, { download, file, size, signals }, {
							root: COMICS_DIRECTORY,
							waitMs: envMs("DOWNLOAD_LANDING_TIMEOUT_MS", 30 * 60_000),
							verify: (p, expectedSize) =>
								verifyLanding(p, { expectedSize, stableMs: envMs("DOWNLOAD_STABLE_MS", 2000) }, {
									stat: (f) => fs.promises.stat(f),
									sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
								}),
							extract: async (filePath) => {
								const result = await extractFromArchive(filePath);
								return fileImportFields(result, refineQuery(result.name).inferredIssueDetails);
							},
						});
						// Ids and states only: never a path or a credential.
						const v = validateDownload(download);
						const sig = Object.entries(signals).map(([k, ok]) => `${k}=${ok}`).join(",");
						this.logger.info(`import ${v.kind} ${v.id}: signals ${sig}; ${res.state}${res.reason ? ` (${res.reason})` : ""}`);
						return { ok: res.ok, state: res.state, reason: res.reason };
					},
				},
				/** Wants waiting on a download of `kind`, [{ id, _id }], for the completion pollers. Broker-only. */
				listDownloadWants: {
					visibility: "public",
					handler: (ctx: Context<{ kind: string }>) => listDownloadWants(Comic, ctx.params.kind),
				},
				/**
				 * Kicks off a full library import session. Walks the comics
				 * directory end-to-end, and for every comic archive not
				 * already present in the DB, enqueues an import job. Tracks
				 * progress through `importstate.startSession` /
				 * `updateSession`, and broadcasts library statistics once
				 * scanning finishes. On error, marks the session as failed
				 * rather than throwing back to the caller.
				 */
				newImport: {
					rest: "POST /newImport",
					// params: {},
					async handler(
						ctx: Context<{
							extractionOptions?: any;
							sessionId: string;
						}>
					) {
						try {
							// Get params to be passed to the import jobs
							const { sessionId } = ctx.params;
							const resolvedPath = path.resolve(COMICS_DIRECTORY);
							
							// Start import session
							await this.broker.call("importstate.startSession", {
								sessionId,
								type: "full",
								directoryPath: resolvedPath,
							});
							
							console.log(`Walking comics directory: ${resolvedPath}`);
							
							// Update session status
							await this.broker.call("importstate.updateSession", {
								sessionId,
								status: "scanning",
							});
							// 1. Walk the Source folder
							klaw(resolvedPath)
								.on("error", (err) => {
									console.error(`Error walking directory ${resolvedPath}:`, err);
								})
								// 1.1 Filter on .cb* extensions
								.pipe(
									through2.obj(function (item, enc, next) {
										// Only process files, not directories
										if (item.stats.isFile()) {
											let fileExtension = path.extname(
												item.path
											);
											if (
												[".cbz", ".cbr", ".cb7"].includes(
													fileExtension
												)
											) {
												this.push(item);
											}
										}
										next();
									})
								)
								// 1.2 Pipe filtered results to the next step
								// 	   Enqueue the job in the queue
								.on("data", async (item) => {
									console.info(
										"Found a file at path: %s",
										item.path
									);
									let comicExists = await Comic.exists({
										"rawFileDetails.name": `${path.basename(
											item.path,
											path.extname(item.path)
										)}`,
									});
									if (!comicExists) {
										// Send the extraction job to the queue
										this.broker.call("jobqueue.enqueue", {
											fileObject: {
												filePath: item.path,
												fileSize: item.stats.size,
											},
											sessionId,
											importType: "new",
											action: "enqueue.async",
										});
									} else {
										console.log(
											"Comic already exists in the library."
										);
									}
								})
								.on("end", async () => {
									console.log("All files traversed.");
									// Update session to active (jobs are now being processed)
									await this.broker.call("importstate.updateSession", {
										sessionId,
										status: "active",
									});
									
									// Emit library statistics after scanning
									try {
										await this.broker.call("socket.broadcastLibraryStatistics", {
											directoryPath: resolvedPath,
										});
									} catch (err) {
										console.error("Failed to emit library statistics:", err);
									}
								});
						} catch (error) {
							console.log(error);
							// Mark session as failed
							const { sessionId } = ctx.params;
							if (sessionId) {
								await this.broker.call("importstate.completeSession", {
									sessionId,
									success: false,
								});
							}
						}
					},
				},
				/**
				 * Computes import coverage stats for a directory (default
				 * `COMICS_DIRECTORY`): total local comic files found on disk,
				 * how many are already imported, how many are new, and how
				 * many DB records are flagged as missing their raw file.
				 * Read-only — does not mutate any comic documents.
				 */
				getImportStatistics: <any>{
					rest: "POST /getImportStatistics",
					timeout: 300000, // 5 minute timeout for large libraries
					async handler(
						ctx: Context<{
							directoryPath?: string;
						}>
					) {
						try {
							const { directoryPath } = ctx.params;
							const resolvedPath = resolveInside(COMICS_DIRECTORY, path.resolve(directoryPath || COMICS_DIRECTORY));
							console.log(`[Import Statistics] Analyzing directory: ${resolvedPath}`);

							// Collect all comic files from the directory
							const localFiles: string[] = [];
							
							await new Promise<void>((resolve, reject) => {
								klaw(resolvedPath)
									.on("error", (err) => {
										console.error(`Error walking directory ${resolvedPath}:`, err);
										reject(err);
									})
									.pipe(
										through2.obj(function (item, enc, next) {
											// Only process files, not directories
											if (item.stats.isFile()) {
												const fileExtension = path.extname(item.path);
												if ([".cbz", ".cbr", ".cb7"].includes(fileExtension)) {
													localFiles.push(item.path);
												}
											}
											next();
										})
									)
									.on("data", () => {}) // Required for stream to work
									.on("end", () => {
										console.log(`[Import Statistics] Found ${localFiles.length} comic files`);
										resolve();
									});
							});

							// Get statistics by comparing with database
							const stats = await getImportStats(localFiles);
							const percentageImported = stats.total > 0
								? ((stats.alreadyImported / stats.total) * 100).toFixed(2)
								: "0.00";

							// Count all comics in DB (true imported count, regardless of file presence on disk)
							const alreadyImported = await Comic.countDocuments({});

							// Count comics marked as missing (in DB but no longer on disk)
							const missingFiles = await Comic.countDocuments({
								"importStatus.isRawFileMissing": true,
							});

							return {
								success: true,
								directory: resolvedPath,
								stats: {
									totalLocalFiles: stats.total,
									alreadyImported,
									newFiles: stats.newFiles,
									missingFiles,
									percentageImported: `${percentageImported}%`,
								},
							};
						} catch (error) {
							console.error("[Import Statistics] Error:", error);
							throw new Errors.MoleculerError(
								"Failed to calculate import statistics",
								500,
								"IMPORT_STATS_ERROR",
								{ error: error.message }
							);
						}
					},
				},
				/**
				 * Imports only the comic files that aren't yet in the DB,
				 * rather than rescanning/reprocessing the whole library.
				 * Diffs on-disk `.cbz/.cbr/.cb7` files against
				 * `rawFileDetails.name` in Mongo, queues the delta via
				 * `jobqueue.enqueue`, and drives progress through
				 * `importstate.*` session calls plus `LS_INCREMENTAL_IMPORT_*`
				 * broadcasts. Completes the session immediately if there's
				 * nothing new to import.
				 */
				incrementalImport: <any>{
					rest: "POST /incrementalImport",
					timeout: 60000, // 60 second timeout
					async handler(
						ctx: Context<{
							sessionId: string;
							directoryPath?: string;
						}>
					) {
						try {
							const { sessionId, directoryPath } = ctx.params;
							const resolvedPath = resolveInside(COMICS_DIRECTORY, path.resolve(directoryPath || COMICS_DIRECTORY));
							console.log(`[Incremental Import] Starting for directory: ${resolvedPath}`);

							// Start import session
							await this.broker.call("importstate.startSession", {
								sessionId,
								type: "incremental",
								directoryPath: resolvedPath,
							});

							// Emit start event
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_STARTED", {
								message: "Starting incremental import analysis...",
								directory: resolvedPath,
							});

							// Step 1: Fetch imported files from database
							await this.broker.call("importstate.updateSession", {
								sessionId,
								status: "scanning",
							});
							
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_PROGRESS", {
								message: "Fetching imported files from database...",
							});

							const importedFileNames = new Set<string>();
							const comics = await Comic.find(
								{ "rawFileDetails.name": { $exists: true, $ne: null } },
								{ "rawFileDetails.name": 1, _id: 0 }
							).lean();

							for (const comic of comics) {
								if (comic.rawFileDetails?.name) {
									importedFileNames.add(comic.rawFileDetails.name);
								}
							}

							console.log(`[Incremental Import] Found ${importedFileNames.size} imported files in database`);

							// Step 2: Scan directory for comic files
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_PROGRESS", {
								message: "Scanning directory for comic files...",
							});

							const localFiles: Array<{ path: string; name: string; size: number }> = [];

							await new Promise<void>((resolve, reject) => {
								klaw(resolvedPath)
									.on("error", (err) => {
										console.error(`Error walking directory ${resolvedPath}:`, err);
										reject(err);
									})
									.pipe(
										through2.obj(function (item, enc, next) {
											// Only process files, not directories
											if (item.stats.isFile()) {
												const fileExtension = path.extname(item.path);
												if ([".cbz", ".cbr", ".cb7"].includes(fileExtension)) {
													const fileName = path.basename(item.path, fileExtension);
													localFiles.push({
														path: item.path,
														name: fileName,
														size: item.stats.size,
													});
												}
											}
											next();
										})
									)
									.on("data", () => {}) // Required for stream to work
									.on("end", () => {
										console.log(`[Incremental Import] Found ${localFiles.length} comic files in directory`);
										resolve();
									});
							});

							// Step 3: Filter to only new files
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_PROGRESS", {
								message: `Found ${localFiles.length} comic files, filtering...`,
							});

							const newFiles = localFiles.filter(file => !importedFileNames.has(file.name));

							console.log(`[Incremental Import] ${newFiles.length} new files to import`);

							// Step 4: Queue new files
							if (newFiles.length > 0) {
								await this.broker.call("importstate.updateSession", {
									sessionId,
									status: "queueing",
									stats: {
										totalFiles: localFiles.length,
										filesQueued: newFiles.length,
									},
								});

								this.broker.broadcast("LS_INCREMENTAL_IMPORT_PROGRESS", {
									message: `Queueing ${newFiles.length} new files for import...`,
								});

								// Reset counters and set total so the UI can show a progress bar
								await pubClient.set("completedJobCount", 0);
								await pubClient.set("failedJobCount", 0);
								await pubClient.set("totalJobCount", newFiles.length);

								// Queue all new files
								for (const file of newFiles) {
									await this.broker.call("jobqueue.enqueue", {
										fileObject: {
											filePath: file.path,
											fileSize: file.size,
										},
										sessionId,
										importType: "new",
										sourcedFrom: "library",
										action: "enqueue.async",
									});
								}
								
								// Update session to active
								await this.broker.call("importstate.updateSession", {
									sessionId,
									status: "active",
								});
								
								// Emit library statistics after queueing
								try {
									await this.broker.call("socket.broadcastLibraryStatistics", {
										directoryPath: resolvedPath,
									});
								} catch (err) {
									console.error("Failed to emit library statistics:", err);
								}
							} else {
								// No files to import, complete immediately
								await this.broker.call("importstate.completeSession", {
									sessionId,
									success: true,
								});
								
								// Emit library statistics even when no new files
								try {
									await this.broker.call("socket.broadcastLibraryStatistics", {
										directoryPath: resolvedPath,
									});
								} catch (err) {
									console.error("Failed to emit library statistics:", err);
								}
							}

							// Emit completion event (queueing complete, not import complete)
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_COMPLETE", {
								message: `Successfully queued ${newFiles.length} files for import`,
								stats: {
									total: localFiles.length,
									alreadyImported: localFiles.length - newFiles.length,
									newFiles: newFiles.length,
									queued: newFiles.length,
								},
							});

							return {
								success: true,
								message: newFiles.length > 0
									? `Incremental import started: ${newFiles.length} new files queued`
									: "No new files to import",
								stats: {
									total: localFiles.length,
									alreadyImported: localFiles.length - newFiles.length,
									newFiles: newFiles.length,
									queued: newFiles.length,
								},
							};
						} catch (error) {
							console.error("[Incremental Import] Error:", error);
							
							// Mark session as failed
							const { sessionId } = ctx.params;
							if (sessionId) {
								await this.broker.call("importstate.completeSession", {
									sessionId,
									success: false,
								});
							}
							
							// Emit error event
							this.broker.broadcast("LS_INCREMENTAL_IMPORT_ERROR", {
								message: error.message || "Unknown error during incremental import",
								error: error,
							});

							throw new Errors.MoleculerError(
								"Failed to perform incremental import",
								500,
								"INCREMENTAL_IMPORT_ERROR",
								{ error: error.message }
							);
						}
					},
				},
				/**
				 * Marks one target (issue, trade, series or arc) wanted. Creates one
				 * comic record per target, keyed like `wantedKey`; never touches an
				 * existing record. Returns { ok, state: "created"|"exists"|"owned" }.
				 */
				markWanted: {
					rest: "POST /markWanted",
					params: {},
					async handler(ctx: Context<any>) {
						let want;
						try {
							want = validateWant(ctx.params);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						const prefs = (await UserPreferences.findOne({ userId: "default" })) ?? new UserPreferences();
						const canonical = buildCanonicalMetadata(wantSourcedMetadata(want), convertPreferences(prefs));
						const placed = await placeWant(Comic, want, canonical);
						searchNewWants(this.broker, this.logger, placed.id ? [placed.id] : []);
						return placed;
					},
				},
				/**
				 * Expands a still-wanted series into issue wants: { source, volume: { id }, issues:
				 * [{ id, issueNumber, coverDate }] } (the acquisition service fetches the list).
				 * Each new issue is placed like markWanted, owned and already wanted issues are
				 * skipped, at most 100 per call. Returns { ok, state, created, skipped, owned, deferred }.
				 * Broker-only: never on the gateway.
				 */
				expandSeriesWant: {
					visibility: "public",
					params: {},
					async handler(ctx: Context<any>) {
						let input;
						try {
							input = validateExpansion(ctx.params);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						const prefs = convertPreferences((await UserPreferences.findOne({ userId: "default" })) ?? new UserPreferences());
						return expandSeries(Comic, input, (w) => buildCanonicalMetadata(wantSourcedMetadata(w), prefs));
					},
				},
				/**
				 * Takes a want back (same input as markWanted). Returns { ok, state:
				 * "absent"|"cleared"|"removed" }: an imported or downloaded record only loses
				 * its want, a pure placeholder is deleted; both reach Elasticsearch.
				 */
				unmarkWanted: {
					rest: "POST /unmarkWanted",
					params: {},
					async handler(ctx: Context<any>) {
						let want;
						try {
							want = validateWant(ctx.params);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						return placeUnwant(Comic, want);
					},
				},
				/**
				 * Records the last acquisition search on a want: { ...markWanted input,
				 * outcome: "found"|"none"|"error", candidates? } sets wanted.lastSearch
				 * { at, outcome, candidates } and returns { ok, matched, download }.
				 * Called by the acquisition service over the broker: never on the gateway.
				 */
				setWantedSearch: {
					visibility: "public",
					params: {},
					async handler(ctx: Context<any>) {
						let want;
						try {
							want = validateWant(ctx.params);
							validateOutcome(ctx.params.outcome);
							validateCandidates(ctx.params.candidates);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						return recordSearch(Comic, want, ctx.params.outcome, ctx.params.candidates);
					},
				},
				/**
				 * Links a started download to its want: { ...markWanted input, download:
				 * { kind: "dc++"|"torrent", id } } sets wanted.download { kind, id, at }.
				 * Called by the acquisition service over the broker: never on the gateway.
				 */
				setWantedDownload: {
					visibility: "public",
					params: {},
					async handler(ctx: Context<any>) {
						let want;
						try {
							want = validateWant(ctx.params);
							validateDownload(ctx.params.download);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						return recordDownload(Comic, want, ctx.params.download);
					},
				},
				/**
				 * Manual pick from the Wanted page: { ...markWanted input, candidateId } starts the
				 * download of that stored candidate (wanted.lastSearch.candidates) through the
				 * acquisition service, which also records wanted.download.
				 */
				pickWantedCandidate: {
					rest: "POST /pickWantedCandidate",
					params: {},
					async handler(ctx: Context<any>) {
						let want;
						try {
							want = validateWant(ctx.params);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 422, "INVALID_WANT");
						}
						const doc = await Comic.findOne({ ...wantFilter(want), "acquisition.source.wanted": true }).lean();
						let candidate;
						try {
							candidate = findCandidate(doc, ctx.params.candidateId);
						} catch (err) {
							throw new Errors.MoleculerClientError(err.message, 409, "CANDIDATE_AMBIGUOUS");
						}
						if (!candidate) {
							throw new Errors.MoleculerClientError("No such candidate on this want", 404, "CANDIDATE_NOT_FOUND");
						}
						return ctx.call("comicProcessor.downloadCandidate", { want: doc, candidate });
					},
				},
				/**
				 * Persists a single imported comic's payload to Mongo via the
				 * GraphQL import layer. Comics without a `wanted.volume.id`
				 * are created fresh through `importComicViaGraphQL`. Comics
				 * that do carry a `wanted.volume.id` (i.e. they originated
				 * from a "wanted" request) are instead upserted by that
				 * volume id, merging any new `wanted.issues`, and then
				 * trigger an async `resolveMetadata` GraphQL mutation to
				 * resolve canonical metadata (failure to resolve does not
				 * fail the import).
				 */
				rawImportToDB: {
					rest: "POST /rawImportToDB",
					params: {},
					async handler(
						ctx: Context<{
							bundleId?: string;
							importType: string;
							payload: {
								_id?: string;
								sourcedMetadata: {
									comicvine?: any;
									locg?: {};
									comicInfo?: any;
									metron?: any;
									gcd?: any;
								};
								inferredMetadata: {
									issue: Object;
								};
								rawFileDetails: {
									name: string;
									filePath: string;
									fileSize?: number;
									extension?: string;
									mimeType?: string;
									containedIn?: string;
									cover?: any;
								};
								wanted?: {
									issues: [];
									volume: { id: number };
									source: string;
									markEntireVolumeWanted: Boolean;
								};
								acquisition?: {
									source?: {
										wanted?: boolean;
										name?: string;
									};
									directconnect?: {
										downloads: [];
									};
								};
								importStatus?: {
									isImported: boolean;
									tagged: boolean;
									matchedResult?: {
										score: string;
									};
								};
							};
						}>
					) {
						try {
							console.log(
								"[GraphQL Import] Processing import via GraphQL..."
							);
							console.log(
								JSON.stringify(ctx.params.payload, null, 4)
							);
							const { payload } = ctx.params;
							const { wanted } = payload;

							// Use GraphQL import for new comics
							if (
								!wanted ||
								!wanted.volume ||
								!wanted.volume.id
							) {
								console.log(
									"[GraphQL Import] No valid identifier - creating new comic via GraphQL"
								);

								// Import via GraphQL
								const result = await importComicViaGraphQL(
									this.broker,
									{
										filePath: payload.rawFileDetails.filePath,
										fileSize: payload.rawFileDetails.fileSize,
										rawFileDetails: payload.rawFileDetails,
										inferredMetadata: payload.inferredMetadata,
										sourcedMetadata: payload.sourcedMetadata,
										wanted: payload.wanted ? {
											...payload.wanted,
											markEntireVolumeWanted: Boolean(payload.wanted.markEntireVolumeWanted)
										} : undefined,
										acquisition: payload.acquisition,
									}
								);

								if (result.success) {
									console.log(
										`[GraphQL Import] Comic imported successfully: ${result.comic.id}`
									);
									console.log(
										`[GraphQL Import] Canonical metadata resolved: ${result.canonicalMetadataResolved}`
									);

									return {
										success: true,
										message: result.message,
										data: result.comic,
									};
								} else {
									console.log(
										`[GraphQL Import] Import returned success=false: ${result.message}`
									);
									return {
										success: false,
										message: result.message,
										data: result.comic,
									};
								}
							}

							// For comics with wanted.volume.id, use upsert logic
							console.log(
								"[GraphQL Import] Comic has wanted.volume.id - using upsert logic"
							);

							let condition = {
								"wanted.volume.id": wanted.volume.id,
							};

							let update: any = {
								$set: {
									rawFileDetails: payload.rawFileDetails,
									inferredMetadata: payload.inferredMetadata,
									sourcedMetadata: payload.sourcedMetadata,
								},
								$setOnInsert: {
									"wanted.source": payload.wanted.source,
									"wanted.markEntireVolumeWanted":
										payload.wanted.markEntireVolumeWanted,
									"wanted.volume": payload.wanted.volume,
								},
							};

							if (wanted.issues && wanted.issues.length > 0) {
								update.$addToSet = {
									"wanted.issues": { $each: wanted.issues },
								};
							}

							const options = {
								upsert: true,
								new: true,
							};

							const result = await Comic.findOneAndUpdate(
								condition,
								update,
								options
							);

							console.log(
								"[GraphQL Import] Document upserted:",
								result._id
							);

							// Trigger canonical metadata resolution via GraphQL
							try {
								console.log(
									"[GraphQL Import] Triggering metadata resolution..."
								);
								await this.broker.call("graphql.graphql", {
									query: `
										mutation ResolveMetadata($comicId: ID!) {
											resolveMetadata(comicId: $comicId) {
												id
											}
										}
									`,
									variables: { comicId: result._id.toString() },
								});
								console.log(
									"[GraphQL Import] Metadata resolution triggered"
								);
							} catch (resolveError) {
								console.error(
									"[GraphQL Import] Error resolving metadata:",
									resolveError
								);
								// Don't fail the import if resolution fails
							}

							return {
								success: true,
								message: "Document successfully upserted.",
								data: result,
							};
						} catch (error) {
							console.error("[GraphQL Import] Error:", error);
							throw new Errors.MoleculerError(
								"Operation failed.",
								500
							);
						}
					},
				},
	
				/**
				 * Flags comics as having a missing raw file. Matches any
				 * comic whose stored `rawFileDetails.filePath` starts with
				 * `filePath` (so passing a directory marks every comic under
				 * it, not just an exact file), and sets
				 * `importStatus.isRawFileMissing = true` on all matches.
				 */
				markFileAsMissing: {
					rest: "POST /markFileAsMissing",
					params: {
						filePath: "string",
					},
					async handler(ctx: Context<{ filePath: string }>) {
						const { filePath } = ctx.params;

						// Prefix-regex match: covers both single file and entire directory subtree
						const escapedPath = filePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
						const pathRegex = new RegExp(`^${escapedPath}`);

						const affectedComics = await Comic.find(
							{ "rawFileDetails.filePath": pathRegex },
							{
								_id: 1,
								"rawFileDetails.name": 1,
								"rawFileDetails.filePath": 1,
								"rawFileDetails.cover": 1,
								"inferredMetadata.issue.name": 1,
								"inferredMetadata.issue.number": 1,
							}
						).lean();

						if (affectedComics.length === 0) {
							return { marked: 0, missingComics: [] };
						}

						const affectedIds = affectedComics.map((c: any) => c._id);
						await Comic.updateMany(
							{ _id: { $in: affectedIds } },
							{ $set: { "importStatus.isRawFileMissing": true } }
						);

						return {
							marked: affectedComics.length,
							missingComics: affectedComics,
						};
					},
				},

				/**
				 * Clears the missing-file flag for a single comic. First
				 * tries an exact `rawFileDetails.filePath` match; if none is
				 * found (the file was likely moved/renamed), falls back to
				 * matching by filename among comics currently flagged
				 * missing, and updates the stored path to the new location.
				 */
				clearFileMissingFlag: {
					rest: "POST /clearFileMissingFlag",
					params: {
						filePath: "string",
					},
					async handler(ctx: Context<{ filePath: string }>) {
						const { filePath } = ctx.params;

						// First try exact path match
						const byPath = await Comic.findOneAndUpdate(
							{ "rawFileDetails.filePath": filePath },
							{ $set: { "importStatus.isRawFileMissing": false } }
						);

						if (!byPath) {
							// File was moved — match by filename and update the stored path too
							const fileName = path.basename(filePath, path.extname(filePath));
							await Comic.findOneAndUpdate(
								{
									"rawFileDetails.name": fileName,
									"importStatus.isRawFileMissing": true,
								},
								{
									$set: {
										"importStatus.isRawFileMissing": false,
										"rawFileDetails.filePath": filePath,
									},
								}
							);
						}
					},
				},

				/**
				 * Full-library reconciliation of the missing-file flag.
				 * Walks `directoryPath` (default `COMICS_DIRECTORY`) for
				 * every `.cbz/.cbr/.cb7` file, then diffs that set against
				 * every DB comic that has a stored `rawFileDetails.filePath`:
				 * comics whose path is no longer on disk are marked missing,
				 * comics whose path is present have the flag cleared. Unlike
				 * `markFileAsMissing`/`clearFileMissingFlag` (which act on a
				 * single path), this reconciles the whole library in one bulk
				 * pass. Returns counts of files scanned, newly marked
				 * missing, and cleared.
				 */
				reconcileLibrary: <any>{
					rest: "POST /reconcileLibrary",
					timeout: 120000,
					async handler(ctx: Context<{ directoryPath?: string }>) {
						const resolvedPath = resolveInside(
							COMICS_DIRECTORY,
							path.resolve(ctx.params.directoryPath || COMICS_DIRECTORY)
						);

						// 1. Collect all comic file paths currently on disk
						const localPaths = new Set<string>();
						await new Promise<void>((resolve, reject) => {
							klaw(resolvedPath)
								.on("error", reject)
								.pipe(
									through2.obj(function (item, enc, next) {
										if (
											item.stats.isFile() &&
											[".cbz", ".cbr", ".cb7"].includes(
												path.extname(item.path)
											)
										) {
											this.push(item.path);
										}
										next();
									})
								)
								.on("data", (p: string) => localPaths.add(p))
								.on("end", resolve);
						});

						// 2. Get every DB record that has a stored filePath
						const comics = await Comic.find(
							{ "rawFileDetails.filePath": { $exists: true, $ne: null } },
							{ _id: 1, "rawFileDetails.filePath": 1 }
						).lean();

						const nowMissing: any[] = [];
						const nowPresent: any[] = [];

						for (const comic of comics) {
							const stored = comic.rawFileDetails?.filePath;
							if (!stored) continue;
							if (localPaths.has(stored)) {
								nowPresent.push(comic._id);
							} else {
								nowMissing.push(comic._id);
							}
						}

						// 3. Apply updates in bulk
						if (nowMissing.length > 0) {
							await Comic.updateMany(
								{ _id: { $in: nowMissing } },
								{ $set: { "importStatus.isRawFileMissing": true } }
							);
						}
						if (nowPresent.length > 0) {
							await Comic.updateMany(
								{ _id: { $in: nowPresent } },
								{ $set: { "importStatus.isRawFileMissing": false } }
							);
						}

						return {
							scanned: localPaths.size,
							markedMissing: nowMissing.length,
							cleared: nowPresent.length,
						};
					},
				},

				/**
				 * Returns comics flagged wanted (`acquisition.source.wanted`), one page
				 * per call: `{ skip, limit }` or `{ page, limit }` (1-based). Sorted by
				 * _id so pages are stable. limit defaults to 100, capped at 500.
				 */
				getComicsMarkedAsWanted: {
					rest: "GET /getComicsMarkedAsWanted",
					handler: async (ctx: Context<{ skip?: number; page?: number; limit?: number }>) => {
						const { filter, skip, limit } = wantedQuery(ctx.params);
						return Comic.find(filter).sort({ _id: 1 }).skip(skip).limit(limit);
					},
				},

				/**
				 * Attaches ComicVine metadata to a comic. Given a matched
				 * ComicVine volume result, fetches full volume details via
				 * `comicvine.getVolumes`, folds the result into the match
				 * object as `volumeInformation`, and saves it to
				 * `sourcedMetadata.comicvine` on the comic document.
				 */
				applyComicVineMetadata: {
					rest: "POST /applyComicVineMetadata",
					params: {},
					async handler(
						ctx: Context<{
							match: {
								volume: { api_detail_url: string };
								volumeInformation: object;
							};
							comicObjectId: string;
						}>
					) {
						// 1. Find mongo object by id
						// 2. Import payload into sourcedMetadata.comicvine
						const comicObjectId = new ObjectId(
							ctx.params.comicObjectId
						);

						return new Promise(async (resolve, reject) => {
							let volumeDetails = {};
							const matchedResult = ctx.params.match;
							if (!isNil(matchedResult.volume)) {
								const volumeDetails = await this.broker.call(
									"comicvine.getVolumes",
									{
										volumeURI:
											matchedResult.volume.api_detail_url,
									}
								);
								matchedResult.volumeInformation =
									(volumeDetails as any).results;
								Comic.findByIdAndUpdate(
									comicObjectId,
									{
										$set: {
											"sourcedMetadata.comicvine":
												matchedResult,
										},
									},
									{ new: true },
									(err, result) => {
										if (err) {
											console.info(err);
											reject(err);
										} else {
											// 3. Fetch and append volume information
											resolve(result);
										}
									}
								);
							}
						});
					},
				},
				/**
				 * Attaches Metron metadata to a comic. Fetches the issue and
				 * series records by id from threetwo-metadata-service (in
				 * parallel) and writes them to
				 * `sourcedMetadata.metron.{issue,seriesInformation}`. Throws
				 * a 404 `MoleculerError` if the comic doesn't exist.
				 */
				applyMetronMetadata: {
					rest: "POST /comics/:comicObjectId/metron-metadata",
					params: {
						comicObjectId: { type: "string" },
						metronIssueId: { type: "number" },
						metronSeriesId: { type: "number" },
					},
					async handler(
						ctx: Context<{
							comicObjectId: string;
							metronIssueId: number;
							metronSeriesId: number;
						}>
					) {
						const { comicObjectId, metronIssueId, metronSeriesId } = ctx.params;

						// 1. Fetch metadata from threetwo-metadata-service
						const [issue, series] = await Promise.all([
							ctx.call("v1.metron.getIssueById", { id: metronIssueId }),
							ctx.call("v1.metron.getSeriesById", { id: metronSeriesId }),
						]);

						// 2. Update the comic document
						const updated = await Comic.findByIdAndUpdate(
							new ObjectId(comicObjectId),
							{
								$set: {
									"sourcedMetadata.metron": {
										issue,
										seriesInformation: series,
										lastUpdated: new Date().toISOString(),
									},
									updatedAt: new Date(),
								},
							},
							{ new: true }
						);

						if (!updated) {
							throw new Errors.MoleculerError("Comic not found", 404, "NOT_FOUND");
						}

						return {
							success: true,
							message: "Metron metadata applied successfully",
							comicObjectId,
							updatedAt: new Date().toISOString(),
						};
					},
				},
				/**
				 * Attaches Grand Comics Database (GCD) metadata to a comic.
				 * Fetches the issue and series records by id from
				 * threetwo-metadata-service (in parallel), flattens them
				 * into a single `gcdMetadata` object (issue fields at the
				 * top level, series nested under `series`), and writes it to
				 * `sourcedMetadata.gcd`. Throws a 404 `MoleculerError` if the
				 * comic doesn't exist.
				 */
				applyGCDMetadata: {
					rest: "POST /comics/:comicObjectId/gcd-metadata",
					params: {
						comicObjectId: { type: "string" },
						gcdIssueId: { type: "number" },
						gcdSeriesId: { type: "number" },
					},
					async handler(
						ctx: Context<{
							comicObjectId: string;
							gcdIssueId: number;
							gcdSeriesId: number;
						}>
					) {
						const { comicObjectId, gcdIssueId, gcdSeriesId } = ctx.params;

						// 1. Fetch metadata from threetwo-metadata-service
						const [issue, series] = await Promise.all([
							ctx.call("v1.gcd.getIssueById", { id: gcdIssueId }),
							ctx.call("v1.gcd.getSeriesById", { id: gcdSeriesId }),
						]);

										// 2. Create flattened GCD metadata structure
										const gcdMetadata = {
											// Issue information
															id: (issue as any).id,
															issueNumber: (issue as any).issueNumber,
															title: (issue as any).title,
															publicationDate: (issue as any).publicationDate,
															keyDate: (issue as any).keyDate,
															price: (issue as any).price,
															pageCount: (issue as any).pageCount,
															isbn: (issue as any).isbn,
															barcode: (issue as any).barcode,
															notes: (issue as any).notes,
															variantName: (issue as any).variantName,
															variantOfId: (issue as any).variantOfId,
						
											// Series information
											series: {
																id: (series as any).id,
																name: (series as any).name,
																sortName: (series as any).sortName,
																yearBegan: (series as any).yearBegan,
																yearEnded: (series as any).yearEnded,
																issueCount: (series as any).issueCount,
																publisher: (series as any).publisher,
																notes: (series as any).notes,
											},
						
											// Metadata tracking
											lastUpdated: new Date().toISOString(),
											source: "gcd",
										};
						
										// 3. Update the comic document
						const updated = await Comic.findByIdAndUpdate(
							new ObjectId(comicObjectId),
							{
								$set: {
																	"sourcedMetadata.gcd": gcdMetadata,
									updatedAt: new Date(),
								},
							},
							{ new: true }
						);

						if (!updated) {
							throw new Errors.MoleculerError("Comic not found", 404, "NOT_FOUND");
						}

						return {
							success: true,
							message: "GCD metadata applied successfully",
							comicObjectId,
							updatedAt: new Date().toISOString(),
						};
					},
				},
				/**
				 * Records an AirDC++ download bundle against a comic by
				 * pushing `{ bundleId, name, size, type }` onto
				 * `acquisition.directconnect.downloads`. Upserts the comic
				 * document if it doesn't already exist.
				 */
				applyAirDCPPDownloadMetadata: {
					rest: "POST /applyAirDCPPDownloadMetadata",
					params: {},
					async handler(
						ctx: Context<{
							bundleId: String;
							comicObjectId: String;
							name: String;
							size: Number;
							type: String;
						}>
					) {
						console.log(JSON.stringify(ctx.params, null, 2));
						const comicObjectId = new ObjectId(
							ctx.params.comicObjectId
						);

						return new Promise((resolve, reject) => {
							Comic.findByIdAndUpdate(
								comicObjectId,
								{
									$push: {
										"acquisition.directconnect.downloads": {
											bundleId: ctx.params.bundleId,
											name: ctx.params.name,
											size: ctx.params.size,
											type: ctx.params.type,
										},
									},
								},
								{ new: true, safe: true, upsert: true },
								(err, result) => {
									if (err) {
										reject(err);
									} else {
										resolve(result);
									}
								}
							);
						});
					},
				},
				/**
				 * Records a torrent acquisition source against a comic by
				 * pushing `{ infoHash, name }` onto
				 * `acquisition.torrent`. Upserts the comic document if it
				 * doesn't already exist. The params are never logged and
				 * `announce` is never stored: tracker URLs and download links
				 * can carry passkeys and API keys.
				 */
				applyTorrentDownloadMetadata: {
					rest: "POST /applyTorrentDownloadMetadata",
					handler: async (
						ctx: Context<{
							comicObjectId: String;
							infoHash: String;
							name: String;
						}>
					) => {
						const { name, comicObjectId, infoHash } = ctx.params;
						try {
							return await Comic.findByIdAndUpdate(
								new ObjectId(comicObjectId),
								{
									$push: {
										"acquisition.torrent": {
											infoHash,
											name,
										},
									},
								},
								{ new: true, safe: true, upsert: true }
							);
						} catch (err) {
							console.log(err);
						}
					},
				},
				/**
				 * Returns every torrent infoHash on record, grouped by
				 * comic id (`{ _id, infoHashes: [...] }`), via an aggregation
				 * that unwinds `acquisition.torrent`.
				 */
				getInfoHashes: {
					rest: "GET /getInfoHashes",
					handler: async (ctx: Context<{}>) => {
						try {
							return await Comic.aggregate([
								{
									$unwind: "$acquisition.torrent",
								},
								{
									$group: {
										_id: "$_id",
										infoHashes: {
											$push: "$acquisition.torrent.infoHash",
										},
									},
								},
							]);
						} catch (err) {
							return err;
						}
					},
				},
				/**
				 * Paginated comic listing. Runs `Comic.paginate` with the
				 * given Mongo `predicate` and pagination options
				 * (page/limit/sort/etc., per mongoose-paginate).
				 */
				getComicBooks: {
					rest: "POST /getComicBooks",
					params: {},
					async handler(
						ctx: Context<{
							paginationOptions: object;
							predicate: object;
						}>
					) {
						return await Comic.paginate(
							safePredicate(ctx.params.predicate),
							safePaginationOptions(ctx.params.paginationOptions)
						);
					},
				},
				/** Fetches a single comic document by its Mongo `_id`. */
				getComicBookById: {
					rest: "POST /getComicBookById",
					params: { id: "string" },
					async handler(ctx: Context<{ id: string }>) {
						console.log(ctx.params.id);
						return await Comic.findById(
							new ObjectId(ctx.params.id)
						);
					},
				},
				/** Fetches multiple comic documents by an array of Mongo `_id`s. */
				getComicBooksByIds: {
					rest: "POST /getComicBooksByIds",
					params: { ids: "array" },
					handler: async (ctx: Context<{ ids: [string] }>) => {
						console.log(ctx.params.ids);
						const queryIds = ctx.params.ids.map(
							(id) => new ObjectId(id)
						);
						return await Comic.find({
							_id: {
								$in: queryIds,
							},
						});
					},
				},
				/**
				 * Returns up to 5 recently-updated ComicVine volume groupings
				 * derived from `sourcedMetadata.comicvine.volumeInformation`,
				 * via an aggregation that unwinds and re-groups volume info.
				 * The "issue count > 2" filtering mentioned by the original
				 * intent isn't actually applied in the current pipeline.
				 */
				getComicBookGroups: {
					rest: "GET /getComicBookGroups",
					params: {},
					async handler(ctx: Context<{}>) {
						// 1. get volumes with issues mapped where issue count > 2
						const volumes = await Comic.aggregate([
							{
								$project: {
									volumeInfo:
										"$sourcedMetadata.comicvine.volumeInformation",
								},
							},
							{
								$unwind: "$volumeInfo",
							},
							{
								$group: {
									_id: "$_id",

									volumes: {
										$addToSet: "$volumeInfo",
									},
								},
							},
							{
								$unwind: "$volumes",
							},

							{ $sort: { updatedAt: -1 } },
							{ $skip: 0 },
							{ $limit: 5 },
						]);
						return volumes;
					},
				},

				/**
				 * Builds one Elasticsearch bool query per entry in
				 * `queryObjects` (matching `rawFileDetails.name` against
				 * `volumeName` and `inferredMetadata.issue.number` against
				 * `issueNumber`), then delegates the actual search to
				 * `search.searchComic`.
				 */
				findIssuesForSeries: {
					rest: "POST /findIssueForSeries",
					params: {},
					handler: async (
						ctx: Context<{
							queryObjects: [
								{
									issueId: string;
									issueName: string;
									volumeName: string;
									issueNumber: string;
								}
							];
						}>
					) => {
						// 2a. Elasticsearch query
						const { queryObjects } = ctx.params;
						// construct the query for ElasticSearch
						let elasticSearchQuery = {};
						const elasticSearchQueries = queryObjects.map(
							(queryObject) => {
								console.log("Volume: ", queryObject.volumeName);
								console.log("Issue: ", queryObject.issueName);
								if (queryObject.issueName === null) {
									queryObject.issueName = "";
								}
								if (queryObject.volumeName === null) {
									queryObject.volumeName = "";
								}
								elasticSearchQuery = {
									bool: {
										must: [
											{
												match_phrase: {
													"rawFileDetails.name":
														queryObject.volumeName,
												},
											},
											{
												term: {
													"inferredMetadata.issue.number":
														parseInt(
															queryObject.issueNumber,
															10
														),
												},
											},
										],
									},
								};

								return [
									{
										index: "comics",
										search_type: "dfs_query_then_fetch",
									},
									{
										query: elasticSearchQuery,
									},
								];
							}
						);
						console.log(
							JSON.stringify(elasticSearchQueries, null, 2)
						);

						return await ctx.broker.call("search.searchComic", {
							elasticSearchQueries,
							queryObjects,
						});
					},
				},

				/**
				 * Aggregates library-wide statistics: total on-disk size of
				 * the comics directory, total comic document count, and a
				 * faceted breakdown of counts by file type, ComicVine-matched
				 * issues, file-less comics, comics with a ComicInfo.xml, and
				 * the publisher with the most comics in the library.
				 */
				libraryStatistics: {
					rest: "GET /libraryStatistics",
					params: {},
					handler: async (ctx: Context<{}>) => {
						const comicDirectorySize = await getSizeOfDirectory(
							COMICS_DIRECTORY,
							[".cbz", ".cbr", ".cb7"]
						);
						const totalCount = await Comic.countDocuments({});
						const statistics = await Comic.aggregate([
							{
								$facet: {
									fileTypes: [
										{
											$match: {
												"rawFileDetails.extension": {
													$in: [
														".cbr",
														".cbz",
														".cb7",
													],
												},
											},
										},
										{
											$group: {
												_id: "$rawFileDetails.extension",
												data: { $push: "$$ROOT._id" },
											},
										},
									],
									issues: [
										{
											$match: {
												"sourcedMetadata.comicvine.volumeInformation":
													{
														$gt: {},
													},
											},
										},
										{
											$group: {
												_id: "$sourcedMetadata.comicvine.volumeInformation",
												data: { $push: "$$ROOT._id" },
											},
										},
									],
									fileLessComics: [
										{
											$match: {
												rawFileDetails: {
													$exists: false,
												},
											},
										},
									],
									issuesWithComicInfoXML: [
										{
											$match: {
												"sourcedMetadata.comicInfo": {
													$exists: true,
													$gt: { $size: 0 },
												},
											},
										},
									],
									publisherWithMostComicsInLibrary: [
										{
											$unwind:
												"$sourcedMetadata.comicvine.volumeInformation.publisher",
										},
										{
											$group: {
												_id: "$sourcedMetadata.comicvine.volumeInformation.publisher.name",
												count: { $sum: 1 },
											},
										},
										{ $sort: { count: -1 } },
										{ $limit: 1 },
									],
									// mostPopulatCharacter: [],
								},
							},
						]);
						return {
							totalDocuments: totalCount,
							comicDirectorySize,
							statistics,
						};
					},
				},

				/**
				 * Fetches AirDC++ bundle details for every DirectConnect
				 * download recorded against a comic. Connects a fresh
				 * `AirDCPPSocket` using the passed `config`, then queries
				 * `queue/bundles/:bundleId` for each entry in
				 * `acquisition.directconnect.downloads`.
				 *
				 * This method belongs in library service, because bundles
				 * can only exist for comics _in the library_ (wanted or
				 * imported).
				 */
				getBundles: {
					rest: "POST /getBundles",
					params: {},
					handler: async (
						ctx: Context<{
							comicObjectId: string;
						}>
					) => {
						try {
							// 1. Get the comic object Id
							const comicObject = await Comic.findById(
								new ObjectId(ctx.params.comicObjectId)
							);
							// 2. Init AirDC++ (credentials always come from settings)
							const h = await resolveAirDCPPHost(this.broker);
							const ADCPPSocket = new AirDCPPSocket({
								protocol: h.protocol,
								hostname: `${h.hostname}:${h.port}`,
								username: h.username,
								password: h.password,
							});
							await ADCPPSocket.connect();
							// 3. Get the bundles for the comic object
							if (comicObject) {
								// make the call to get the bundles from AirDC++ using the bundleId
								const bundles =
									comicObject.acquisition.directconnect.downloads.map(
										async (bundle) => {
											return await ADCPPSocket.get(
												`queue/bundles/${bundle.bundleId}`
											);
										}
									);
								return Promise.all(bundles);
							}
						} catch (error) {
							throw new Errors.MoleculerError(
								"Couldn't fetch bundles from AirDC++",
								500
							);
						}
					},
				},
				/**
				 * Destructive full reset of the library: clears any active
				 * import sessions, drops the entire `comics` collection,
				 * empties the `covers` and `expanded` userdata folders on
				 * disk, and deletes the Elasticsearch indices via
				 * `search.deleteElasticSearchIndices`.
				 */
				flushDB: {
					// Destructive: on the gateway only for the Settings button, which must send the confirmation word.
					rest: "POST /flushDb",
					visibility: "published", // "public" hides an action from the gateway
					params: { confirm: { type: "equal", value: FLUSH_CONFIRM } },
					handler: async (ctx: Context<{}>) => {
						// Clear any stale import sessions so subsequent imports are not blocked
						await ctx.broker.call("importstate.clearActiveSessions", {});
						return await Comic.collection
							.drop()
							.then(async (data) => {
								console.info(data);
								const coversFolderDeleteResult =
									fsExtra.emptyDirSync(
										path.resolve(
											`${USERDATA_DIRECTORY}/covers`
										)
									);
								const expandedFolderDeleteResult =
									fsExtra.emptyDirSync(
										path.resolve(
											`${USERDATA_DIRECTORY}/expanded`
										)
									);
								const eSIndicesDeleteResult =
									await ctx.broker.call(
										"search.deleteElasticSearchIndices",
										{}
									);
								
								
								return {
									data,
									coversFolderDeleteResult,
									expandedFolderDeleteResult,
									eSIndicesDeleteResult,
								};
							})
							.catch((error) => error);
					},
				},
				/**
				 * Stub action for unraring an archive at `filePath` with
				 * `options`. Currently unimplemented — only logs the params.
				 */
				unrarArchive: <any>{
					rest: "POST /unrarArchive",
					params: {},
					timeout: 10000,
					async handler(
						ctx: Context<{
							filePath: string;
							options: IExtractionOptions;
						}>
					) {
						console.log(ctx.params);
					},
				},
			},
			methods: {},
		});
	}
}
