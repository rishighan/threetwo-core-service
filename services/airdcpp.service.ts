"use strict";
import {
	Context,
	Service,
	ServiceBroker,
	ServiceSchema,
	Errors,
} from "moleculer";
import axios from "axios";
import AirDCPPSocket from "../shared/airdcpp.socket";
import { resolveAirDCPPHost } from "../utils/airdcpp.host";

export default class AirDCPPService extends Service {
	// @ts-ignore
	public constructor(
		public broker: ServiceBroker,
		schema: ServiceSchema<{}> = { name: "airdcpp" }
	) {
		super(broker);
		this.parseServiceSchema({
			name: "airdcpp",
			mixins: [],
			hooks: {},
			actions: {
				initialize: {
					rest: "POST /initialize",
					handler: async (
						ctx: Context<{
							host?: {
								hostname: string;
								port: string;
								protocol: string;
								username: string;
								password: string;
							};
						}>
					) => {
						// Settings / not-configured errors must surface, not be swallowed.
						const { hostname, protocol, port, username, password } =
							await resolveAirDCPPHost(this.broker);
						try {
							const airDCPPSocket = new AirDCPPSocket({
								protocol,
								hostname: `${hostname}:${port}`,
								username,
								password,
							});
							 return await airDCPPSocket.connect();
						} catch (err: any) {
							// Message only: never print the error object (may carry options).
							console.error("AirDC++ initialize failed:", err?.message);
						}
					},
				},
				getHubs: {
					rest: "POST /getHubs",
					timeout: 70000,
					handler: async (
						ctx: Context<{
							host?: {
								hostname: string;
								port: string;
								protocol: string;
								username: string;
								password: string;
							};
						}>
					) => {
						try {
							const { hostname, port, protocol, username, password } =
								await resolveAirDCPPHost(this.broker);
							const airDCPPSocket = new AirDCPPSocket({
								protocol,
								hostname: `${hostname}:${port}`,
								username,
								password,
							});
							try {
								await airDCPPSocket.connect();
								return await airDCPPSocket.get(`hubs`);
							} finally {
								await airDCPPSocket.disconnect().catch(() => undefined);
							}
						} catch (err) {
							throw err;
						}
					},
				} as any,
				search: {
					rest: "POST /search",
					timeout: 20000,
					handler: async (
						ctx: Context<{
							host?: {
								hostname;
								port;
								protocol;
								username;
								password;
							};
							dcppSearchQuery;
						}>
					) => {
						try {
							const { dcppSearchQuery } = ctx.params;
							const { hostname, port, protocol, username, password } =
								await resolveAirDCPPHost(this.broker);
							const airDCPPSocket = new AirDCPPSocket({
								protocol,
								hostname: `${hostname}:${port}`,
								username,
								password,
							});
							await airDCPPSocket.connect();
							const searchInstance = await airDCPPSocket.post(
								`search`
							);

							// Post the search
							const searchInfo = await airDCPPSocket.post(
								`search/${searchInstance.id}/hub_search`,
								dcppSearchQuery
							);
							await (this as any).sleep(10000);
							const results = await airDCPPSocket.get(
								`search/${searchInstance.id}/results/0/5`
							);
							return results;
						} catch (err) {
							throw err;
						}
					},
				} as any,
			},
			methods: {
				sleep: (ms: number) => {
					return new Promise((resolve) => setTimeout(resolve, ms));
				},
			},
		});
	}
}
