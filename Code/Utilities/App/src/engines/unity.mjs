// Unity: makes a Unity project from an ACE game, builds a Windows player from it without opening the editor, and runs it.
// A game folder holds game.json and the files it names (assets/...). Nothing here needs a graphical session: Unity is run with -batchmode -nographics.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDeps, dllNames } from "./unity-deps.mjs";
import { fetchRemote } from "../shared/remote.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
export const runtime = path.resolve(here, "..", "..", "runtime", "unity");

export const summary = "a Unity project, and a Windows player built from it";
export const flags = { editor: "value", drive: "value", seconds: "value", headless: "switch", keep: "switch", fresh: "switch" };
export const usage = [
	"-editor <Unity.exe>   the editor to build with (default: the newest Unity 6 under the Unity Hub, or $UNITY_EDITOR)",
	"-run options: -headless (no window; stops after 120 seconds unless -seconds says otherwise), -seconds <n> (0: no limit), -keep (a headless run starts clean unless this is given; a run with a window always keeps saved data), -fresh (start clean even with a window), -drive <drive.json>",
	"TARGET gets project/ (the Unity project) and player/ace.exe",
];

export function findEditor(given) {
	if (given) return given;
	if (process.env.UNITY_EDITOR) return process.env.UNITY_EDITOR;
	const hub = "C:/Program Files/Unity/Hub/Editor";
	if (fs.existsSync(hub)) {
		const v = fs.readdirSync(hub).filter(n => /^6000\./.test(n) && fs.existsSync(path.join(hub, n, "Editor", "Unity.exe"))).sort().reverse();
		if (v.length) return path.join(hub, v[0], "Editor", "Unity.exe");
	}
	return null;
}

export function preflight(ctx) {
	const problems = [];
	if (process.platform !== "win32") problems.push("Unity builds are Windows only (the player is a Windows exe).");
	if (!ctx.run || ctx.edit) { const e = findEditor(ctx.options.editor); if (!e || !fs.existsSync(e)) problems.push("Unity editor not found" + (e ? ": " + e : "") + ". Install Unity 6, or pass -editor <Unity.exe>."); }
	return problems;
}

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: true });

export async function edit({ target, options }) {
	const editor = findEditor(options.editor);
	const proj = path.join(target, "project");
	if (!fs.existsSync(path.join(proj, "Assets"))) throw new Error("nothing built here yet: " + proj);
	const p = spawn(editor, ["-projectPath", proj], { detached: true, stdio: "ignore" });
	p.on("error", e => console.error("could not start the Unity editor (" + editor + "): " + e.message));
	p.unref();
	console.log("opening " + proj + " in the Unity editor");
}

export async function build({ source, target, options }) {
	const plugins = await ensureDeps();
	const editor = findEditor(options.editor);
	const outDir = target, gameDir = source.root;
	const proj = path.join(outDir, "project");
	fs.mkdirSync(path.join(proj, "Assets"), { recursive: true });
	fs.mkdirSync(path.join(proj, "Packages"), { recursive: true });
	fs.mkdirSync(path.join(proj, "ProjectSettings"), { recursive: true });
	const mods = ["physics", "audio", "video", "terrain", "terrainphysics", "particlesystem", "screencapture", "unitywebrequest", "unitywebrequestaudio", "unitywebrequesttexture", "imageconversion", "jsonserialize", "imgui", "ui", "animation", "assetbundle", "ai"];
	const deps = {}; for (const m of mods) deps["com.unity.modules." + m] = "1.0.0";
	deps["com.unity.cloud.gltfast"] = "6.0.0";
	fs.writeFileSync(path.join(proj, "Packages", "manifest.json"), JSON.stringify({ dependencies: deps }, null, "\t"));
	fs.rmSync(path.join(proj, "ProjectSettings", "GraphicsSettings.asset"), { force: true });
	fs.rmSync(path.join(proj, "Assets", "Ace"), { recursive: true, force: true });
	copy(runtime, path.join(proj, "Assets", "Ace"));
	fs.rmSync(path.join(proj, "Assets", "Ace", "package.json"), { force: true });
	fs.mkdirSync(path.join(proj, "Assets", "Ace", "Runtime", "Plugins"), { recursive: true });
	for (const d of dllNames) fs.copyFileSync(path.join(plugins, d), path.join(proj, "Assets", "Ace", "Runtime", "Plugins", d));
	const sa = path.join(proj, "Assets", "StreamingAssets", "ace");
	fs.rmSync(sa, { recursive: true, force: true });
	fs.mkdirSync(sa, { recursive: true });
	copy(source.doc, path.join(sa, "game.json"));
	if (fs.existsSync(path.join(gameDir, "assets"))) copy(path.join(gameDir, "assets"), path.join(sa, "assets"));
	await fetchRemote(sa);
	const exe = path.join(outDir, "player", "ace.exe");
	fs.rmSync(path.join(outDir, "player"), { recursive: true, force: true });
	const log = path.join(outDir, "build.log");
	console.log("building with Unity (headless) ...");
	const r = spawnSync(editor, ["-batchmode", "-nographics", "-quit", "-projectPath", proj, "-executeMethod", "Ace.Editor.AceBuild.Windows", "-aceOut", exe, "-logFile", log], { stdio: "inherit" });
	const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
	const errs = text.split(/\r?\n/).filter(l => /error CS\d+|\[ace\] build/.test(l));
	console.log(errs.slice(0, 40).join("\n"));
	if (r.status !== 0 || !fs.existsSync(exe)) throw new Error("build failed (exit " + r.status + "); see " + log);
	console.log("built " + exe);
}

export async function run({ target, options }) {
	const outDir = target;
	const exe = path.join(outDir, "player", "ace.exe");
	if (!fs.existsSync(exe)) throw new Error("nothing built here yet: " + exe);
	const log = path.join(outDir, "run.log");
	const store = path.join(outDir, "storage");
	if (options.fresh || (options.headless && !options.keep)) fs.rmSync(store, { recursive: true, force: true });
	const a = ["-ace-storage", store, ...(options.headless ? ["-batchmode", "-nographics"] : ["-screen-width", "1280", "-screen-height", "720", "-screen-fullscreen", "0"]), "-logFile", log];
	if (options.drive) a.push("-ace-drive", path.resolve(options.drive));
	const seconds = +(options.seconds || (options.headless ? 120 : 0));
	const p = spawn(exe, a, { stdio: "ignore" });
	const t = seconds ? setTimeout(() => { console.log("timed out; stopping the player I started"); p.kill(); }, seconds * 1000) : null;
	await new Promise(r => p.on("exit", r));
	if (t) clearTimeout(t);
	console.log("player exited; log " + log);
}
