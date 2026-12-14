import type { ISettingDef } from "threetwo-ui-typings";

const G = "Library";
const RO = { apply: "restart", readOnly: true } as const;

export const libraryDefs: ISettingDef[] = [
	{
		key: "library.comicsDirectory",
		group: G,
		label: "Comics directory",
		help: "Folder that holds the comic library. Set with COMICS_DIRECTORY.",
		type: "path",
		env: "COMICS_DIRECTORY",
		...RO,
	},
	{
		key: "library.userdataDirectory",
		group: G,
		label: "User data directory",
		help: "Folder for covers, expanded archives and settings keys. Set with USERDATA_DIRECTORY.",
		type: "path",
		env: "USERDATA_DIRECTORY",
		...RO,
	},
	{
		key: "library.unrarBinPath",
		group: G,
		label: "unrar binary path",
		help: "Path to the unrar executable. Set with UNRAR_BIN_PATH.",
		type: "path",
		env: "UNRAR_BIN_PATH",
		...RO,
	},
	{
		key: "library.sevenzBinPath",
		group: G,
		label: "7-Zip binary path",
		help: "Path to the 7z executable. Set with SEVENZ_BINARY_PATH.",
		type: "path",
		env: "SEVENZ_BINARY_PATH",
		...RO,
	},
	{
		key: "library.watcher.forcePolling",
		group: G,
		label: "Force polling file watcher",
		help: "Use polling instead of native file events. Needed for Docker and network mounts. Set with USE_POLLING.",
		type: "boolean",
		default: false,
		env: "USE_POLLING",
		...RO,
	},
];
