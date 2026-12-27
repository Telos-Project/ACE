// A per-user folder for what the exporters download (QuickJS, glTFRuntime, NuGet libraries, ffmpeg), so the package's own folder
// (which `npx` keeps read-only and may throw away) is never written to.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function cacheDir(...parts) {
	const base = process.env.TELOS_ACE_CACHE
		|| (process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "telos-ace")
			: path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "telos-ace"));
	const dir = path.join(base, ...parts);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

export async function download(url, to) {
	const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
	if (!res.ok) throw new Error(url + ": HTTP " + res.status);
	fs.writeFileSync(to, Buffer.from(await res.arrayBuffer()));
}

export const tarTool = () => process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";

export function unpack(archive, into) {
	const x = spawnSync(tarTool(), ["-xf", path.basename(archive)], { cwd: path.dirname(archive), encoding: "utf8" });
	if (x.status !== 0) throw new Error("could not unpack " + path.basename(archive) + ": " + x.stderr);
}
