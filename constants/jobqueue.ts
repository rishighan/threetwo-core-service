/** Queue job names `jobqueue.enqueue` accepts; anything else is rejected. */
export const ENQUEUE_PARAMS = {
	action: { type: "enum", values: ["enqueue.async", "uncompressFullArchive.async"] },
};
