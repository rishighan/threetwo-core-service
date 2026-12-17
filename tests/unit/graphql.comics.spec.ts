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

describe("GraphQL comic(id) of a want", () => {
	afterEach(() => jest.restoreAllMocks());

	it("resolves stored lowercase provenance sources to the enum names", async () => {
		const want = {
			_id: "6b242952db0b6ed52341cc76",
			canonicalMetadata: {
				title: { value: "The Joker", provenance: { source: "comicvine" } },
				format: { value: "issue", provenance: { source: "manual" } },
			},
			sourcedMetadata: { comicvine: { name: "The Joker" } },
		};
		jest.spyOn(Comic, "findById").mockResolvedValue(want as any);
		const res = await graphql({
			schema,
			source: `{ comic(id: "x") { canonicalMetadata { title { value provenance { source } } format { provenance { source } } } } }`,
		});
		expect(res.errors).toBeUndefined();
		expect(res.data?.comic).toEqual({
			canonicalMetadata: {
				title: { value: "The Joker", provenance: { source: "COMICVINE" } },
				format: { provenance: { source: "MANUAL" } },
			},
		});
	});

	it("exposes the want", async () => {
		const wanted = { source: "comicvine", volume: { id: 1, name: "Batman" }, issue: null };
		jest.spyOn(Comic, "findById").mockResolvedValue({ _id: "x", wanted } as any);
		const res = await graphql({ schema, source: `{ comic(id: "x") { wanted } }` });
		expect(res.data?.comic).toEqual({ wanted });
	});
});
