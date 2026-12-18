"use strict";
import { Service, ServiceBroker, ServiceSchema, Context } from "moleculer";
import { JobType } from "moleculer-bullmq";
import { createClient } from "redis";
import { createAdapter } from "@socket.io/redis-adapter";
import Session from "../models/session.model";
import { pubClient, subClient } from "../config/redis.config";
const { MoleculerError } = require("moleculer").Errors;
const SocketIOService = require("moleculer-io");
const { v4: uuidv4 } = require("uuid");
import AirDCPPSocket from "../shared/airdcpp.socket";
import { airdcppConfig, resolveAirDCPPHost } from "../utils/airdcpp.host";
import { forwardSearchEvents } from "../utils/airdcpp.search.utils";
import { bundleCompleted, bundleDone, comicFileIn, envMs, mapDownloadPath, parsePathMap } from "../utils/download.utils";
import { bundleRequest, MAX_BUNDLES } from "../utils/downloads.utils";
import { COMICS_DIRECTORY } from "../constants/directories";
import type { Socket as IOSocket } from "socket.io";
import { namespace } from "../moleculer.config";

// Context type carrying the Socket.IO socket in meta
type SocketCtx<P> = Context<P, { socket: IOSocket }>;

/** How long socket.search keeps its AirDC++ socket open for results (and downloads from them). */
export const SEARCH_SOCKET_MS = 5 * 60_000;

