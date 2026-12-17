import { graphql } from "graphql";
import { makeExecutableSchema } from "@graphql-tools/schema";
import Comic from "../../models/comic.model";
import { typeDefs } from "../../models/graphql/typedef";
import { resolvers } from "../../models/graphql/resolvers";
import { libraryFilter } from "../../utils/query.utils";

const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as any });

describe("GraphQL comics (Recently Imported, library)", () => {
	afterEach(() => jest.restoreAllMocks());

	it("excludes wants that have no file", async () => {
		const paginate = jest.spyOn(Comic as any, "paginate").mockResolvedValue({ docs: [], totalDocs: 0 });
		const res = await graphql({ schema, source: `{ comics(limit: 5) { totalCount } }` });
		expect(res.errors).toBeUndefined();
		expect(paginate).toHaveBeenCalledWith(libraryFilter(), expect.anything());
	});
});
