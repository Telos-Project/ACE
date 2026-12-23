// The plugin's outside dependency is not kept in this repository: QuickJS-ng (MIT), the JavaScript engine the scripts run in. When it is absent from the
// plugin's ThirdParty folder it is downloaded from GitHub and built (static, Release, MultiThreadedDLL) with CMake and the Visual Studio 2022 build tools.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const here = path.dirname(fileURLToPath(import.meta.url));
const third = path.resolve(here, "..", "plugin", "AceLiberty", "Source", "ThirdParty", "quickjs");
const VERSION = "v0.18.0";
const VS_CMAKE = "C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe";

export async function ensureDeps() {
	const lib = path.join(third, "lib", "Win64", "qjs.lib"), hdr = path.join(third, "include", "quickjs.h");
	if (fs.existsSync(lib) && fs.existsSync(hdr)) return;
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-qjs-"));
	console.log(`fetching QuickJS-ng ${VERSION} from github.com ...`);
	const res = await fetch(`https://github.com/quickjs-ng/quickjs/archive/refs/tags/${VERSION}.tar.gz`, { headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
	if (!res.ok) throw new Error("QuickJS: HTTP " + res.status);
	const tgz = path.join(tmp, "q.tgz");
	fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
	const x = spawnSync("tar", ["-xzf", "q.tgz"], { cwd: tmp, encoding: "utf8" });
	if (x.status !== 0) throw new Error("could not unpack QuickJS: " + x.stderr);
	const src = path.join(tmp, "quickjs-" + VERSION.slice(1));
	const cmake = fs.existsSync(VS_CMAKE) ? VS_CMAKE : "cmake";
	const run = a => { const r = spawnSync(cmake, a, { encoding: "utf8", maxBuffer: 1 << 26 }); if (r.status !== 0) throw new Error("cmake failed:\n" + (r.stdout || "") + (r.stderr || "")); };
	console.log("building QuickJS ...");
	run(["-S", src, "-B", path.join(src, "build"), "-G", "Visual Studio 17 2022", "-A", "x64", "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreadedDLL", "-DBUILD_SHARED_LIBS=OFF"]);
	run(["--build", path.join(src, "build"), "--config", "Release", "--target", "qjs"]);
	fs.mkdirSync(path.dirname(lib), { recursive: true });
	fs.mkdirSync(path.dirname(hdr), { recursive: true });
	fs.copyFileSync(path.join(src, "build", "Release", "qjs.lib"), lib);
	fs.copyFileSync(path.join(src, "quickjs.h"), hdr);
	fs.copyFileSync(path.join(src, "LICENSE"), path.join(third, "include", "LICENSE"));
	fs.rmSync(tmp, { recursive: true, force: true });
}

// glTFRuntime (MIT, github.com/rdeioris/glTFRuntime): reads glTF/GLB models at run time. Fetched as a plugin to sit beside AceLiberty.
export const gltfDir = path.resolve(here, "..", "plugin", "AceLiberty", "Source", "ThirdParty", "glTFRuntime");
const GLTF_COMMIT = "622006c68134c3aab1d022fa1a00483350d9f52c"; // a fixed revision, so the build is the same for everyone
export async function ensureGltf() {
	if (fs.existsSync(path.join(gltfDir, "glTFRuntime.uplugin"))) return;
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-gltf-"));
	console.log("fetching glTFRuntime from github.com ...");
	const res = await fetch(`https://github.com/rdeioris/glTFRuntime/archive/${GLTF_COMMIT}.zip`, { headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
	if (!res.ok) throw new Error("glTFRuntime: HTTP " + res.status);
	fs.writeFileSync(path.join(tmp, "g.zip"), Buffer.from(await res.arrayBuffer()));
	const x = spawnSync(process.platform === "win32" ? process.env.SystemRoot + "\\System32\\tar.exe" : "tar", ["-xf", "g.zip"], { cwd: tmp, encoding: "utf8" });
	if (x.status !== 0) throw new Error("could not unpack glTFRuntime: " + x.stderr);
	fs.mkdirSync(path.dirname(gltfDir), { recursive: true });
	fs.rmSync(gltfDir, { recursive: true, force: true });
	fs.cpSync(path.join(tmp, "glTFRuntime-" + GLTF_COMMIT), gltfDir, { recursive: true });
	fs.rmSync(tmp, { recursive: true, force: true });
}

// ffmpeg (ffmpeg-static from npm, kept in this adapter's folder): the exporter writes a WAV beside each MP3/OGG/FLAC and an MP4 beside each WebM, which is what the engine's audio and Media Framework read.
export function ensureFfmpeg() {
	const root = path.resolve(here, "..");
	const find = () => { try { return createRequire(path.join(root, "x.js"))("ffmpeg-static"); } catch (e) { return null; } };
	let f = find();
	if (f) return f;
	console.log("fetching ffmpeg-static (npm install) ...");
	spawnSync("npm", ["install", "--no-audit", "--no-fund", "--no-package-lock"], { cwd: root, stdio: "inherit", shell: true });
	return find();
}