export default class SocketService extends Service {
	// @ts-ignore
	public constructor(
		public broker: ServiceBroker,
		schema: ServiceSchema<{}> = { name: "socket" }
	) {
		super(broker);
		this.parseServiceSchema({
			name: "socket",
			mixins: [SocketIOService],
			settings: {
				port: process.env.PORT || 3001,
				io: {
					namespaces: {
						"/automated": {
							events: {
								call: {
									whitelist: [
										"socket.*", // Allow 'search' in the automated namespace
									],
								},
							},
						},
						"/manual": {
							events: {
								call: { whitelist: ["socket.*"] },
							},
						},
					},
					options: {
						adapter: createAdapter(pubClient, subClient),
					},
				},
			} as any,
			hooks: {},
			actions: {
				/** The AirDC++ download queue (raw bundles) over the bundle watcher's socket. Broker only. */
				listBundles: {
					handler: async function (this: any) {
						const s = this.connectedBundleSocket();
						try {
							return await s.get(`queue/bundles/0/${MAX_BUNDLES}`);
						} catch (err) {
							throw this.airdcppError(err);
						}
					},
				},
				/** Pause, resume or delete one AirDC++ bundle (see bundleRequest). Broker only. */
				controlBundle: {
					handler: async function (this: any, ctx: Context<{ id: string; op: string; deleteFiles?: boolean }>) {
						const { id, op, deleteFiles } = ctx.params;
						let req: { path: string; body: object };
						try {
							req = bundleRequest(id, op, deleteFiles);
						} catch (err) {
							throw new MoleculerError(err.message, 422, "INVALID_PARAMS");
						}
						const s = this.connectedBundleSocket();
						try {
							await s.post(req.path, req.body);
							return { ok: true };
						} catch (err) {
							throw this.airdcppError(err);
						}
					},
				},
				resumeSession: async (ctx: Context<{ sessionId: string }>) => {
					const { sessionId } = ctx.params;
					console.log("Attempting to resume session...");
					try {
						const sessionRecord = await Session.find({
							sessionId,
						});
						// 1. Check for sessionId's existence, and a match
						if (
							sessionRecord.length !== 0 &&
							sessionRecord[0].sessionId === sessionId
						) {
							// 2. Find if the queue has active, paused or waiting jobs
							const jobs: JobType = await this.broker.call(
								"jobqueue.getJobCountsByType",
								{}
							);
							const { active, paused, waiting } = jobs;

							if (active > 0 || paused > 0 || waiting > 0) {
								// 3. Get job counts
								const completedJobCount = await pubClient.get(
									"completedJobCount"
								);
								const failedJobCount = await pubClient.get(
									"failedJobCount"
								);

								// 4. Send the counts to the active socket.io session
								await this.broker.call("socket.broadcast", {
									namespace: "/",
									event: "RESTORE_JOB_COUNTS_AFTER_SESSION_RESTORATION",
									args: [
										{
											completedJobCount,
											failedJobCount,
											queueStatus: "running",
										},
									],
								});
							}
						}
					} catch (err) {
						throw new MoleculerError(
							err,
							500,
							"SESSION_ID_NOT_FOUND",
							{
								data: sessionId,
							}
						);
					}
				},

				setQueueStatus: async (
					ctx: Context<{
						queueAction: string;
						queueStatus: string;
					}>
				) => {
					const { queueAction } = ctx.params;
					await this.broker.call(
						"jobqueue.toggle",
						{ action: queueAction },
						{}
					);
				},
				search: {
					params: {
						query: "object",
					},
					async handler(ctx) {
						const { query, namespace } = ctx.params;
						const namespacedInstance = this.io.of(namespace || "/");
						let ADCPPSocket: AirDCPPSocket;
						try {
							// Credentials always come from settings; a client-supplied config is ignored.
							const h = await resolveAirDCPPHost(this.broker);
							const config = {
								protocol: h.protocol,
								hostname: `${h.hostname}:${h.port}`,
								username: h.username,
								password: h.password,
							};
							ADCPPSocket = new AirDCPPSocket(config);
							await ADCPPSocket.connect();
							const instance = await ADCPPSocket.post(
								"search",
								query
							);

							// Every event carries searchInstanceId so a caller can tie results to its search.
							await namespacedInstance.emit("searchInitiated", {
								instance,
								searchInstanceId: instance.id,
							});
							await forwardSearchEvents(
								ADCPPSocket,
								instance.id,
								(event, data) => namespacedInstance.emit(event, data),
								(ms) => this.sleep(ms)
							);

							// Perform the actual search
							await ADCPPSocket.post(
								`search/${instance.id}/hub_search`,
								query
							);
							// Results arrive over this socket for a while; close it once any search is long over.
							setTimeout(() => ADCPPSocket.disconnect().catch(() => undefined), SEARCH_SOCKET_MS).unref();
							return { searchInstanceId: instance.id };
						} catch (error) {
							await ADCPPSocket?.disconnect().catch(() => undefined);
							await namespacedInstance.emit(
								"searchError",
								error.message
							);
							throw new MoleculerError(
								"Search failed",
								500,
								"SEARCH_FAILED",
								{
									error,
								}
							);
						}
					},
				},
				download: {
					// params: {
					// 	searchInstanceId: "string",
					// 	resultId: "string",
					// 	comicObjectId: "string",
					// 	name: "string",
					// 	size: "number",
					// 	type: "any", // Define more specific type if possible
					// 	config: "object",
					// },
					async handler(ctx) {
						console.log(ctx.params);
						const {
							searchInstanceId,
							resultId,
							comicObjectId,
							name,
							size,
							type,
						} = ctx.params;
						// Credentials always come from settings; a client-supplied config is ignored.
						const h = await resolveAirDCPPHost(this.broker);
						const downloadConfig = {
							protocol: h.protocol,
							hostname: `${h.hostname}:${h.port}`,
							username: h.username,
							password: h.password,
						};
						const ADCPPSocket = new AirDCPPSocket(downloadConfig);
						try {
							await ADCPPSocket.connect();
							const downloadResult = await ADCPPSocket.post(
								`search/${searchInstanceId}/results/${resultId}/download`
							);

							if (downloadResult && downloadResult.bundle_info) {
								// Assume bundle_info is part of the response and contains the necessary details
								const bundleDBImportResult = await ctx.call(
									"library.applyAirDCPPDownloadMetadata",
									{
										bundleId: downloadResult.bundle_info.id,
										comicObjectId,
										name,
										size,
										type,
									}
								);

								this.logger.info(
									"Download and metadata update successful",
									bundleDBImportResult
								);
								this.broker.emit(
									"downloadCompleted",
									bundleDBImportResult
								);
								// The bundle id links the download to a want (library.setWantedDownload).
								return { bundleId: downloadResult.bundle_info.id, comic: bundleDBImportResult };
							} else {
								throw new Error(
									"Failed to download or missing download result information"
								);
							}
						} catch (error) {
							this.broker.emit("downloadError", error.message);
							throw new MoleculerError(
								"Download failed",
								500,
								"DOWNLOAD_FAILED",
								{
									error,
								}
							);
						} finally {
							await ADCPPSocket.disconnect().catch(() => undefined);
						}
					},
				},

				/**
				 * Compute and broadcast current library statistics to all connected Socket.IO clients.
				 * Called after every filesystem event (add, unlink, etc.) to keep the UI in sync.
				 * Emits a single `LS_LIBRARY_STATS` event with totalLocalFiles, alreadyImported,
				 * newFiles, missingFiles, and percentageImported.
				 */
				broadcastLibraryStatistics: async (ctx: Context<{ directoryPath?: string }>) => {
					try {
						const result: any = await this.broker.call("library.getImportStatistics", {
							directoryPath: ctx.params?.directoryPath,
						});
						await this.broker.call("socket.broadcast", {
							namespace: "/",
							event: "LS_LIBRARY_STATS",
							args: [result],
						});
					} catch (err) {
						this.logger.error("[Socket] broadcastLibraryStatistics failed:", err);
					}
				},

				listenFileProgress: {
					params: { namespace: "string" },
					async handler(ctx: SocketCtx<{ namespace: string }>) {
						const { namespace } = ctx.params;
						const namespacedInstance = this.io.of(namespace || "/");
						try {
							// Credentials always come from settings; a client-supplied config is ignored.
							const h = await resolveAirDCPPHost(this.broker);
							const ADCPPSocket = new AirDCPPSocket({
								protocol: h.protocol,
								hostname: `${h.hostname}:${h.port}`,
								username: h.username,
								password: h.password,
							});
							// Connect once
							await ADCPPSocket.connect();
							await ADCPPSocket.addListener(
								"queue",
								"queue_bundle_tick",
								async (data) => {
									console.log(
										`is mulk ne har shakz ko jo kaam tha saupa \nus shakz ne us kaam ki maachis jala di`
									);
									namespacedInstance.emit("downloadTick", data)	
								}
							);
						} catch {}
					},
				},
			},
			events: {
				// File watcher events - forward to Socket.IO clients
				async "add"(ctx: Context<{ path: string }>) {
					console.log(`[File Watcher] File added: ${ctx.params.path}`);
					await this.broker.call("socket.broadcast", {
						namespace: "/",
						event: "LS_FILE_ADDED",
						args: [
							{
								path: ctx.params.path,
								timestamp: new Date().toISOString(),
							},
						],
					});
					
					// Emit updated statistics after file addition
					try {
						await this.broker.call("socket.broadcastLibraryStatistics", {});
					} catch (err) {
						console.error("Failed to emit library statistics after file add:", err);
					}
				},

				async "unlink"(ctx: Context<{ path: string }>) {
					console.log(`[File Watcher] File removed: ${ctx.params.path}`);
					await this.broker.call("socket.broadcast", {
						namespace: "/",
						event: "LS_FILE_REMOVED",
						args: [
							{
								path: ctx.params.path,
								timestamp: new Date().toISOString(),
							},
						],
					});
					
					// Emit updated statistics after file removal
					try {
						await this.broker.call("socket.broadcastLibraryStatistics", {});
					} catch (err) {
						console.error("Failed to emit library statistics after file remove:", err);
					}
				},

				async "addDir"(ctx: Context<{ path: string }>) {
					console.log(`[File Watcher] Directory added: ${ctx.params.path}`);
					await this.broker.call("socket.broadcast", {
						namespace: "/",
						event: "LS_DIRECTORY_ADDED",
						args: [
							{
								path: ctx.params.path,
								timestamp: new Date().toISOString(),
							},
						],
					});
					
					// Emit updated statistics after directory addition
					try {
						await this.broker.call("socket.broadcastLibraryStatistics", {});
					} catch (err) {
						console.error("Failed to emit library statistics after directory add:", err);
					}
				},

				async "unlinkDir"(ctx: Context<{ path: string }>) {
					console.log(`[File Watcher] Directory removed: ${ctx.params.path}`);
					await this.broker.call("socket.broadcast", {
						namespace: "/",
						event: "LS_DIRECTORY_REMOVED",
						args: [
							{
								path: ctx.params.path,
								timestamp: new Date().toISOString(),
							},
						],
					});
					
					// Emit updated statistics after directory removal
					try {
						await this.broker.call("socket.broadcastLibraryStatistics", {});
					} catch (err) {
						console.error("Failed to emit library statistics after directory remove:", err);
					}
				},

				async "change"(ctx: Context<{ path: string }>) {
					console.log(`[File Watcher] File changed: ${ctx.params.path}`);
					await this.broker.call("socket.broadcast", {
						namespace: "/",
						event: "LS_FILE_CHANGED",
						args: [
							{
								path: ctx.params.path,
								timestamp: new Date().toISOString(),
							},
						],
					});
				},
			},
			methods: {
				/**
				 * One persistent AirDC++ socket that imports every finished bundle into its want
				 * (library.importDownloadedComic matches it by wanted.download). The watcher does all
				 * reconnecting itself: when the socket closes, the login is refused, or the poll finds the
				 * AirDC++ settings changed, rewatchBundles drops it and connects anew from fresh settings.
				 */
				watchBundles: async function () {
					let s: AirDCPPSocket | undefined;
					try {
						const h = await resolveAirDCPPHost(this.broker);
						if (this.stopping) return;
						s = new AirDCPPSocket(airdcppConfig(h), { autoReconnect: false });
						this.bundleSocket = s;
						this.bundleHost = JSON.stringify(h);
						s.onConnected(() => {
							if (s !== this.bundleSocket) return;
							s.addListener("queue", "queue_bundle_status", (b: any) => this.onBundleStatus(b)).catch(() =>
								this.logger.error("AirDC++ bundle listener could not be added")
							);
						});
						s.onDisconnected(() => this.rewatchBundles(s, "disconnected"));
						await s.connect(false);
						if (s === this.bundleSocket) this.bundleFailures = 0;
					} catch (err) {
						// Name the error code only: AirDC++ errors can carry the host and login.
						this.rewatchBundles(s, err?.code ?? "error");
					}
				},
				/**
				 * Drop the watcher socket `s` and watch again after a backoff (5 s doubling to 5 min).
				 * Acts only for the current socket, so one failure seen twice reconnects once.
				 */
				rewatchBundles: function (s: AirDCPPSocket | undefined, reason: string) {
					if (this.stopping || s !== this.bundleSocket) return;
					this.bundleSocket = undefined;
					s?.disconnect().catch(() => undefined);
					const ms = Math.min(5_000 * 2 ** (this.bundleFailures ?? 0), 300_000);
					this.bundleFailures = (this.bundleFailures ?? 0) + 1;
					this.logger.warn(`AirDC++ bundle watcher down (${reason}), reconnecting in ${ms / 1000} s`);
					clearTimeout(this.bundleRetry);
					this.bundleRetry = setTimeout(() => this.watchBundles(), ms);
				},
				/**
				 * Signal 1: a `queue_bundle_status` event saying complete. Signal 2: the bundle fetched
				 * from AirDC++ saying complete too. Core then verifies the file landed before importing.
				 */
				onBundleStatus: async function (event: any) {
					if (!bundleDone(event)) return;
					const fetched = await this.fetchBundle(event.id);
					await this.importBundle(fetched, { event: true, bundle_fetch: bundleDone(fetched) });
				},
				/**
				 * Every DOWNLOAD_POLL_MS: re-check each DC++ want against its bundle, so a file that had
				 * not landed at the event, or an event missed while core was down, is still imported.
				 */
				pollBundles: async function () {
					const s = this.bundleSocket;
					if (this.polling || !s) return;
					this.polling = true;
					try {
						const h = await resolveAirDCPPHost(this.broker).catch((): null => null);
						if (!h || JSON.stringify(h) !== this.bundleHost) return this.rewatchBundles(s, "settings changed");
						if (!s.isConnected()) return this.rewatchBundles(s, "not connected");
						const wants: { id: string }[] = await this.broker.call("library.listDownloadWants", { kind: "dc++" });
						for (const w of wants) {
							const fetched = await this.fetchBundle(w.id);
							if (bundleDone(fetched)) await this.importBundle(fetched, { bundle_fetch: true });
						}
					} catch (err) {
						this.logger.error(`DC++ completion poll failed (${err?.code ?? err?.name ?? "error"})`);
					} finally {
						this.polling = false;
					}
				},
				/** The bundle watcher's socket when it is logged in; else a 503 naming no host. */
				connectedBundleSocket: function (): AirDCPPSocket {
					const s = this.bundleSocket;
					if (!s?.isConnected()) throw new MoleculerError("AirDC++ is not connected", 503, "AIRDCPP_UNAVAILABLE");
					return s;
				},
				/** An AirDC++ request failure as a fixed message: its errors can carry the host and login. */
				airdcppError: function (err: any) {
					const code = typeof err?.code === "number" || typeof err?.code === "string" ? err.code : "error";
					return new MoleculerError(`AirDC++ request failed (${code})`, 502, "AIRDCPP_FAILED");
				},
				fetchBundle: async function (id: string) {
					return this.bundleSocket?.get(`queue/bundles/${id}`).catch((): null => null) ?? null;
				},
				/**
				 * A finished bundle -> its comic file (mapped by DOWNLOAD_PATH_MAP) -> library.importDownloadedComic.
				 * One import per bundle at a time: the event and the poll can see the same bundle together.
				 */
				importBundle: async function (bundle: any, signals: Record<string, boolean>) {
					const b = bundleCompleted(bundle);
					if (!b) return this.logger.info(`DC++ bundle ${bundle?.id ?? "?"}: not complete or no target`);
					if (this.importing.has(b.id)) return;
					this.importing.add(b.id);
					try {
						const target = mapDownloadPath(b.target, parsePathMap(process.env.DOWNLOAD_PATH_MAP));
						// A folder that cannot be listed is passed on as is, so core records why.
						const file = b.directory ? await comicFileIn(COMICS_DIRECTORY, target).catch(() => target) : target;
						// The bundle size is the file's size only for a single-file bundle.
						const size = b.directory ? undefined : Number(bundle.size) || undefined;
						await this.broker.call("library.importDownloadedComic", {
							download: { kind: "dc++", id: b.id },
							file,
							size,
							signals,
						});
					} catch (err) {
						this.logger.error(`DC++ bundle ${b.id} import failed (${err?.code ?? err?.name ?? "error"})`);
					} finally {
						this.importing.delete(b.id);
					}
				},
				sleep: (ms: number): Promise<NodeJS.Timeout> => {
					return new Promise((resolve) => setTimeout(resolve, ms));
				},
				handleSocketConnection: async function (socket: any) {
					this.logger.info(
						`Socket connected with session ID: ${socket.id}`
					);
					console.log("Looking up sessionId in Mongo...");

					const sessionIdExists = await Session.find({
						sessionId: socket.handshake.query.sessionId,
					});

					if (sessionIdExists.length === 0) {
						console.log(
							`Socket Id ${socket.id} not found in Mongo, creating a new session...`
						);
						const sessionId = uuidv4();
						socket.sessionId = sessionId;
						console.log(`Saving session ${sessionId} to Mongo...`);
						await Session.create({
							sessionId,
							socketId: socket.id,
						});
						socket.emit("sessionInitialized", sessionId);
					} else {
						console.log(`Found socketId ${socket.id}, no-op.`);
					}
				},
			},
			async started() {
				this.io.of("/manual").on("connection", async (socket) => {
					console.log(
						`socket.io server connected to /manual namespace`
					);
				});
				this.io.on("connection", async (socket) => {
					console.log(
						`socket.io server connected to client with session ID: ${socket.id}`
					);
					console.log("Looking up sessionId in Mongo...");
					const sessionIdExists = await Session.find({
						sessionId: socket.handshake.query.sessionId,
					});
					// 1. if sessionId isn't found in Mongo, create one and persist it
					if (sessionIdExists.length === 0) {
						console.log(
							`Socket Id ${socket.id} not found in Mongo, creating a new session...`
						);
						const sessionId = uuidv4();
						socket.sessionId = sessionId;
						console.log(`Saving session ${sessionId} to Mongo...`);
						await Session.create({
							sessionId,
							socketId: socket.id,
						});
						socket.emit("sessionInitialized", sessionId);
					}
					// 2. else, retrieve it from Mongo and "resume" the socket.io connection
					else {
						console.log(`Found socketId ${socket.id}, no-op.`);
					}
				});
				this.stopping = false;
				this.importing = new Set<string>();
				this.watchBundles();
				this.bundlePoll = setInterval(() => this.pollBundles(), envMs("DOWNLOAD_POLL_MS", 60_000));
			},
			async stopped() {
				this.stopping = true;
				clearTimeout(this.bundleRetry);
				clearInterval(this.bundlePoll);
				await this.bundleSocket?.disconnect();
			},
		});
	}
}
