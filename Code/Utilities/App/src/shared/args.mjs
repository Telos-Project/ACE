// Command-line arguments. Every flag starts with one dash. A flag either takes a value (`-name Title`) or stands alone (`-force`);
// each engine says which in its `flags` table: { name: "value" | "switch" }.
export const COMMON = { force: "switch", "dry-run": "switch", help: "switch" };

export function parseFlags(argv, flags) {
	const table = { ...COMMON, ...flags };
	const options = {}, loose = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.length > 1 && a[0] === "-" && !/^-\d/.test(a)) {
			const name = a.replace(/^-+/, "");
			const kind = table[name];
			if (!kind) throw new Error("unknown option: " + a);
			if (kind === "switch") options[name] = true;
			else {
				const v = argv[++i];
				if (v == null || (v[0] === "-" && v.length > 1 && !/^-\d/.test(v))) throw new Error("-" + name + " needs a value");
				options[name] = v;
			}
		} else loose.push(a);
	}
	return { options, loose };
}
