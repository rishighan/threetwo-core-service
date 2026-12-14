import type { ISettingDef } from "threetwo-ui-typings";
import { libraryDefs } from "./defs/library";
import { sourcesDefs } from "./defs/sources";
import { networkDefs } from "./defs/network";
import { graphqlDefs } from "./defs/graphql";
import { acquisitionDefs } from "./defs/acquisition";

export interface Registry {
	defs: ISettingDef[];
	get(key: string): ISettingDef | undefined;
	groups(): string[];
}

/**
 * Validate a list of setting definitions and wrap it in a lookup.
 * Throws on any structural rule violation so a bad definition fails at boot.
 */
export function createRegistry(defs: ISettingDef[]): Registry {
	const byKey = new Map<string, ISettingDef>();
	const envs = new Set<string>();
	for (const def of defs) {
		if (byKey.has(def.key)) throw new Error(`Settings registry: duplicate key "${def.key}"`);
		byKey.set(def.key, def);
		if (!def.group) throw new Error(`Settings registry: "${def.key}" has an empty group`);
		if (!def.label) throw new Error(`Settings registry: "${def.key}" has an empty label`);
		if (def.env !== undefined) {
			if (envs.has(def.env)) throw new Error(`Settings registry: duplicate env "${def.env}"`);
			envs.add(def.env);
		}
		if (def.type === "secret" && def.default !== undefined) {
			throw new Error(`Settings registry: secret "${def.key}" must not have a default`);
		}
		if (def.readOnly && def.apply !== "restart") {
			throw new Error(`Settings registry: readOnly "${def.key}" must have apply "restart"`);
		}
	}
	for (const a of byKey.keys()) {
		for (const b of byKey.keys()) {
			if (a !== b && b.startsWith(`${a}.`)) {
				throw new Error(`Settings registry: key "${a}" is a prefix of "${b}"`);
			}
		}
	}
	const groups: string[] = [];
	for (const def of defs) if (!groups.includes(def.group)) groups.push(def.group);
	return {
		defs,
		get: (key) => byKey.get(key),
		groups: () => [...groups],
	};
}

export const registry: Registry = createRegistry([
	...libraryDefs,
	...sourcesDefs,
	...networkDefs,
	...graphqlDefs,
	...acquisitionDefs,
]);
