// Copies the emoji picker and its English data from node_modules into
// src/vendor/emoji-picker-element/, so the extension ships them and never
// downloads anything. Run after updating either package: npm run vendor
//
// The library's built-in default data source is a CDN URL. FRAME always passes
// its own bundled file, but the default is also replaced here so no code path
// in the shipped extension can ever point at the network.
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = join(root, "node_modules", "emoji-picker-element");
const data = join(root, "node_modules", "emoji-picker-element-data");
const out = join(root, "src", "vendor", "emoji-picker-element");
await mkdir(out, { recursive: true });

const CDN = /const DEFAULT_DATA_SOURCE = '[^']*';/;
for (const f of ["picker.js", "database.js"]) {
	const js = await readFile(join(pkg, f), "utf8");
	if (!CDN.test(js)) throw new Error(`${f}: default data source not found; check the patch still applies`);
	const patched = js
		.replace(CDN, "const DEFAULT_DATA_SOURCE = './data.json'; // FRAME: bundled locally, never a CDN")
		.replace(/\n\/\/# sourceMappingURL=.*\n?$/, "\n");
	await writeFile(join(out, f), patched);
}
await copyFile(join(pkg, "LICENSE"), join(out, "LICENSE"));
await copyFile(join(data, "en", "emojibase", "data.json"), join(out, "data.json"));
await copyFile(join(data, "LICENSE"), join(out, "LICENSE-data"));

const { version } = JSON.parse(await readFile(join(pkg, "package.json"), "utf8"));
const { version: dataVersion } = JSON.parse(await readFile(join(data, "package.json"), "utf8"));
await writeFile(
	join(out, "README.md"),
	`# emoji-picker-element (vendored)

- emoji-picker-element ${version}, Apache-2.0 (LICENSE): picker.js, database.js
- emoji-picker-element-data ${dataVersion}, Apache-2.0 (LICENSE-data): data.json (English, from Emojibase / Unicode CLDR)

Copied by \`tools/vendor-emoji.mjs\` (\`npm run vendor\`). Changes from upstream: the default
data source is \`./data.json\` instead of a CDN URL, and source-map comments are removed.
Everything runs locally; the picker makes no network requests.
`,
);
console.log(`vendored emoji-picker-element ${version} + data ${dataVersion}`);
