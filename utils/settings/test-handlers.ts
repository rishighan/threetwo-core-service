import type { ServiceBroker } from "moleculer";
import type { ISettingsTestResponse } from "threetwo-ui-typings";

export type TestHandler = (values: Record<string, unknown>) => Promise<ISettingsTestResponse>;

const UNAVAILABLE: ISettingsTestResponse = { ok: false, message: "test not available" };

/** Wrap a broker call so a rejection never leaks its message (it may echo credentials). */
const guarded =
	(call: (values: Record<string, unknown>) => Promise<ISettingsTestResponse>): TestHandler =>
	async (values) => {
		try {
			return await call(values);
		} catch {
			return { ...UNAVAILABLE };
		}
	};

export function createTestHandlers(broker: ServiceBroker): Record<string, TestHandler> {
	return {
		comicvine: guarded((v) =>
			broker.call("comicvine.testConnection", { apiKey: v["sources.comicvine.apiKey"] })
		),
		metron: guarded((v) =>
			broker.call("v1.metron.testConnection", {
				username: v["sources.metron.username"],
				password: v["sources.metron.password"],
			})
		),
		gcd: guarded((v) =>
			broker.call("v1.gcd.testConnection", { databasePath: v["sources.gcd.databasePath"] })
		),
	};
}
