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

describe("GraphQL downloads", () => {
	afterEach(() => jest.restoreAllMocks());
	const HASH = "c".repeat(40);

	it("lists both clients joined to wants; one client down still returns the other", async () => {
		const call = jest.fn(async (a: string) => {
			if (a === "socket.listBundles") throw Object.assign(new Error("down"), { code: 503 });
			return [{ hash: HASH, name: "Saga 012", state: "paused", progress: 0.2 }];
		});
		const want = { _id: "w1", wanted: { source: "metron", download: { kind: "torrent", id: HASH } }, canonicalMetadata: { format: { value: "issue" } } };
		jest.spyOn(Comic, "find").mockReturnValue({ lean: async () => [want] } as any);
		const res = await graphql({
			schema,
			source: `{ downloads { id client status progress comicId kind source canPause canResume canDelete } }`,
			contextValue: { broker: { call, logger: { warn: jest.fn() } } },
		});
		expect(res.errors).toBeUndefined();
		expect(res.data?.downloads).toEqual([
			{ id: `torrent:${HASH}`, client: "TORRENT", status: "PAUSED", progress: 0.2, comicId: "w1", kind: "issue", source: "metron", canPause: false, canResume: true, canDelete: true },
		]);
	});

	it("controlDownload routes by id; a bad id is a clear error", async () => {
		const call = jest.fn(async () => ({ ok: true }));
		const ok = await graphql({ schema, source: `mutation { controlDownload(id: "dcpp:7", action: DELETE, deleteFiles: true) }`, contextValue: { broker: { call } } });
		expect(ok.data?.controlDownload).toBe(true);
		expect(call).toHaveBeenCalledWith("socket.controlBundle", { id: "7", op: "delete", deleteFiles: true });
		const bad = await graphql({ schema, source: `mutation { controlDownload(id: "sab:1", action: PAUSE) }`, contextValue: { broker: { call } } });
		expect(bad.errors?.[0].message).toBe("id must be torrent:<40 or 64 hex hash> or dcpp:<bundle id>");
	});
});
