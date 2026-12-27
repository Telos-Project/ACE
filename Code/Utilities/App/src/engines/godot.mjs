// Godot: turns an ACE document into a Godot 4 project that plays it (the exporter is godot.cjs), and runs the project with a Godot install.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync, spawn } from "node:child_process";
import { findFfmpeg } from "../shared/ffmpeg.mjs";
const exporter = createRequire(import.meta.url)("./godot.cjs");

export const summary = "a Godot 4 project that plays the game";
export const flags = { name: "value", "no-assets": "switch", root: "value", "keep-js": "switch", timeout: "value", godot: "value", headless: "switch", seconds: "value" };
export const usage = [
	"-name <title>      the project name (default: the document's)",
	"-no-assets         do not fetch assets; locations are left as they are",
	"-root <dir>        read the game's own files from here instead of copying them",
	"-keep-js           leave JavaScript scripts as they are (they will not run without a bridge)",
	"-timeout <ms>      per-asset download timeout (default 30000)",
	"-run options: -godot <godot executable> (default: $GODOT, or godot on the path), -headless, -seconds <n>",
	"TARGET is the Godot project folder itself (open it in Godot 4.3 or later)",
];

export function preflight() { return []; }

export async function build({ source, target, options, log }) {
	await exporter.build({
		document: source.doc, output: target, name: options.name || null,
		assets: !options["no-assets"], force: !!options.force, timeout: options.timeout ? Number(options.timeout) : 30000,
		translate: !options["keep-js"], root: options.root, findFfmpeg
	}, log);
}

const godotExe = options => options.godot || process.env.GODOT || "godot";

export async function run({ target, options }) {
	const exe = godotExe(options);
	if (!fs.existsSync(path.join(target, "project.godot"))) throw new Error("nothing built here yet: " + path.join(target, "project.godot"));
	if (!fs.existsSync(path.join(target, ".godot"))) {
		console.log("importing the project ...");
		const r = spawnSync(exe, ["--headless", "--path", target, "--import"], { stdio: "ignore" });
		if (r.error) throw new Error("could not start Godot (" + exe + "): " + r.error.message + ". Pass -godot <executable> or set $GODOT.");
	}
	const p = spawn(exe, [...(options.headless ? ["--headless"] : []), "--path", target], { stdio: "inherit" });
	p.on("error", e => console.error("could not start Godot (" + exe + "): " + e.message));
	const seconds = +(options.seconds || 0);
	const t = seconds ? setTimeout(() => { console.log("timed out; stopping the process I started"); p.kill(); }, seconds * 1000) : null;
	await new Promise(r => p.on("exit", r));
	if (t) clearTimeout(t);
}
