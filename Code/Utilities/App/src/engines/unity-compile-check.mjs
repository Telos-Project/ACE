// Offline compile check of the runtime package against Unity's own reference assemblies (no editor is started).
// usage: node src/engines/unity-compile-check.mjs [unityEditorDir]
import { execFileSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDeps } from "./unity-deps.mjs";
const plugins = await ensureDeps();
const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..", "..", "runtime", "unity");
const editor = process.argv[2] || "C:/Program Files/Unity/Hub/Editor/6000.7.1f1/Editor";
const data = join(editor, "Data");
const sdk = join(data, "DotNetSdk", "sdk", readdirSync(join(data, "DotNetSdk", "sdk"))[0]);
const refs = [];
const mdir = join(data, "Managed", "UnityEngine");
for (const f of readdirSync(mdir)) if (/^UnityEngine.*\.dll$/.test(f)) refs.push(join(mdir, f));
refs.push(join(data, "NetStandard", "ref", "2.1.0", "netstandard.dll"));
for (const f of readdirSync(join(data, "NetStandard", "compat", "2.1.0", "shims", "netstandard"))) refs.push(join(data, "NetStandard", "compat", "2.1.0", "shims", "netstandard", f));
refs.push(join(plugins, "Jint.dll"), join(plugins, "Acornima.dll"));
const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === "Plugins" ? [] : files(join(d, e.name))) : e.name.endsWith(".cs") ? [join(d, e.name)] : []);
const runtimeOnly = files(join(pkg, "Runtime"));
const args = [join(sdk, "Roslyn", "bincore", "csc.dll"), "-nologo", "-nostdlib", "-noconfig", "-target:library", "-out:" + join(process.env.TEMP || ".", "ace-check.dll"), "-langversion:9", "-nullable-", ...refs.map(r => "-r:" + r), ...runtimeOnly];
try { console.log(execFileSync(join(data, "DotNetSdk", "dotnet.exe"), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) || "ok"); }
catch (e) { console.log((e.stdout || "") + (e.stderr || "")); process.exit(1); }
