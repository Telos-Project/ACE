// Unreal: makes an Unreal project from an ACE game, builds it without opening the editor, and runs it.
// The project is a code project with the AceLiberty plugin. The editor target is built with UnrealBuildTool (Build.bat); the game is then run
// uncooked (UnrealEditor.exe -game), with -nullrhi when there is no window wanted. Nothing here opens the editor's own interface.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDeps, ensureGltf } from "./unreal-deps.mjs";
import { findFfmpeg } from "../shared/ffmpeg.mjs";
import { fetchRemote } from "../shared/remote.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = path.resolve(here, "..", "..", "runtime", "unreal", "AceLiberty");

export const summary = "an Unreal Engine 5 code project (with the AceLiberty plugin), built, and runnable";
export const flags = { "engine-path": "value", drive: "value", seconds: "value", headless: "switch", keep: "switch", fresh: "switch" };
export const usage = [
	"-engine-path <UE root>   the Unreal Engine folder (default: the newest UE_5.* found, or $UE_ROOT)",
	"-run options: -headless (no window; stops after 180 seconds unless -seconds says otherwise), -seconds <n> (0: no limit), -keep (a headless run starts clean unless this is given; a run with a window always keeps saved data), -fresh (start clean even with a window), -drive <drive.json>",
	"TARGET gets project/ (the Unreal project) and game/ (game.json and its files)",
];

export function findEngine(given) {
	if (given) return given;
	if (process.env.UE_ROOT) return process.env.UE_ROOT;
	for (const base of [path.join(os.homedir(), "Epic Games"), "C:/Program Files/Epic Games"]) {
		if (!fs.existsSync(base)) continue;
		const v = fs.readdirSync(base).filter(n => /^UE_5\./.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		if (v.length) return path.join(base, v[0]);
	}
	return null;
}

export function preflight(ctx) {
	const problems = [];
	if (process.platform !== "win32") problems.push("Unreal builds are Windows only.");
	const e = findEngine(ctx.options["engine-path"]);
	if (!e || !fs.existsSync(e)) problems.push("Unreal Engine not found" + (e ? ": " + e : "") + ". Install UE 5, or pass -engine-path <UE root>.");
	if (!ctx.run && !ctx.edit && process.platform === "win32" && !fs.existsSync("C:/Program Files (x86)/Microsoft Visual Studio/2022")) problems.push("Visual Studio 2022 Build Tools (C++ toolchain) were not found; Unreal needs them to build.");
	return problems;
}

// A WAV is written beside each other audio file, and an MP4 beside each WebM; the runtime takes the converted file when it is there (AceSubsystem::Resolve).
function convertMedia(game) {
	const want = [];
	const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(mp3|ogg|oga|flac|aac|m4a|webm|ogv)$/i.test(e.name)) want.push(p); } };
	if (fs.existsSync(path.join(game, "assets"))) walk(path.join(game, "assets"));
	if (!want.length) return;
	const ff = findFfmpeg();
	if (!ff) { console.log("no ffmpeg: audio and video that are not WAV are left as they are"); return; }
	for (const p of want) {
		const video = /\.(webm|ogv)$/i.test(p), out = p.replace(/\.[^.]+$/, video ? ".mp4" : ".wav");
		if (fs.existsSync(out)) continue;
		const a = video ? ["-y", "-i", p, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", out] : ["-y", "-i", p, "-ar", "44100", "-c:a", "pcm_s16le", out];
		const r = spawnSync(ff, a, { encoding: "utf8" });
		console.log((r.status === 0 ? "converted " : "could not convert ") + path.basename(p) + " -> " + path.basename(out));
	}
}
const copy = (a, b) => fs.cpSync(a, b, { recursive: true, force: true });
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

