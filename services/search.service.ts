"use strict";
import {
	Context,
	Service,
	ServiceBroker,
	ServiceSchema,
	Errors,
} from "moleculer";

import { DbMixin } from "../mixins/db.mixin";
import Comic from "../models/comic.model";
import { flatten, isEmpty, isNil, isUndefined, map, result } from "lodash";
import { eSClient } from "../models/comic.model";
import { buildSearchSort } from "../utils/search.utils";
const s = eSClient.helpers.msearch();

export default class SettingsService extends Service {
	// @ts-ignore
	public constructor(
		public broker: ServiceBroker,
		schema: ServiceSchema<{}> = { name: "search" }
	) {
		super(broker);
		this.parseServiceSchema({
			name: "search",
			mixins: [DbMixin("comics", Comic)],
			hooks: {},
			actions: {
				searchComic: <any>{
					rest: "POST /searchComic",
					params: {},
					timeout: 400000,
					async handler(
						ctx: Context<{
							queryObjects: [];
							elasticSearchQueries: [
								{
									elasticSearchQuery: object;
								}
							];
						}>
					) {
						const flattenedQueryArray = flatten(
							ctx.params.elasticSearchQueries
						);
						let queries = flattenedQueryArray
							.map((item) => JSON.stringify(item))
							.join("\n");
						queries += "\n";
						const { responses } = await eSClient.msearch({
							body: queries,
						});

						responses.forEach((match) => {
							console.log(match.hits);
						});

						return responses;
					},
				},
				issue: {
					rest: "POST /searchIssue",
					params: {},
					handler: async (
						ctx: Context<{
							query: {
								volumeName: string;
								issueNumber: string;
							};
							pagination: {
								size: number;
								from: number;
							};
							type: string;
						}>
					) => {
						try {
							console.log(ctx.params);
							const { query, pagination, type } = ctx.params;
							let eSQuery = {};
							const sort = buildSearchSort(type);
							switch (type) {
								case "all":
									Object.assign(eSQuery, {
										match_all: {},
									});
									break;

								case "volumeName":
									Object.assign(eSQuery, {
										multi_match: {
											fields: [
												"rawFileDetails.name",
												"sourcedMetadata.locg.name",
												"sourcedMetadata.comicvine.name",
												"sourcedMetadata.comicvine.volumeInformation.name",
											],
											query: query.volumeName,
										},
									});
									break;
								case "wanted":
									Object.assign(eSQuery, {
										bool: {
											should: [
												{
													exists: {
														field: "wanted.issues",
													},
												},
												{
													exists: {
														field: "wanted.volume",
													},
												},
											],
											minimum_should_match: 1,
										},
									});
									break;
								case "volumes":
									Object.assign(eSQuery, {
										exists: {
											field: "sourcedMetadata.comicvine.volumeInformation",
										},
									});
									break;
								case "missingFiles":
									Object.assign(eSQuery, {
										term: query,
									});
									break;
							}
							console.log(
								"Searching ElasticSearch index with this query -> "
							);
							console.log(JSON.stringify(eSQuery, null, 2));
							const result = await eSClient.search(
								{
									index: "comics",
									body: {
										query: eSQuery,
										...(sort && { sort }),
									},
									...pagination,
								},
								{ hydrate: true }
							);

							return result;
						} catch (error) {
							return new Errors.MoleculerClientError(
								"Failed to return data",
								404,
								"ElasticSearch error",
								error
							);
						}
					},
				},
				groupIssuesByBundles: {
					rest: "GET /groupIssuesByBundles",
					params: {},
					handler: async (ctx: Context<{ bundleIds: [] }>) => {
						// params: array of bundle IDs
						if (!isNil(ctx.params.bundleIds)) {
							return await Comic.find({
								"acquisition.directconnect.downloads": {
									$elemMatch: {
										bundleId: {
											$in: ctx.params.bundleIds,
										},
									},
								},
							});
						}
					},
				},
				deleteElasticSearchIndices: {
					// Destructive: broker-only (library.flushDB), never on the gateway.
					visibility: "public",
					params: {},
					handler: async (ctx: Context<{}>) => {
						return await eSClient.indices.delete({
							index: "comics",
						});
					},
				},
			},
			methods: {},
		});
	}
}
