// The plugin's outside dependencies are not kept in this package: QuickJS-ng (MIT), the JavaScript engine the scripts run in, is downloaded from
// GitHub and built (static, Release, MultiThreadedDLL) with CMake and the Visual Studio 2022 build tools; glTFRuntime (MIT) reads glTF/GLB models.
// Both are kept in the per-user cache and copied into each project that is built. ffmpeg comes from ../shared/ffmpeg.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { cacheDir, download, unpack } from "../shared/cache.mjs";
const VERSION = "v0.18.0";
const VS_CMAKE = "C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe";
const GLTF_COMMIT = "622006c68134c3aab1d022fa1a00483350d9f52c"; // a fixed revision, so the build is the same for everyone

export const quickjsCache = () => cacheDir("unreal", "quickjs-" + VERSION);
export const gltfCache = () => path.join(cacheDir("unreal"), "glTFRuntime-" + GLTF_COMMIT);

export async function ensureDeps() {
	const third = quickjsCache();
	const lib = path.join(third, "lib", "Win64", "qjs.lib"), hdr = path.join(third, "include", "quickjs.h");
	if (fs.existsSync(lib) && fs.existsSync(hdr)) return third;
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-qjs-"));
	console.log(`fetching QuickJS-ng ${VERSION} from github.com ...`);
	await download(`https://github.com/quickjs-ng/quickjs/archive/refs/tags/${VERSION}.tar.gz`, path.join(tmp, "q.tgz"));
	unpack(path.join(tmp, "q.tgz"), tmp);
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
	return third;
}

export async function ensureGltf() {
	const dir = gltfCache();
	if (fs.existsSync(path.join(dir, "glTFRuntime.uplugin"))) return dir;
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-gltf-"));
	console.log("fetching glTFRuntime from github.com ...");
	await download(`https://github.com/rdeioris/glTFRuntime/archive/${GLTF_COMMIT}.zip`, path.join(tmp, "g.zip"));
	unpack(path.join(tmp, "g.zip"), tmp);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.cpSync(path.join(tmp, "glTFRuntime-" + GLTF_COMMIT), dir, { recursive: true });
	fs.rmSync(tmp, { recursive: true, force: true });
	return dir;
}
