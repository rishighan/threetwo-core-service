import { makeExecutableSchema } from "@graphql-tools/schema";
import { parse, print } from "graphql";
import { typeDefs } from "../../models/graphql/typedef";

describe("GraphQL typeDefs", () => {
	it("define every type once (makeExecutableSchema would silently merge duplicates)", () => {
		const names = parse(print(typeDefs))
			.definitions.filter((d: any) => d.kind.endsWith("TypeDefinition") && d.name)
			.map((d: any) => d.name.value);
		expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
	});

	it("builds an executable schema with distinct search hit types", () => {
		const schema = makeExecutableSchema({ typeDefs, resolvers: {} as any, resolverValidationOptions: { requireResolversToMatchSchema: "ignore" } });
		expect(Object.keys(schema.getTypeMap())).toEqual(expect.arrayContaining(["SearchHit", "SearchResultHit"]));
	});
});
