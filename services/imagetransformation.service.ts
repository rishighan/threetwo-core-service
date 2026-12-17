"use strict";
import axios from "axios";
import {
	Context,
	Service,
	ServiceBroker,
	ServiceSchema,
	Errors,
} from "moleculer";
import { DbMixin } from "../mixins/db.mixin";
import Comic from "../models/comic.model";
import path from "path";
import { USERDATA_DIRECTORY } from "../constants/directories";
import { resolveInside } from "../utils/path.utils";
import {
	analyze,
	getColorHistogramData,
	resizeImage,
} from "../utils/imagetransformation.utils";
export default class ImageTransformation extends Service {
	// @ts-ignore
	public constructor(
		public broker: ServiceBroker,
		schema: ServiceSchema<{}> = { name: "imagetransformation" }
	) {
		super(broker);
		this.parseServiceSchema({
			name: "imagetransformation",
			mixins: [DbMixin("comics", Comic)],
			settings: {
				// Available fields in the responses
				fields: ["_id"],

				// Validator for the `create` & `insert` actions.
				entityValidator: {},
			} as any,
			hooks: {},
			actions: {
				resize: {
					rest: "POST /resizeImage",
					params: {},
					async handler(
						ctx: Context<{
							imageFile: string | Buffer;
							newWidth: number;
							newHeight: number;
							outputPath: string;
						}>
					) {
						if (typeof ctx.params.imageFile === "string") {
							resolveInside(USERDATA_DIRECTORY, path.resolve(ctx.params.imageFile));
						}
						resolveInside(USERDATA_DIRECTORY, path.resolve(ctx.params.outputPath));
						const resizeResult = await resizeImage(
							ctx.params.imageFile,
							ctx.params.outputPath,
							ctx.params.newWidth,
							ctx.params.newHeight
						);
						return { resizeOperationStatus: resizeResult };
					},
				},
				analyze: {
					rest: "POST /analyze",
					params: {},
					handler: async (
						ctx: Context<{ imageFilePath: string }>
					) => {
						const url = new URL(ctx.params.imageFilePath);
						const pathName = url.pathname;
						const decodedImageFileURI = decodeURI(pathName);
						// Same mapping as the gateway's /userdata static route.
						const finalImagePath = resolveInside(
							USERDATA_DIRECTORY,
							decodedImageFileURI.replace(/^\/userdata\//, "")
						);

						const analyzedData = await analyze(finalImagePath);
						const colorHistogramData = await getColorHistogramData(
							finalImagePath,
							false
						);

						return {
							analyzedData,
							colorHistogramData,
						};
					},
				},
			},
			methods: {},
		});
	}
}
