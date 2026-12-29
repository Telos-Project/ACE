// Roblox: turns an ACE document into a Rojo project that plays it in Roblox Studio (the exporter is roblox.cjs). Running serves it with Rojo.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
const exporter = createRequire(import.meta.url)("./roblox.cjs");

export const summary = "a Rojo project for Roblox Studio";
export const flags = { name: "value", assets: "value", timeout: "value", trace: "value", rojo: "value" };
export const usage = [
	"-name <title>      the project name (default: the document's)",
	"-assets <mode>     manifest (default): fetch every asset locally in a layout Tarmac can upload; live: fetch nothing",
	"-timeout <ms>      per-asset download timeout (default 30000)",
	"-run options: -rojo <rojo executable> (default: rojo on the path); serves the project for the Rojo plugin in Studio",
];

export function preflight(ctx) {
	const a = ctx.options.assets;
	return a && a !== "manifest" && a !== "live" ? ['-assets must be "manifest" or "live", got: ' + a] : [];
}

export async function build({ source, target, options, log }) {
	await exporter.build({
		document: source.doc, output: target, name: options.name || null,
		assets: options.assets || "manifest", force: !!options.force, timeout: options.timeout ? Number(options.timeout) : 30000,
		trace: options.trace || null
	}, log);
}

export async function edit({ target, options }) {
	if (!fs.existsSync(path.join(target, "default.project.json"))) throw new Error("nothing built here yet: " + path.join(target, "default.project.json"));
	const place = path.join(target, "game.rbxlx");
	const r = spawnSync(options.rojo || "rojo", ["build", "-o", place], { cwd: target, stdio: "inherit" });
	if (r.error || r.status !== 0) throw new Error("could not build the place with Rojo" + (r.error ? ": " + r.error.message : "") + ". Pass -rojo <executable> if it is not on the path.");
	const p = process.platform === "win32" ? spawn("cmd", ["/c", "start", '""', place], { detached: true, stdio: "ignore" }) : spawn(process.platform === "darwin" ? "open" : "xdg-open", [place], { detached: true, stdio: "ignore" });
	p.on("error", e => console.error("could not open " + place + ": " + e.message));
	p.unref();
	console.log("opening " + place + " (a place file made from the Rojo project) in Roblox Studio");
}

export async function run({ target, options }) {
	if (!fs.existsSync(path.join(target, "default.project.json"))) throw new Error("nothing built here yet: " + path.join(target, "default.project.json"));
	const p = spawn(options.rojo || "rojo", ["serve"], { cwd: target, stdio: "inherit" });
	p.on("error", e => console.error("could not start Rojo: " + e.message));
	await new Promise(r => p.on("exit", r));
}
