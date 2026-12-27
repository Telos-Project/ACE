// ffmpeg is needed only by a game that has audio or video to convert. A system `ffmpeg` is tried first; only if it will not do is
// `ffmpeg-static` (a binary download) installed into the per-user cache.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { cacheDir } from "./cache.mjs";

// The first ffmpeg for which `accept(path)` is true (default: it runs), or null.
export function findFfmpeg(accept) {
	const ok = accept || (f => spawnSync(f, ["-version"], { encoding: "utf8" }).status === 0);
	if (ok("ffmpeg")) return "ffmpeg";
	const root = cacheDir("ffmpeg");
	const find = () => { try { return createRequire(path.join(root, "x.js"))("ffmpeg-static"); } catch (e) { return null; } };
	let f = find();
	if (!f) {
		console.log("fetching ffmpeg-static (npm install) ...");
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "telos-ace-ffmpeg", private: true, dependencies: { "ffmpeg-static": "^5.3.0" } }));
		spawnSync("npm", ["install", "--no-audit", "--no-fund", "--no-package-lock"], { cwd: root, stdio: "inherit", shell: true });
		f = find();
	}
	return f && ok(f) ? f : null;
}
