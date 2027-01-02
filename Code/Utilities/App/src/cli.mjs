import fs from "node:fs";
import path from "node:path";
import { parseFlags } from "./shared/args.mjs";
import { resolveSource } from "./shared/source.mjs";

const ENGINES = ["babylon", "godot", "roblox", "unity", "unreal"];
const load = name => import("./engines/" + name + ".mjs");

const HELP = `telos-ace — builds an ACE Liberty game for an engine, and runs it.

  npx telos-ace ENGINE SOURCE TARGET [flags]     build SOURCE into TARGET
  npx telos-ace ENGINE -run TARGET [flags]       run what was built in TARGET
  npx telos-ace ENGINE -edit TARGET [flags]      open what was built in TARGET in the engine's editor

ENGINE   ${ENGINES.join(" | ")}
SOURCE   the main file (any name), or a folder that holds a game.json (the files it names sit beside it), or the web address of a main file
TARGET   the folder to build into

Flags start with one dash.
  -force      overwrite a target that is not empty (Godot, Roblox)
  -dry-run    say what would happen and check that the engine is there, without building
  -help       this text; with an ENGINE, that engine's flags

Examples
  npx telos-ace babylon project/source project/build
  npx telos-ace unreal project/source/game.json project/build -engine-path "D:/UE_5.5"
  npx telos-ace unity -run project/build -headless -seconds 30
  npx telos-ace unreal -edit project/build
`;

export async function main(argv) {
	const [engine, ...rest] = argv;
	if (!engine || engine === "-help" || engine === "help") { console.log(HELP); return 0; }
	if (!ENGINES.includes(engine)) throw new Error("unknown engine: " + engine + " (one of " + ENGINES.join(", ") + ")");
	const mod = await load(engine);
	const { options, loose } = parseFlags(rest.filter(a => a !== "-run" && a !== "-edit"), mod.flags);
	const running = rest.includes("-run"), editing = rest.includes("-edit");
	if (running && editing) throw new Error("-run and -edit are two different things to do with a build: give one");
	if (editing && typeof mod.edit !== "function") throw new Error(engine + " has no editor to open: what is built is plain files. Open the folder in any editor, or use -run.");
	if (options.help) {
		console.log(`telos-ace ${engine}: ${mod.summary}\n\n  npx telos-ace ${engine} SOURCE TARGET [flags]\n  npx telos-ace ${engine} -run TARGET [flags]\n` + (typeof mod.edit === "function" ? `  npx telos-ace ${engine} -edit TARGET [flags]\n` : "") + "\n" + mod.usage.map(l => "  " + l).join("\n") + "\n");
		return 0;
	}
	const log = line => console.log(line);
	let source = null, target;
	if (running || editing) {
		if (loose.length !== 1) throw new Error("usage: telos-ace " + engine + (editing ? " -edit" : " -run") + " TARGET [flags]");
		target = path.resolve(loose[0]);
	} else {
		if (loose.length !== 2) throw new Error("usage: telos-ace " + engine + " SOURCE TARGET [flags]");
		source = await resolveSource(loose[0]);
		target = path.resolve(loose[1]);
	}
	const ctx = { engine, source, target, options, run: running, edit: editing, log };
	const problems = mod.preflight(ctx);
	if (options["dry-run"]) {
		console.log("engine  " + engine + "\n" + (source ? "source  " + (source.url || source.doc) + "\n" : "") + "target  " + target + "\naction  " + (running ? "run" : editing ? "edit" : "build") + "\nflags   " + JSON.stringify(options));
		console.log(problems.length ? "problems:\n" + problems.map(p => "  - " + p).join("\n") : "ready: nothing in the way");
		return problems.length ? 1 : 0;
	}
	if (problems.length) throw new Error(problems.join("\n"));
	if (running) await mod.run(ctx); else if (editing) await mod.edit(ctx); else await mod.build(ctx);
	return 0;
}
