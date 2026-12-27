// The runtime's outside dependencies are not kept in this package: Jint (BSD-2-Clause) and Acornima (BSD-3-Clause), the JavaScript interpreter the
// scripts run in, are fetched from nuget.org into the per-user cache and copied into each project that is built.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cacheDir, download, unpack } from "../shared/cache.mjs";
const NUGET = [["Jint", "4.2.2"], ["Acornima", "1.1.1"]];

export const pluginsCache = () => cacheDir("unity", "plugins");
export const dllNames = NUGET.map(([n]) => n + ".dll");

export async function ensureDeps() {
	const plugins = pluginsCache();
	for (const [name, version] of NUGET) {
		if (fs.existsSync(path.join(plugins, name + ".dll"))) continue;
		console.log(`fetching ${name} ${version} from nuget.org ...`);
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ace-nuget-"));
		await download(`https://api.nuget.org/v3-flatcontainer/${name.toLowerCase()}/${version}/${name.toLowerCase()}.${version}.nupkg`, path.join(tmp, "pkg.zip"));
		unpack(path.join(tmp, "pkg.zip"), tmp);
		fs.copyFileSync(path.join(tmp, "lib", "netstandard2.0", name + ".dll"), path.join(plugins, name + ".dll"));
		fs.rmSync(tmp, { recursive: true, force: true });
	}
	return plugins;
}
