"use strict";
import {
	Context,
	Service,
	ServiceBroker,
	ServiceSchema,
	Errors,
} from "moleculer";
import { DbMixin } from "../mixins/db.mixin";
import Settings from "../models/settings.model";
import { isEmpty, pickBy, identity, map, isNil } from "lodash";
import fs from "fs";
import path from "path";
import { maskUri, maskSecretString } from "../utils/settings/mask";
import { COMICS_DIRECTORY, USERDATA_DIRECTORY } from "../constants/directories";
import type {
	ISettingsRegistryResponse,
	ISettingsValuesResponse,
	ISettingsPatchRequest,
	ISettingsPatchResponse,
	ISettingsTestRequest,
	ISettingsTestResponse,
} from "threetwo-ui-typings";
import { validatePatch } from "../utils/settings/validate";
import { createTestHandlers, TestHandler } from "../utils/settings/test-handlers";
import { toLegacy, fromLegacySave, seedChangesFromLegacy } from "../utils/settings/legacy-shim";
import { registry } from "../utils/settings/registry";
import { resolveAll, resolvePlain, StoredDoc } from "../utils/settings/resolve";
import { loadSecretKey, encryptSecret } from "../utils/settings/crypto";
import {
	MongoSettingsStore,
	SettingsStore,
	VersionConflictError,
	SETTINGS_SCHEMA_VERSION,
} from "../utils/settings/store";
import { SettingsV2Model, SettingsAuditModel } from "../models/settingsv2.model";
const ObjectId = require("mongoose").Types.ObjectId;

export default class SettingsService extends Service {
	public store: SettingsStore = new MongoSettingsStore(SettingsV2Model, SettingsAuditModel);
	public secretKey: Buffer | null = null;
	private testHandlers: Record<string, TestHandler> = {};

