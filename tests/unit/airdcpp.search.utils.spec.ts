import { forwardSearchEvents, SEARCHES_SENT_DELAY_MS } from "../../utils/airdcpp.search.utils";

/** Fake AirDC++ socket: records listeners so a test can fire AirDC++ events. */
const fakeSocket = (resultCount = 3) => {
	const listeners: Record<string, { cb: (d: any) => unknown; id?: string | number }> = {};
	return {
		listeners,
		addListener: jest.fn(async (_g: string, event: string, cb: (d: any) => unknown, id?: string | number) => {
			listeners[event] = { cb, id };
		}),
		get: jest.fn(async () => ({ result_count: resultCount })),
	};
};

describe("forwardSearchEvents", () => {
	const sleep = jest.fn(async () => undefined);

	it("listens on the given search instance only", async () => {
		const adc = fakeSocket();
		await forwardSearchEvents(adc, 42, jest.fn(), sleep);
		expect(Object.keys(adc.listeners).sort()).toEqual([
			"search_hub_searches_sent",
			"search_result_added",
			"search_result_updated",
		]);
		for (const l of Object.values(adc.listeners)) expect(l.id).toBe(42);
	});

	it("tags added and updated results with searchInstanceId, keeping the AirDC++ data", async () => {
		const adc = fakeSocket();
		const emit = jest.fn();
		await forwardSearchEvents(adc, 42, emit, sleep);
		const result = { id: "TTH1", name: "Batman 012 (2012).cbz", size: 4e7 };
		adc.listeners.search_result_added.cb({ result });
		adc.listeners.search_result_updated.cb({ result: { ...result, size: 5e7 } });
		expect(emit).toHaveBeenNthCalledWith(1, "searchResultAdded", { result, searchInstanceId: 42 });
		expect(emit).toHaveBeenNthCalledWith(2, "searchResultUpdated", {
			result: { ...result, size: 5e7 },
			searchInstanceId: 42,
		});
	});

	it("emits searchesSent after the delay, and searchComplete only when nothing was found", async () => {
		const found = fakeSocket(3);
		const emit = jest.fn();
		await forwardSearchEvents(found, 7, emit, sleep);
		await found.listeners.search_hub_searches_sent.cb({ sent: 2 });
		expect(sleep).toHaveBeenCalledWith(SEARCHES_SENT_DELAY_MS);
		expect(found.get).toHaveBeenCalledWith("search/7");
		expect(emit.mock.calls).toEqual([["searchesSent", { searchInfo: { sent: 2 }, searchInstanceId: 7 }]]);

		const empty = fakeSocket(0);
		const emit2 = jest.fn();
		await forwardSearchEvents(empty, 8, emit2, sleep);
		await empty.listeners.search_hub_searches_sent.cb({ sent: 2 });
		expect(emit2).toHaveBeenLastCalledWith("searchComplete", {
			message: "No more search results.",
			searchInstanceId: 8,
		});
	});
});
