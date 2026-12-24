// The places a document names on the web, fetched into the exported game, so that the engine reads files and never the network.
// Beside the game's own assets a `remote.json` is written, from each location to the file it was saved as. A location with no
// extension is the stem of a cube picture: its six faces (_px _py _pz _nx _ny _nz .jpg) are fetched and the stem maps to the stem of the saved six.
// (Unity's exporter carries a copy of this file: the two adapters are separate packages.)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const FACES = ["_px.jpg", "_py.jpg", "_pz.jpg", "_nx.jpg", "_ny.jpg", "_nz.jpg"];
const hasExt = u => /\.[A-Za-z0-9]{1,5}$/.test(u.split("?")[0].split("#")[0]);

async function get(url, to, hops = 5) {
	const r = await fetch(url, { redirect: "follow", headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
	if (!r.ok) throw new Error("HTTP " + r.status);
	fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
}

export function locationsIn(doc) {
	const found = new Set();
	(function walk(n) {
		if (typeof n === "string") { if (/^https?:\/\//.test(n)) found.add(n); }
		else if (Array.isArray(n)) n.forEach(walk);
		else if (n && typeof n === "object") Object.values(n).forEach(walk);
	})(doc);
	return [...found];
}

export async function fetchRemote(gameDir) {
	const file = path.join(gameDir, "game.json");
	const doc = JSON.parse(fs.readFileSync(file, "utf8"));
	// only what the document uses as a source: the strings under a `source` key, and a few the operators read by name
	const urls = new Set();
	(function walk(n, key) {
		if (typeof n === "string") { if (/^https?:\/\//.test(n) && key !== "content") urls.add(n); }
		else if (Array.isArray(n)) n.forEach(x => walk(x, key));
		else if (n && typeof n === "object") for (const k of Object.keys(n)) walk(n[k], k);
	})(doc);
	const dir = path.join(gameDir, "assets", "remote");
	const map = {};
	const used = new Set();
	for (const url of urls) {
		const clean = url.split("?")[0].split("#")[0];
		let base = path.basename(clean) || "file";
		const tag = crypto.createHash("md5").update(url).digest("hex").slice(0, 6);
		let name = base;
		if (used.has(name)) name = tag + "-" + base;
		used.add(name);
		fs.mkdirSync(dir, { recursive: true });
		try {
			if (hasExt(url)) {
				const to = path.join(dir, name);
				if (!fs.existsSync(to)) { console.log("  fetching " + url); await get(url, to); }
				map[url] = "assets/remote/" + name;
			} else {
				for (const f of FACES) { const to = path.join(dir, name + f); if (!fs.existsSync(to)) { console.log("  fetching " + url + f); await get(url + f, to); } }
				map[url] = "assets/remote/" + name;
			}
		} catch (e) { console.log("  could not fetch " + url + ": " + e.message); }
	}
	fs.mkdirSync(path.join(gameDir, "assets"), { recursive: true });
	fs.writeFileSync(path.join(gameDir, "assets", "remote.json"), JSON.stringify(map, null, "\t"));
	return map;
}
