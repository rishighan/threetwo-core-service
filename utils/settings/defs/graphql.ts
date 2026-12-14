import type { ISettingDef } from "threetwo-ui-typings";

const G = "GraphQL";
const RO = { apply: "restart", readOnly: true } as const;

export const graphqlDefs: ISettingDef[] = [
	{
		key: "graphql.metadataUrl",
		group: G,
		label: "Metadata GraphQL URL",
		type: "url",
		default: "http://localhost:3080/metadata-graphql",
		env: "METADATA_GRAPHQL_URL",
		...RO,
	},
	{
		key: "graphql.acquisitionUrl",
		group: G,
		label: "Acquisition GraphQL URL",
		type: "url",
		default: "http://localhost:3060/acquisition-graphql",
		env: "ACQUISITION_GRAPHQL_URL",
		...RO,
	},
];
