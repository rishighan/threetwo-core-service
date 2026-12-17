/*
 * MIT License
 *
 * Copyright (c) 2021 Rishi Ghan
 *
 The MIT License (MIT)

Copyright (c) 2021 Rishi Ghan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
 */

import xml2js from "xml2js";
import { promises as fs } from "fs";
import path from "path";

export const convertXMLToJSON = (xmlPayload) => {
	const parser = new xml2js.Parser({
		mergeAttrs: true,
		trim: true,
		normalizeTags: true,
	});
	
	return parser
		.parseStringPromise(xmlPayload)
		.then((result) => {
			return result;
		})
		.catch((error) => {
			console.log(error);
		});
};

/**
 * Reads and parses a ComicInfo.xml file and returns its `comicinfo` root.
 * Rejects (never hangs) when the file cannot be read or parsed.
 */
export const readComicInfoXML = async (filePath: string) => {
	const json = await convertXMLToJSON(await fs.readFile(filePath, "utf8"));
	if (!json) throw new Error(`Could not parse ${path.basename(filePath)}`);
	return json.comicinfo;
};
