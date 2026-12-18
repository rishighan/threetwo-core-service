/**
 * Downloads across clients (qBittorrent via acquisition, AirDC++ queue bundles via the socket
 * service), mapped to one row shape and joined to the want that started them
 * (wanted.download{kind,id}). Pure except listDownloads/controlDownload, which take the broker
 * and the Comic model as arguments so tests can stub them.
 */
import { WANT_KINDS } from "./wanted.utils";

export type DownloadStatus = "QUEUED" | "DOWNLOADING" | "PAUSED" | "COMPLETED" | "FAILED" | "UNKNOWN";
export type DownloadClient = "TORRENT" | "DCPP";
export type DownloadAction = "PAUSE" | "RESUME" | "DELETE";

export interface Download {
	id: string;
	client: DownloadClient;
	name: string;
	status: DownloadStatus;
	progress: number;
	size: number | null;
	downloaded: number | null;
	speed: number | null;
	eta: number | null;
	comicId: string | null;
	comicTitle: string | null;
	kind: string | null;
	source: string | null;
	canPause: boolean;
	canResume: boolean;
	canDelete: boolean;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => (num(v) == null ? null : Math.round(v as number));
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Pause/resume are offered only where they change something; every download can be deleted. */
const flags = (status: DownloadStatus) => ({
	canPause: status === "QUEUED" || status === "DOWNLOADING",
	canResume: status === "PAUSED",
	canDelete: true,
});

const unjoined = { comicId: null, comicTitle: null, kind: null, source: null };

const TORRENT_STATES: Record<string, DownloadStatus> = {
	queued: "QUEUED",
	downloading: "DOWNLOADING",
	paused: "PAUSED",
	completed: "COMPLETED",
	failed: "FAILED",
};

/** A row of qbittorrent.listDownloads (state already mapped by acquisition) -> Download. */
export const fromTorrent = (t: any): Download => {
	const status = TORRENT_STATES[t?.state] ?? "UNKNOWN";
	const hash = String(t?.hash ?? "").toLowerCase();
	return {
		id: `torrent:${hash}`,
		client: "TORRENT",
		name: String(t?.name ?? hash),
		status,
		progress: clamp01(num(t?.progress) ?? 0),
		size: num(t?.size),
		downloaded: num(t?.downloaded),
		speed: num(t?.speed),
		eta: int(t?.eta),
		...unjoined,
		...flags(status),
	};
};

/** AirDC++ priority ids that hold a bundle: PAUSED_FORCED (0) and PAUSED (1). */
export const DCPP_PAUSED_PRIORITIES = [0, 1];

/** An AirDC++ queue bundle's status: failed, then finished, then paused, then moving or waiting. */
export const bundleStatus = (b: any): DownloadStatus => {
	const s = b?.status ?? {};
	if (s.failed === true || s.id === "download_error" || s.id === "completion_validation_error") return "FAILED";
	if (s.downloaded === true || s.completed === true || ["downloaded", "completed", "shared"].includes(s.id)) return "COMPLETED";
	if (DCPP_PAUSED_PRIORITIES.includes(b?.priority?.id)) return "PAUSED";
	if (["new", "queued", "recheck"].includes(s.id)) return (num(b?.speed) ?? 0) > 0 ? "DOWNLOADING" : "QUEUED";
	if (s.id === "completion_validation_running") return "DOWNLOADING";
	return "UNKNOWN";
};

/** An AirDC++ queue bundle (GET queue/bundles/0/N) -> Download. */
export const fromBundle = (b: any): Download => {
	const status = bundleStatus(b);
	const size = num(b?.size);
	const downloaded = num(b?.downloaded_bytes);
	const eta = int(b?.seconds_left);
	return {
		id: `dcpp:${b?.id}`,
		client: "DCPP",
		name: String(b?.name ?? b?.id),
		status,
		progress: status === "COMPLETED" ? 1 : size > 0 && downloaded != null ? clamp01(downloaded / size) : 0,
		size,
		downloaded,
		speed: num(b?.speed),
		eta: eta != null && eta > 0 ? eta : null,
		...unjoined,
		...flags(status),
	};
};

/** The stored wanted.download key of a row: "torrent:<hash>" or "dc++:<bundleId>". */
const wantKey = (d: Download) => (d.client === "TORRENT" ? `torrent:${d.id.slice(8)}` : `dc++:${d.id.slice(5)}`);

/** The want's kind: its canonical format when that is one of the want kinds, else null. */
const wantKindOf = (doc: any): string | null => {
	const f = doc?.canonicalMetadata?.format?.value;
	return WANT_KINDS.includes(f) ? f : null;
};

/** Each row with the comic of the want whose wanted.download names it; rows with no want keep null comic fields. */
export const joinWants = (rows: Download[], docs: any[]): Download[] => {
	const byKey = new Map<string, any>();
	for (const doc of docs ?? []) {
		const d = doc?.wanted?.download;
		if (d?.kind && d?.id != null) byKey.set(`${d.kind}:${d.kind === "torrent" ? String(d.id).toLowerCase() : d.id}`, doc);
	}
	return rows.map((r) => {
		const doc = byKey.get(wantKey(r));
		if (!doc) return r;
		return {
			...r,
			comicId: String(doc._id),
			comicTitle: doc.canonicalMetadata?.title?.value ?? doc.wanted?.volume?.name ?? null,
			kind: wantKindOf(doc),
			source: doc.wanted?.source ?? null,
		};
	});
};

/** Mongo filter for the records any of these rows' downloads were recorded on. */
export const wantsFilter = (rows: Download[]) => ({
	"wanted.download.id": { $in: rows.map((r) => r.id.slice(r.id.indexOf(":") + 1)) },
});

const WANT_PROJECTION = { _id: 1, "wanted.source": 1, "wanted.volume.name": 1, "wanted.download": 1, "canonicalMetadata.title": 1, "canonicalMetadata.format": 1 };

/**
 * Every download of both clients, joined to its want. A client that cannot be reached is left
 * out with a warning naming only the client and the error code; the other's rows still return.
 */
export const listDownloads = async (
	broker: { call: (action: string, params?: any) => Promise<any>; logger?: { warn: (m: string) => void } },
	model: any
): Promise<Download[]> => {
	const [torrents, bundles] = await Promise.allSettled([
		broker.call("qbittorrent.listDownloads", {}),
		broker.call("socket.listBundles", {}),
	]);
	const rows: Download[] = [];
	for (const [label, result, map] of [
		["qBittorrent", torrents, fromTorrent],
		["AirDC++", bundles, fromBundle],
	] as const) {
		if (result.status === "fulfilled") rows.push(...(Array.isArray(result.value) ? result.value : []).map(map));
		else broker.logger?.warn(`Downloads: ${label} unavailable (${result.reason?.code ?? result.reason?.name ?? "error"})`);
	}
	if (rows.length === 0) return rows;
	const docs = await model.find(wantsFilter(rows), WANT_PROJECTION).lean();
	return joinWants(rows, docs);
};

const TORRENT_ID = /^torrent:([0-9a-f]{40}|[0-9a-f]{64})$/i;
const DCPP_ID = /^dcpp:(\d+)$/;
const ACTIONS: DownloadAction[] = ["PAUSE", "RESUME", "DELETE"];

/** The broker call a control request makes: qbittorrent.control or socket.controlBundle. Throws on a bad id or action. */
export const controlCall = (id: unknown, action: unknown, deleteFiles = false) => {
	if (!ACTIONS.includes(action as DownloadAction)) throw new Error("action must be one of " + ACTIONS.join("|"));
	const op = String(action).toLowerCase();
	const t = TORRENT_ID.exec(String(id));
	if (t) return { action: "qbittorrent.control", params: { hash: t[1].toLowerCase(), op, deleteFiles: !!deleteFiles } };
	const d = DCPP_ID.exec(String(id));
	if (d) return { action: "socket.controlBundle", params: { id: d[1], op, deleteFiles: !!deleteFiles } };
	throw new Error("id must be torrent:<40 or 64 hex hash> or dcpp:<bundle id>");
};

/**
 * Pause, resume or delete one download. True when the client accepted it. A client failure is
 * rethrown as a fixed message naming only the operation and the error code.
 */
export const controlDownload = async (
	broker: { call: (action: string, params?: any) => Promise<any> },
	id: unknown,
	action: unknown,
	deleteFiles = false
) => {
	const call = controlCall(id, action, deleteFiles);
	try {
		await broker.call(call.action, call.params);
	} catch (err) {
		throw new Error(`Could not ${call.params.op} the download (${err?.code ?? err?.name ?? "error"})`);
	}
	return true;
};

/** Most queue bundles socket.listBundles reads in one call. */
export const MAX_BUNDLES = 500;

/**
 * The AirDC++ request for a bundle op. Pause sets priority PAUSED_FORCED (0), so auto-priority
 * does not unpause it; resume sets DEFAULT (-1), back to auto; delete removes the bundle from
 * the queue and, with deleteFiles, its finished files too. Throws on a bad id or op.
 */
export const bundleRequest = (id: unknown, op: unknown, deleteFiles = false) => {
	if (!/^\d+$/.test(String(id))) throw new Error("bundle id must be a number");
	const url = `queue/bundles/${id}`;
	if (op === "pause") return { path: `${url}/priority`, body: { priority: 0 } };
	if (op === "resume") return { path: `${url}/priority`, body: { priority: -1 } };
	if (op === "delete") return { path: `${url}/remove`, body: { remove_finished: !!deleteFiles } };
	throw new Error("op must be one of pause|resume|delete");
};