	// @ts-ignore
	public constructor(
		public broker: ServiceBroker,
		schema: ServiceSchema<{}> = { name: "settings" }
	) {
		super(broker);
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const self = this;
		this.parseServiceSchema({
			name: "settings",
			mixins: [DbMixin("settings", Settings)],
			settings: {},
			hooks: {},
			actions: {
				registry: {
					rest: "GET /registry",
					params: {},
					handler: async (): Promise<ISettingsRegistryResponse> => ({
						version: SETTINGS_SCHEMA_VERSION,
						defs: registry.defs,
					}),
				},
				values: {
					rest: "GET /values",
					params: {},
					handler: async (): Promise<ISettingsValuesResponse> => {
						const doc = await this.store.load();
						return {
							version: doc.version,
							values: resolveAll(registry, doc, process.env, this.secretKey),
						};
					},
				},
				patch: {
					rest: "POST /patch",
					params: {
						baseVersion: { type: "number", integer: true, min: 0 },
						changes: { type: "object" },
					},
					handler: async (
						ctx: Context<ISettingsPatchRequest>
					): Promise<ISettingsPatchResponse> => {
						return this.applyPatch(ctx.params.baseVersion, ctx.params.changes);
					},
				},
				test: {
					rest: "POST /test",
					params: {
						group: { type: "string" },
						overrides: { type: "object", optional: true },
					},
					handler: async (ctx: Context<ISettingsTestRequest>): Promise<ISettingsTestResponse> => {
						const { group, overrides = {} } = ctx.params;
						const defs = registry.defs.filter((d) => d.group === group);
						const testId = defs.find((d) => d.test)?.test;
						if (!Object.keys(this.testHandlers).length) this.testHandlers = createTestHandlers(this.broker);
						const handler = testId ? this.testHandlers[testId] : undefined;
						if (!testId || !handler) {
							throw new Errors.MoleculerClientError(
								"This group has no connection test",
								422,
								"VALIDATION_ERROR",
								{ errors: { group: "no test available" } }
							);
						}
						const errors = validatePatch(registry, overrides);
						for (const k of Object.keys(overrides)) {
							if (!errors[k] && registry.get(k)?.group !== group) errors[k] = "not in this group";
						}
						if (Object.keys(errors).length) {
							throw new Errors.MoleculerClientError("Invalid settings", 422, "VALIDATION_ERROR", { errors });
						}
						const doc = await this.store.load();
						const keys = defs.filter((d) => d.test === testId).map((d) => d.key);
						const merged = resolvePlain(registry, doc, process.env, this.secretKey, keys);
						for (const [k, v] of Object.entries(overrides)) {
							if (v === null) {
								const fb = resolvePlain(registry, { version: 0, values: {} }, process.env, this.secretKey, [k]);
								if (k in fb) merged[k] = fb[k];
								else delete merged[k];
							} else merged[k] = v;
						}
						return handler(merged);
					},
				},
				get: {
					visibility: "public",
					params: { keys: { type: "array", items: "string" } },
					handler: async (
						ctx: Context<{ keys: string[] }>
					): Promise<Record<string, unknown>> => {
						const doc = await this.store.load();
						try {
							return resolvePlain(registry, doc, process.env, this.secretKey, ctx.params.keys);
						} catch (err: any) {
							// resolvePlain only throws for unknown keys; never echo values.
							throw new Errors.MoleculerClientError(
								String(err?.message ?? "Unknown setting key"),
								400,
								"UNKNOWN_SETTING_KEY"
							);
						}
					},
				},
				getEnvironmentVariables: {
						rest: "GET /getEnvironmentVariables",
						params: {},
						handler: async (ctx: Context<{}>) => {
							return {
								comicsDirectory: process.env.COMICS_DIRECTORY,
								userdataDirectory: process.env.USERDATA_DIRECTORY,
								redisURI: maskUri(process.env.REDIS_URI),
								elasticsearchURI: maskUri(process.env.ELASTICSEARCH_URI),
								mongoURI: maskUri(process.env.MONGO_URI),
								kafkaBroker: maskUri(process.env.KAFKA_BROKER),
								unrarBinPath: process.env.UNRAR_BIN_PATH,
								sevenzBinPath: process.env.SEVENZ_BINARY_PATH,
								comicvineAPIKey: maskSecretString(process.env.COMICVINE_API_KEY),
							}
						}
					},
					getDirectoryStatus: {
						rest: "GET /getDirectoryStatus",
						params: {},
						handler: async (ctx: Context<{}>) => {
							const comicsDirectoryEnvSet = !!process.env.COMICS_DIRECTORY;
							const userdataDirectoryEnvSet = !!process.env.USERDATA_DIRECTORY;
							
							const resolvedComicsDirectory = path.resolve(COMICS_DIRECTORY);
							const resolvedUserdataDirectory = path.resolve(USERDATA_DIRECTORY);
							
							let comicsDirectoryExists = false;
							let userdataDirectoryExists = false;
							
							try {
								await fs.promises.access(resolvedComicsDirectory, fs.constants.F_OK);
								comicsDirectoryExists = true;
							} catch {
								comicsDirectoryExists = false;
							}
							
							try {
								await fs.promises.access(resolvedUserdataDirectory, fs.constants.F_OK);
								userdataDirectoryExists = true;
							} catch {
								userdataDirectoryExists = false;
							}
							
							const issues: string[] = [];
							
							if (!comicsDirectoryEnvSet) {
								issues.push("COMICS_DIRECTORY environment variable is not set");
							}
							if (!userdataDirectoryEnvSet) {
								issues.push("USERDATA_DIRECTORY environment variable is not set");
							}
							if (!comicsDirectoryExists) {
								issues.push(`Comics directory does not exist: ${resolvedComicsDirectory}`);
							}
							if (!userdataDirectoryExists) {
								issues.push(`Userdata directory does not exist: ${resolvedUserdataDirectory}`);
							}
							
							return {
								comicsDirectory: {
									path: resolvedComicsDirectory,
									envSet: comicsDirectoryEnvSet,
									exists: comicsDirectoryExists,
									isValid: comicsDirectoryEnvSet && comicsDirectoryExists,
								},
								userdataDirectory: {
									path: resolvedUserdataDirectory,
									envSet: userdataDirectoryEnvSet,
									exists: userdataDirectoryExists,
									isValid: userdataDirectoryEnvSet && userdataDirectoryExists,
								},
								isValid: comicsDirectoryEnvSet && userdataDirectoryEnvSet && comicsDirectoryExists && userdataDirectoryExists,
								issues,
							};
						}
					},
				getSettings: {
					rest: "GET /getAllSettings",
					params: {},
					async handler(ctx: Context<{ settingsKey: string }>) {
						const { settingsKey } = ctx.params;

						// Serve from the registry store once it holds data.
						const stored = await self.store.load();
						if (stored.version > 0) {
							const legacyShape: Record<string, any> = self.legacyView(stored);
							return settingsKey ? legacyShape[settingsKey] || {} : legacyShape;
						}

						// Initialize a projection object. Include everything by default.
						let projection = settingsKey
							? { _id: 0, [settingsKey]: 1 }
							: {};

						// Find the settings with the dynamic projection
						const settings = await Settings.find({}, projection);

						if (settings.length === 0) {
							return {};
						}

						// If settingsKey is provided, return the specific part of the settings.
						// Otherwise, return the entire settings document.
						if (settingsKey) {
							// Check if the specific key exists in the settings document.
							// Since `settings` is an array, we access the first element.
							// Then, we use the settingsKey to return only that part of the document.
							return settings[0][settingsKey] || {};
						} else {
							// Return the entire settings document
							return settings[0];
						}
					},
				},

				saveSettings: {
					rest: "POST /saveSettings",
					params: {},
					async handler(
						ctx: Context<{
							settingsPayload?: {
								protocol: string;
								hostname: string;
								port: string;
								username: string;
								password: string;
								_id?: string;
								airDCPPUserSettings?: object;
								hubs?: [];
							};
							settingsObjectId?: string;
							settingsKey: string;
						}>
					) {
						if (self.secretKey) {
							const { settingsKey } = ctx.params;
							if (!["bittorrent", "directConnect", "prowlarr"].includes(settingsKey)) return false;
							const incoming = fromLegacySave(settingsKey as any, ctx.params.settingsPayload ?? {});
							for (let attempt = 0; ; attempt++) {
								const current = await self.store.load();
								// The first store write must carry over the legacy data, or it would vanish.
								const base = current.version === 0 ? await self.legacySeedChanges() : {};
								try {
									await self.applyPatch(current.version, { ...base, ...incoming });
									break;
								} catch (err: any) {
									if (attempt === 0 && err?.type === "VERSION_CONFLICT") continue;
									throw err;
								}
							}
							return self.legacyView(await self.store.load());
						}
						try {
							let query = {};
							const { settingsKey, settingsObjectId } =
								ctx.params;
							const {
								hostname,
								protocol,
								port,
								username,
								password,
							} = ctx.params.settingsPayload;
							const host = {
								hostname,
								protocol,
								port,
								username,
								password,
							};
							const undefinedPropsInHostname = Object.values(
								host
							).filter((value) => value === undefined);

							// Update, depending what key was passed in params
							// 1. Construct the update query
							switch (settingsKey) {
								case "bittorrent":
									console.log(
										`Recieved settings for ${settingsKey}, building query...`
									);
									query = {
										...(undefinedPropsInHostname.length ===
											0 && {
											$set: {
												"bittorrent.client.host": host,
											},
										}),
									};
									break;
								case "directConnect":
									console.log(
										`Recieved settings for ${settingsKey}, building query...`
									);
									const { hubs, airDCPPUserSettings } =
										ctx.params.settingsPayload;
									query = {
										...(undefinedPropsInHostname.length ===
											0 && {
											$set: {
												"directConnect.client.host":
													host,
											},
										}),
										...(!isNil(hubs) && {
											$set: {
												"directConnect.client.hubs":
													hubs,
											},
										}),
									};
									break;

								default:
									return false;
							}

							// 2. Set up options, filters
							const options = {
								upsert: true,
								setDefaultsOnInsert: true,
								returnDocument: "after",
							};
							const filter = settingsObjectId
								? { _id: settingsObjectId }
								: {};

							// 3. Execute the mongo query
							const result = await Settings.findOneAndUpdate(
								filter,
								query,
								options
							);
							return result;
						} catch (err) {
							return err;
						}
					},
				},
				deleteSettings: {
					rest: "POST /deleteSettings",
					visibility: "protected",
					params: {},
					async handler(ctx: Context<{}>) {
						return await Settings.remove({}, (result) => result);
					},
				},
			},
			started: async () => {
				try {
					this.secretKey = loadSecretKey({
						envKey: process.env.SETTINGS_SECRET_KEY,
						userdataDir: USERDATA_DIRECTORY,
					});
				} catch {
					this.secretKey = null;
				}
				if (!this.secretKey) {
					this.logger.warn("Settings secret storage unavailable; secrets cannot be stored or decrypted");
				} else {
					await this.seedFromLegacy();
				}
			},
			methods: {},
		});
	}