export async function build({ source, target, options }) {
	const quickjs = await ensureDeps();
	const gltf = await ensureGltf();
	const engine = findEngine(options["engine-path"]);
	const gameDir = source.root, outDir = target;
	const proj = path.join(outDir, "project");
	const name = "AceDemo";
	w(path.join(proj, name + ".uproject"), JSON.stringify({
		FileVersion: 3, EngineAssociation: "", Category: "", Description: "",
		Modules: [{ Name: name, Type: "Runtime", LoadingPhase: "Default" }],
		Plugins: [{ Name: "AceLiberty", Enabled: true }, { Name: "glTFRuntime", Enabled: true }, { Name: "ProceduralMeshComponent", Enabled: true }, { Name: "WmfMedia", Enabled: true }]
	}, null, "\t"));
	const targetRules = (t, type) => `using UnrealBuildTool;\nusing System.Collections.Generic;\npublic class ${t} : TargetRules\n{\n\tpublic ${t}(TargetInfo Target) : base(Target)\n\t{\n\t\tType = TargetType.${type};\n\t\tDefaultBuildSettings = BuildSettingsVersion.Latest;\n\t\tIncludeOrderVersion = EngineIncludeOrderVersion.Latest;\n\t\tExtraModuleNames.Add("${name}");\n\t}\n}\n`;
	w(path.join(proj, "Source", name + ".Target.cs"), targetRules(name + "Target", "Game").replace(`class ${name}Target`, `class ${name}Target`));
	w(path.join(proj, "Source", name + "Editor.Target.cs"), targetRules(name + "EditorTarget", "Editor"));
	w(path.join(proj, "Source", name, name + ".Build.cs"), `using UnrealBuildTool;\npublic class ${name} : ModuleRules\n{\n\tpublic ${name}(ReadOnlyTargetRules Target) : base(Target)\n\t{\n\t\tPCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;\n\t\tPublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });\n\t}\n}\n`);
	w(path.join(proj, "Source", name, name + ".cpp"), `#include "Modules/ModuleManager.h"\nIMPLEMENT_PRIMARY_GAME_MODULE(FDefaultGameModuleImpl, ${name}, "${name}");\n`);
	w(path.join(proj, "Config", "DefaultEngine.ini"), "[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=/Engine/Maps/Entry.Entry\nEditorStartupMap=/Engine/Maps/Entry.Entry\n\n[/Script/Engine.RendererSettings]\nr.DefaultFeature.AutoExposure=False\nr.DefaultFeature.MotionBlur=False\nr.Shadow.Virtual.Enable=0\nr.DynamicGlobalIlluminationMethod=0\nr.ReflectionMethod=2\nr.Lumen.Reflections.Allow=0\nr.AntiAliasingMethod=1\n\n[/Script/Engine.Engine]\n+ActiveGameNameRedirects=(OldGameName=\"TP_Blank\",NewGameName=\"/Script/AceDemo\")\n");
	w(path.join(proj, "Config", "DefaultGame.ini"), "[/Script/EngineSettings.GeneralProjectSettings]\nProjectID=0A1C6E5B4B7B4D9A9D3E5F21AC3E0001\n");
	fs.rmSync(path.join(proj, "Plugins", "AceLiberty"), { recursive: true, force: true });
	fs.cpSync(plugin, path.join(proj, "Plugins", "AceLiberty"), { recursive: true, force: true });
	fs.cpSync(quickjs, path.join(proj, "Plugins", "AceLiberty", "Source", "ThirdParty", "quickjs"), { recursive: true, force: true });
	fs.rmSync(path.join(proj, "Plugins", "glTFRuntime"), { recursive: true, force: true });
	copy(gltf, path.join(proj, "Plugins", "glTFRuntime"));
	const game = path.join(outDir, "game");
	fs.rmSync(game, { recursive: true, force: true });
	fs.mkdirSync(game, { recursive: true });
	copy(source.doc, path.join(game, "game.json"));
	if (fs.existsSync(path.join(gameDir, "assets"))) copy(path.join(gameDir, "assets"), path.join(game, "assets"));
	await fetchRemote(game);
	convertMedia(game);
	const log = path.join(outDir, "build.log");
	console.log("building with UnrealBuildTool ...");
	const bat = path.join(engine, "Engine", "Build", "BatchFiles", "Build.bat");
	const line = '""' + bat.replace(/\//g, "\\") + '" ' + [name + "Editor", "Win64", "Development", '"-Project=' + path.join(proj, name + ".uproject") + '"', "-WaitMutex", "-NoHotReload", "-NoMutex"].join(" ") + '"';
	const r = spawnSync("cmd.exe", ["/d", "/s", "/c", line], { encoding: "utf8", maxBuffer: 1 << 28, windowsVerbatimArguments: true });
	const text = (r.stdout || "") + (r.stderr || "");
	fs.writeFileSync(log, text);
	const errs = text.split(/\r?\n/).filter(l => /error C\d+|error LNK|error :|fatal error|Result: Failed|Total execution time/i.test(l));
	console.log(errs.slice(0, 40).join("\n"));
	if (r.status !== 0) throw new Error("build failed (exit " + r.status + "); see " + log);
	console.log("built " + path.join(proj, name + ".uproject"));
}

export async function edit({ target, options }) {
	const engine = findEngine(options["engine-path"]);
	const proj = path.join(target, "project", "AceDemo.uproject");
	if (!fs.existsSync(proj)) throw new Error("nothing built here yet: " + proj);
	const exe = path.join(engine, "Engine", "Binaries", "Win64", "UnrealEditor.exe");
	const p = spawn(exe, [proj], { detached: true, stdio: "ignore" });
	p.on("error", e => console.error("could not start the Unreal editor (" + exe + "): " + e.message));
	p.unref();
	console.log("opening " + proj + " in the Unreal editor (Play finds the game beside the project)");
}

export async function run({ target, options }) {
	const engine = findEngine(options["engine-path"]);
	const outDir = target;
	const drive = options.drive || null;
	const windowed = !options.headless;
	const seconds = +(options.seconds || (windowed ? 0 : 180));
	const keep = !!options.keep;
	const proj = path.join(outDir, "project", "AceDemo.uproject");
	if (!fs.existsSync(proj)) throw new Error("nothing built here yet: " + proj);
	const store = path.join(outDir, "storage");
	if (options.fresh || (!windowed && !keep)) fs.rmSync(store, { recursive: true, force: true });
	const log = path.join(outDir, "run.log");
	const a = [proj, "-game", "-ace-game=" + path.join(outDir, "game", "game.json"), "-ace-storage=" + store, "-log", "-abslog=" + log, "-unattended", "-nosplash", "-NoVerifyGC",
		...(windowed ? ["-windowed", "-resx=1280", "-resy=720"] : ["-nullrhi", "-nosound"])];
	if (drive) a.push("-ace-drive=" + path.resolve(drive));
	if (process.env.ACE_UE_ARGS) a.push(...process.env.ACE_UE_ARGS.split(" "));
	const exe = path.join(engine, "Engine", "Binaries", "Win64", windowed ? "UnrealEditor.exe" : "UnrealEditor-Cmd.exe");
	const p = spawn(exe, a, { stdio: "ignore" });
	const t = seconds ? setTimeout(() => { console.log("timed out; stopping the process I started"); p.kill(); }, seconds * 1000) : null;
	await new Promise(r => p.on("exit", r));
	if (t) clearTimeout(t);
	console.log("exited; log " + log);
}

