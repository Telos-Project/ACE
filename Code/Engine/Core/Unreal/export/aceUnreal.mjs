// Makes an Unreal project from an ACE game folder, builds it without opening the editor, and runs it.
//   node export/aceUnreal.mjs build <gameDir> <outDir> [--engine <UE root>]
//   node export/aceUnreal.mjs run   <outDir> [--drive <drive.json>] [--windowed] [--seconds n] [--keep]
// The project is a code project with the AceLiberty plugin. The editor target is built with UnrealBuildTool (Build.bat); the game is then run
// uncooked (UnrealEditor.exe -game), with -nullrhi when there is no window wanted. Nothing here opens the editor's own interface.
import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureDeps, ensureGltf, ensureFfmpeg, gltfDir } from "./deps.mjs";
import { fetchRemote } from "./remote.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = path.resolve(here, "..", "plugin", "AceLiberty");
const args = process.argv.slice(2);
const cmd = args.shift();
const opt = (n, d) => { const i = args.indexOf(n); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = n => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const DEFAULT_ENGINE = "C:/Users/kaeon/Epic Games/UE_5.9";
// A WAV is written beside each other audio file, and an MP4 beside each WebM; the runtime takes the converted file when it is there (AceSubsystem::Resolve).
function convertMedia(game) {
	const want = [];
	const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(mp3|ogg|oga|flac|aac|m4a|webm|ogv)$/i.test(e.name)) want.push(p); } };
	if (fs.existsSync(path.join(game, "assets"))) walk(path.join(game, "assets"));
	if (!want.length) return;
	const ff = ensureFfmpeg();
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

async function build() {
	await ensureDeps();
	await ensureGltf();
	const engine = opt("--engine", DEFAULT_ENGINE);
	const [gameDir, outDir] = args.map(a => path.resolve(a));
	if (!gameDir || !outDir) throw new Error("usage: build <gameDir> <outDir>");
	const proj = path.join(outDir, "project");
	const name = "AceDemo";
	w(path.join(proj, name + ".uproject"), JSON.stringify({
		FileVersion: 3, EngineAssociation: "", Category: "", Description: "",
		Modules: [{ Name: name, Type: "Runtime", LoadingPhase: "Default" }],
		Plugins: [{ Name: "AceLiberty", Enabled: true }, { Name: "glTFRuntime", Enabled: true }, { Name: "ProceduralMeshComponent", Enabled: true }, { Name: "WmfMedia", Enabled: true }]
	}, null, "\t"));
	const target = (t, type) => `using UnrealBuildTool;\nusing System.Collections.Generic;\npublic class ${t} : TargetRules\n{\n\tpublic ${t}(TargetInfo Target) : base(Target)\n\t{\n\t\tType = TargetType.${type};\n\t\tDefaultBuildSettings = BuildSettingsVersion.Latest;\n\t\tIncludeOrderVersion = EngineIncludeOrderVersion.Latest;\n\t\tExtraModuleNames.Add("${name}");\n\t}\n}\n`;
	w(path.join(proj, "Source", name + ".Target.cs"), target(name + "Target", "Game").replace(`class ${name}Target`, `class ${name}Target`));
	w(path.join(proj, "Source", name + "Editor.Target.cs"), target(name + "EditorTarget", "Editor"));
	w(path.join(proj, "Source", name, name + ".Build.cs"), `using UnrealBuildTool;\npublic class ${name} : ModuleRules\n{\n\tpublic ${name}(ReadOnlyTargetRules Target) : base(Target)\n\t{\n\t\tPCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;\n\t\tPublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });\n\t}\n}\n`);
	w(path.join(proj, "Source", name, name + ".cpp"), `#include "Modules/ModuleManager.h"\nIMPLEMENT_PRIMARY_GAME_MODULE(FDefaultGameModuleImpl, ${name}, "${name}");\n`);
	w(path.join(proj, "Config", "DefaultEngine.ini"), "[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=/Engine/Maps/Entry.Entry\nEditorStartupMap=/Engine/Maps/Entry.Entry\n\n[/Script/Engine.RendererSettings]\nr.DefaultFeature.AutoExposure=False\nr.DefaultFeature.MotionBlur=False\nr.Shadow.Virtual.Enable=0\nr.DynamicGlobalIlluminationMethod=0\nr.ReflectionMethod=2\nr.Lumen.Reflections.Allow=0\nr.AntiAliasingMethod=1\n\n[/Script/Engine.Engine]\n+ActiveGameNameRedirects=(OldGameName=\"TP_Blank\",NewGameName=\"/Script/AceDemo\")\n");
	w(path.join(proj, "Config", "DefaultGame.ini"), "[/Script/EngineSettings.GeneralProjectSettings]\nProjectID=0A1C6E5B4B7B4D9A9D3E5F21AC3E0001\n");
	fs.rmSync(path.join(proj, "Plugins", "AceLiberty"), { recursive: true, force: true });
	fs.cpSync(plugin, path.join(proj, "Plugins", "AceLiberty"), { recursive: true, force: true, filter: p => !p.startsWith(gltfDir) });
	fs.rmSync(path.join(proj, "Plugins", "glTFRuntime"), { recursive: true, force: true });
	copy(gltfDir, path.join(proj, "Plugins", "glTFRuntime"));
	const game = path.join(outDir, "game");
	fs.rmSync(game, { recursive: true, force: true });
	fs.mkdirSync(game, { recursive: true });
	copy(path.join(gameDir, "game.json"), path.join(game, "game.json"));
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
	if (r.status !== 0) { console.log("build failed (exit " + r.status + "); see " + log); process.exit(1); }
	console.log("built " + path.join(proj, name + ".uproject"));
}

async function run() {
	const engine = opt("--engine", DEFAULT_ENGINE);
	const outDir = path.resolve(args.shift());
	const drive = opt("--drive", null);
	const seconds = +opt("--seconds", 180);
	const windowed = flag("--windowed");
	const keep = flag("--keep");
	const proj = path.join(outDir, "project", "AceDemo.uproject");
	const store = path.join(outDir, "storage");
	if (!keep) fs.rmSync(store, { recursive: true, force: true });
	const log = path.join(outDir, "run.log");
	const a = [proj, "-game", "-ace-game=" + path.join(outDir, "game", "game.json"), "-ace-storage=" + store, "-log", "-abslog=" + log, "-unattended", "-nosplash", "-NoVerifyGC",
		...(windowed ? ["-windowed", "-resx=1280", "-resy=720"] : ["-nullrhi", "-nosound"])];
	if (drive) a.push("-ace-drive=" + path.resolve(drive));
	if (process.env.ACE_UE_ARGS) a.push(...process.env.ACE_UE_ARGS.split(" "));
	const exe = path.join(engine, "Engine", "Binaries", "Win64", windowed ? "UnrealEditor.exe" : "UnrealEditor-Cmd.exe");
	const p = spawn(exe, a, { stdio: "ignore" });
	const t = setTimeout(() => { console.log("timed out; stopping the process I started"); p.kill(); }, seconds * 1000);
	await new Promise(r => p.on("exit", r));
	clearTimeout(t);
	console.log("exited; log " + log);
}

if (cmd === "build") await build(); else if (cmd === "run") await run(); else console.log("build | run");