	/** Shared by the `patch` action and the legacy shim: validate, encrypt, apply, audit, emit. */
	public async applyPatch(
		baseVersion: number,
		changes: Record<string, unknown>
	): Promise<ISettingsPatchResponse> {
		const errors = validatePatch(registry, changes);
		if (Object.keys(changes).length === 0) {
			return { version: (await this.store.load()).version, values: {} };
		}
		if (!this.secretKey) {
			for (const [k, v] of Object.entries(changes)) {
				if (registry.get(k)?.type === "secret" && v !== null && !errors[k]) {
					errors[k] = "secret storage unavailable";
				}
			}
		}
		if (Object.keys(errors).length) {
			throw new Errors.MoleculerClientError(
				"Invalid settings",
				422,
				"VALIDATION_ERROR",
				{ errors }
			);
		}
		const set: Record<string, unknown> = {};
		const unset: string[] = [];
		for (const [k, v] of Object.entries(changes)) {
			if (v === null) unset.push(k);
			else if (registry.get(k)!.type === "secret") {
				set[k] = encryptSecret(v as string, this.secretKey!);
			} else set[k] = v;
		}
		const at = new Date();
		let doc;
		try {
			doc = await this.store.apply(baseVersion, set, unset, at);
		} catch (err: any) {
			if (err instanceof VersionConflictError) {
				throw new Errors.MoleculerClientError(
					"Settings were changed by someone else",
					409,
					"VERSION_CONFLICT",
					{ currentVersion: err.currentVersion }
				);
			}
			throw err;
		}
		const keys = Object.keys(changes);
		// The write is committed; audit/emit failures must not fail the request.
		try {
			await this.store.audit([
				...Object.keys(set).map((key) => ({ key, action: "set" as const, at })),
				...unset.map((key) => ({ key, action: "reset" as const, at })),
			]);
		} catch {
			this.logger.error(`Settings audit write failed for keys: ${keys.join(", ")}`);
		}
		const all = resolveAll(registry, doc, process.env, this.secretKey);
		const values: ISettingsPatchResponse["values"] = {};
		for (const k of keys) values[k] = all[k];
		try {
			await this.broker.emit("settings.changed", { keys, version: doc.version });
		} catch {
			this.logger.error(`Settings change event failed for keys: ${keys.join(", ")}`);
		}
		return { version: doc.version, values };
	}

