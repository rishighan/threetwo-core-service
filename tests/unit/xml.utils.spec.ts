import fs from "fs";
import os from "os";
import path from "path";
import { readComicInfoXML } from "../../utils/xml.utils";

describe("readComicInfoXML", () => {
	let dir: string;
	const write = (name: string, body: string) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, body);
		return file;
	};

	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "comicinfo-"));
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("returns the parsed comicinfo root", async () => {
		const file = write("ok.xml", "<ComicInfo><Series>Saga</Series><Number>1</Number></ComicInfo>");
		await expect(readComicInfoXML(file)).resolves.toEqual({ series: ["Saga"], number: ["1"] });
	});

	it("rejects (does not hang) on malformed XML", async () => {
		const file = write("bad.xml", "<ComicInfo><Series>Saga</ComicInfo>");
		await expect(readComicInfoXML(file)).rejects.toThrow("Could not parse bad.xml");
	});

	it("rejects on an empty file", async () => {
		await expect(readComicInfoXML(write("empty.xml", ""))).rejects.toThrow("Could not parse");
	});

	it("rejects when the file is missing", async () => {
		await expect(readComicInfoXML(path.join(dir, "missing.xml"))).rejects.toThrow();
	});
});
