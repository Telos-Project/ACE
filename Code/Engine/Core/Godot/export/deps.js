// The exporter's outside dependencies (acorn, ffmpeg-static) are not kept here: if they are absent, npm fetches them into this adapter's folder.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function ensureDeps() {
	const root = path.join(__dirname, "..");
	if (fs.existsSync(path.join(root, "node_modules", "acorn", "package.json"))) return;
	console.log("fetching the exporter's dependencies (npm install) ...");
	const r = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--no-package-lock"], { cwd: root, stdio: "inherit", shell: true });
	if (r.status !== 0) throw new Error("npm install failed in " + root);
}

module.exports = { ensureDeps };