	/** Legacy-shaped view of the store; clients with no stored or env value are omitted. */
	public legacyView(doc: StoredDoc): Record<string, any> {
		const all = resolveAll(registry, doc, process.env, this.secretKey);
		const keys = Object.keys(all).filter(
			(k) => k.startsWith("acquisition.") && all[k].source !== "default"
		);
		return toLegacy(resolvePlain(registry, doc, process.env, this.secretKey, keys));
	}

	/** Valid registry changes from the legacy doc; invalid fields are dropped. */
	public async legacySeedChanges(): Promise<Record<string, unknown>> {
		const legacy = await Settings.findOne({}).lean();
		const changes = seedChangesFromLegacy(legacy);
		const errors = validatePatch(registry, changes);
		for (const k of Object.keys(errors)) delete changes[k];
		return changes;
	}

	/** One-time import of the legacy collection into the registry store. */
	public async seedFromLegacy(): Promise<void> {
		if (!this.secretKey) return;
		try {
			const doc = await this.store.load();
			if (doc.version !== 0) return;
			const changes = await this.legacySeedChanges();
			if (!Object.keys(changes).length) return;
			await this.applyPatch(0, changes);
		} catch (err: any) {
			// A concurrent seed (409 / VersionConflictError) is a no-op. Never log values.
			if (err instanceof VersionConflictError || err?.type === "VERSION_CONFLICT") return;
			this.logger.warn(`Legacy settings seed skipped: ${String(err?.code ?? err?.name ?? "error")}`);
		}
	}
}
