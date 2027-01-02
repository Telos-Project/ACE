// SOURCE is the main file (any name: game.json is the usual one), or a folder that holds a game.json, or the web address of a main file: that is fetched into a folder of its own
// (in the cache) and built from there. A game built from an address is taken to name its resources by address too, since nothing
// else of it comes with it; the exporters fetch those as they do for any game.
// Only a folder has to be named by what is in it, so it must hold game.json. The game's root is the folder (the file's own folder, for a file): the files
// the document names sit beside it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { cacheDir } from "./cache.mjs";

export async function resolveSource(source) {
	if (!source) throw new Error("no source given (the main file, a folder that holds a game.json, or the address of a main file)");
	if (/^https?:\/\//i.test(source)) {
		const res = await fetch(source, { redirect: "follow", headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
		if (!res.ok) throw new Error(source + ": HTTP " + res.status);
		const text = await res.text();
		try { JSON.parse(text); } catch (e) { throw new Error(source + " is not a JSON document"); }
		const root = cacheDir("source", crypto.createHash("sha256").update(source).digest("hex").slice(0, 16));
		const doc = path.join(root, "game.json");
		fs.writeFileSync(doc, text);
		return { root, doc, url: source };
	}
	const p = path.resolve(source);
	if (!fs.existsSync(p)) throw new Error("source not found: " + p);
	if (fs.statSync(p).isDirectory()) {
		const doc = path.join(p, "game.json");
		if (!fs.existsSync(doc)) throw new Error("no game.json in " + p + " (a folder needs one; or name the main file itself)");
		return { root: p, doc };
	}
	return { root: path.dirname(p), doc: p };
}

// The part of an exporter's work that is the same for all of them: the engine a document plays in must be there.
export function inside(parent, child) {
	const r = path.relative(parent, child);
	return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}
