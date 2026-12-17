/** The part of the AirDC++ socket that search forwarding uses. */
export interface SearchSocket {
	addListener(group: string, event: string, cb: (data: any) => unknown, id?: string | number): Promise<unknown>;
	get(path: string): Promise<any>;
}

/** How long to wait after the hub searches are sent before asking AirDC++ for the result count. */
export const SEARCHES_SENT_DELAY_MS = 5000;

/**
 * Forward one AirDC++ search instance's events to Socket.IO. Every event carries
 * `searchInstanceId`, so a listener can tie each result to the search that produced it.
 * The AirDC++ data is passed through unchanged (searchResultAdded/Updated keep `result`).
 */
export const forwardSearchEvents = async (
	adc: SearchSocket,
	searchInstanceId: string | number,
	emit: (event: string, data: object) => unknown,
	sleep: (ms: number) => Promise<unknown>
) => {
	const tag = (data: object) => ({ ...data, searchInstanceId });
	await adc.addListener("search", "search_result_added", (d) => emit("searchResultAdded", tag(d)), searchInstanceId);
	await adc.addListener("search", "search_result_updated", (d) => emit("searchResultUpdated", tag(d)), searchInstanceId);
	await adc.addListener(
		"search",
		"search_hub_searches_sent",
		async (searchInfo) => {
			await sleep(SEARCHES_SENT_DELAY_MS);
			const current = await adc.get(`search/${searchInstanceId}`);
			emit("searchesSent", { searchInfo, searchInstanceId });
			if (current?.result_count === 0) {
				emit("searchComplete", { message: "No more search results.", searchInstanceId });
			}
		},
		searchInstanceId
	);
};
