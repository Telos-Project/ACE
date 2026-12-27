// Babylon: a game that plays in a browser. The build is the source files copied to the target beside the repository's index.html, which
// loads the Babylon.js engine and the ACE scripts from CDNs and plays game.json. No engine is installed and nothing is compiled.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inside } from "../shared/source.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const bundled = path.resolve(here, "..", "..", "assets", "babylon-index.html");
const REPO = "Telos-Project/ACE";

export const summary = "a web game: your files beside the repository's index.html";
export const flags = { ref: "value", port: "value", seconds: "value" };
export const usage = [
	"-ref <tag|branch>  the repository revision to take index.html (and the scripts it loads) from (default: main)",
	"-run options: -port <n> (default 8080), -seconds <n>; serves TARGET until stopped",
	"TARGET gets your files, a game.json, and index.html",
];

export function preflight() { return []; }

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml", ".webp": "image/webp", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm", ".hdr": "application/octet-stream", ".env": "application/octet-stream", ".wasm": "application/wasm" };

async function indexHtml(ref) {
	const url = `https://raw.githubusercontent.com/${REPO}/${ref}/Code/Utilities/Static/Engines/Babylon/index.html`;
	let html = null;
	try {
		const r = await fetch(url, { headers: { "User-Agent": "ACE-adapter-deps/1.0" }, signal: AbortSignal.timeout(15000) });
		if (!r.ok) throw new Error("HTTP " + r.status);
		html = await r.text();
		console.log("index.html from " + url);
	} catch (e) {
		console.log("could not fetch index.html (" + e.message + "); using the copy bundled with telos-ace");
		html = fs.readFileSync(bundled, "utf8");
	}
	if (ref !== "main") html = html.split(`gh/${REPO}/`).join(`gh/${REPO}@${ref}/`);
	return html;
}

export async function build({ source, target, options }) {
	const ref = options.ref || "main";
	if (inside(source.root, target) && path.resolve(source.root) === path.resolve(target)) throw new Error("the target is the source folder; choose another");
	fs.mkdirSync(target, { recursive: true });
	fs.cpSync(source.root, target, { recursive: true, force: true, filter: p => !/(^|[\\/])(node_modules|\.git)$/.test(p) && !(inside(source.root, target) && path.resolve(p) === path.resolve(target)) });
	if (path.basename(source.doc) !== "game.json") fs.copyFileSync(source.doc, path.join(target, "game.json"));
	if (fs.existsSync(path.join(source.root, "index.html"))) console.log("note: the source has its own index.html; it is replaced by the repository's");
	fs.writeFileSync(path.join(target, "index.html"), await indexHtml(ref));
	console.log("built " + path.join(target, "index.html"));
}

export async function run({ target, options }) {
	if (!fs.existsSync(path.join(target, "index.html"))) throw new Error("nothing built here yet: " + path.join(target, "index.html"));
	const root = path.resolve(target), port = +(options.port || 8080);
	const server = http.createServer((req, res) => {
		let p = path.join(root, decodeURIComponent(req.url.split("?")[0]));
		if (!inside(root, p)) { res.writeHead(403).end(); return; }
		if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
		if (!fs.existsSync(p)) { res.writeHead(404).end("not found"); return; }
		res.writeHead(200, { "Content-Type": MIME[path.extname(p).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
		fs.createReadStream(p).pipe(res);
	});
	await new Promise((ok, bad) => { server.once("error", bad); server.listen(port, "127.0.0.1", ok); });
	console.log("serving " + root + " at http://127.0.0.1:" + port + "/  (Ctrl+C to stop)");
	const seconds = +(options.seconds || 0);
	await new Promise(r => { if (seconds) setTimeout(r, seconds * 1000); process.once("SIGINT", r); });
	server.close();
}
