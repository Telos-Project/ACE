// Makes a Unity project from an ACE game folder, builds a Windows player from it without opening the editor, and runs it.
//   node export/aceUnity.mjs build <gameDir> <outDir> [--editor <Unity.exe>]
//   node export/aceUnity.mjs run   <outDir> [--drive <drive.json>] [--seconds n]
// A game folder holds game.json and the files it names (assets/...). Nothing here needs a graphical session: Unity is run with -batchmode -nographics.
import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDeps } from "./deps.mjs";
import { fetchRemote } from "./remote.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..", "package");
const args = process.argv.slice(2);
const cmd = args.shift();
const opt = (n, d) => { const i = args.indexOf(n); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const DEFAULT_EDITOR = "C:/Program Files/Unity/Hub/Editor/6000.7.1f1/Editor/Unity.exe";

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: true });

async function build() {
	await ensureDeps();
	const editor = opt("--editor", DEFAULT_EDITOR);
	const [gameDir, outDir] = args.map(a => path.resolve(a));
	if (!gameDir || !outDir) throw new Error("usage: build <gameDir> <outDir>");
	const proj = path.join(outDir, "project");
	fs.mkdirSync(path.join(proj, "Assets"), { recursive: true });
	fs.mkdirSync(path.join(proj, "Packages"), { recursive: true });
	fs.mkdirSync(path.join(proj, "ProjectSettings"), { recursive: true });
	const mods = ["physics", "audio", "video", "terrain", "terrainphysics", "particlesystem", "screencapture", "unitywebrequest", "unitywebrequestaudio", "unitywebrequesttexture", "imageconversion", "jsonserialize", "imgui", "ui", "animation", "assetbundle", "ai", "androidjni"].filter(m => !["androidjni"].includes(m));
	const deps = {}; for (const m of mods) deps["com.unity.modules." + m] = "1.0.0";
	deps["com.unity.cloud.gltfast"] = "6.0.0";
	fs.writeFileSync(path.join(proj, "Packages", "manifest.json"), JSON.stringify({ dependencies: deps }, null, "\t"));
	fs.rmSync(path.join(proj, "ProjectSettings", "GraphicsSettings.asset"), { force: true });
	fs.rmSync(path.join(proj, "Assets", "Ace"), { recursive: true, force: true });
	copy(pkg, path.join(proj, "Assets", "Ace"));
	fs.rmSync(path.join(proj, "Assets", "Ace", "package.json"), { force: true });
	const sa = path.join(proj, "Assets", "StreamingAssets", "ace");
	fs.rmSync(sa, { recursive: true, force: true });
	fs.mkdirSync(sa, { recursive: true });
	copy(path.join(gameDir, "game.json"), path.join(sa, "game.json"));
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
	if (r.status !== 0 || !fs.existsSync(exe)) { console.log("build failed (exit " + r.status + "); see " + log); process.exit(1); }
	console.log("built " + exe);
}

async function run() {
	const outDir = path.resolve(args.shift());
	const drive = opt("--drive", null);
	const seconds = +opt("--seconds", 120);
	const exe = path.join(outDir, "player", "ace.exe");
	const log = path.join(outDir, "run.log");
	const store = path.join(outDir, "storage");
	if (!args.includes("--keep")) fs.rmSync(store, { recursive: true, force: true });
	const windowed = args.includes("--windowed");
	const a = ["-ace-storage", store, ...(windowed ? ["-screen-width", "1280", "-screen-height", "720", "-screen-fullscreen", "0"] : ["-batchmode", "-nographics"]), "-logFile", log];
	if (drive) a.push("-ace-drive", path.resolve(drive));
	const p = spawn(exe, a, { stdio: "ignore" });
	const t = setTimeout(() => { console.log("timed out; stopping the player I started"); p.kill(); }, seconds * 1000);
	await new Promise(r => p.on("exit", r));
	clearTimeout(t);
	console.log("player exited; log " + log);
}

if (cmd === "build") await build(); else if (cmd === "run") await run(); else console.log("build | run");
