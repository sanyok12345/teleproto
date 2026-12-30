import { readFileSync, writeFileSync } from "node:fs";

const PUBLISHED_FIELDS = [
    ...["name", "version", "description", "main", "types", "exports", "typesVersions", "imports"],
    ...["repository", "license", "bugs", "keywords", "homepage", "funding", "engines", "dependencies"],
];

const root = JSON.parse(readFileSync("package.json", "utf8"));
const oldPaths: Record<string, string> = JSON.parse(readFileSync("teleproto/compat/paths.json", "utf8"));

const fields = JSON.stringify(Object.fromEntries(PUBLISHED_FIELDS.map((field) => [field, root[field]])));
const manifest = JSON.parse(fields.replaceAll('"./dist/', '"./').replaceAll('"dist/', '"'));

for (const [oldPath, path] of Object.entries(oldPaths)) {
    manifest.exports[`./${oldPath}`] = { types: `./${path}.d.ts`, default: `./${path}.js` };
    manifest.exports[`./${oldPath}.js`] = `./${path}.js`;
    manifest.typesVersions["*"][oldPath] = [`${path}.d.ts`];
    manifest.typesVersions["*"][`${oldPath}.js`] = [`${path}.d.ts`];
}

writeFileSync("dist/package.json", `${JSON.stringify(manifest, null, 2)}\n`);
