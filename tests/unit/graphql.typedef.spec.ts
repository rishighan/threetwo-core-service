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

	it("has wantedSeriesState(source, volumeId) returning the seriesState counts", () => {
		const schema = makeExecutableSchema({ typeDefs, resolvers: {} as any, resolverValidationOptions: { requireResolversToMatchSchema: "ignore" } });
		const field = schema.getQueryType()!.getFields().wantedSeriesState;
		expect(field.args.map((a) => `${a.name}:${a.type}`)).toEqual(["source:String!", "volumeId:Int!"]);
		expect(Object.keys((schema.getType("WantedSeriesState") as any).getFields())).toEqual(["total", "owned", "wanted", "downloading", "missing", "notWanted", "complete"]);
		expect(String((schema.getType("WantedSeriesState") as any).getFields().complete.type)).toBe("Boolean");
	});
});
