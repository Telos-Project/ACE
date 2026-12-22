// The runtime's outside dependencies are not kept in this repository: Jint (BSD-2-Clause) and Acornima (BSD-3-Clause), the JavaScript interpreter the
// scripts run in, are fetched from nuget.org into package/Runtime/Plugins when they are absent.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export const plugins = path.resolve(here, "..", "package", "Runtime", "Plugins");
const NUGET = [["Jint", "4.2.2"], ["Acornima", "1.1.1"]];

export async function ensureDeps() {
	if (NUGET.every(([n]) => fs.existsSync(path.join(plugins, n + ".dll")))) return;
	fs.mkdirSync(plugins, { recursive: true });
	for (const [name, version] of NUGET) {
		if (fs.existsSync(path.join(plugins, name + ".dll"))) continue;
		console.log(`fetching ${name} ${version} from nuget.org ...`);
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-nuget-"));
		const res = await fetch(`https://api.nuget.org/v3-flatcontainer/${name.toLowerCase()}/${version}/${name.toLowerCase()}.${version}.nupkg`, { headers: { "User-Agent": "ACE-adapter-deps/1.0" } });
		if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
		const pkg = path.join(tmp, "pkg.zip");
		fs.writeFileSync(pkg, Buffer.from(await res.arrayBuffer()));
		const x = spawnSync(process.platform === "win32" ? process.env.SystemRoot + "\\System32\\tar.exe" : "tar", ["-xf", "pkg.zip"], { cwd: tmp, encoding: "utf8" });
		if (x.status !== 0) throw new Error("could not unpack " + name + ": " + x.stderr);
		fs.copyFileSync(path.join(tmp, "lib", "netstandard2.0", name + ".dll"), path.join(plugins, name + ".dll"));
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}
