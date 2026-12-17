const DbService = require("moleculer-db");
import { requireEnv } from "../utils/env.utils";


export const DbMixin = (collection, model) => {
	const MongooseAdapter = require("moleculer-db-adapter-mongoose");
	return {
		mixins: [DbService],
		adapter: new MongooseAdapter(requireEnv("MONGO_URI"), {
			user: process.env.MONGO_INITDB_ROOT_USERNAME,
			pass: process.env.MONGO_INITDB_ROOT_PASSWORD,
			keepAlive: true,
			useUnifiedTopology: true,
			family: 4,
		}),
		model,
	};
};
