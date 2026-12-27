// SOURCE is a game.json, or a folder that holds one. The game's root is the folder (the file's own folder, for a file): the files
// the document names sit beside it.
import fs from "node:fs";
import path from "node:path";

export function resolveSource(source) {
	if (!source) throw new Error("no source given (a game.json or the folder that holds it)");
	const p = path.resolve(source);
	if (!fs.existsSync(p)) throw new Error("source not found: " + p);
	if (fs.statSync(p).isDirectory()) {
		const doc = path.join(p, "game.json");
		if (!fs.existsSync(doc)) throw new Error("no game.json in " + p);
		return { root: p, doc };
	}
	return { root: path.dirname(p), doc: p };
}

// The part of an exporter's work that is the same for all of them: the engine a document plays in must be there.
export function inside(parent, child) {
	const r = path.relative(parent, child);
	return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}
