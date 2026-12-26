// Completes `electron/dist`, where tsc has put the main process, into an app Electron can run:
// its package.json with the product's version, its icon and the one library it uses. The frontend is added by
// `package.mjs`; in development it comes from Vite.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const ELECTRON = join(import.meta.dirname, "..");
export const STAGE = join(ELECTRON, "dist");

/** The one version of the product is the workspace's, in Cargo.toml. */
export function productVersion() {
  const cargo = readFileSync(join(ELECTRON, "../../../Cargo.toml"), "utf8");
  const version = /^\[workspace\.package\]\s*^version = "([^"]+)"/m.exec(cargo)?.[1];
  if (!version) throw new Error("Cargo.toml names no version of the workspace");
  return version;
}

const manifest = JSON.parse(readFileSync(join(ELECTRON, "package.json"), "utf8"));
writeFileSync(join(STAGE, "package.json"), JSON.stringify({ ...manifest, version: productVersion() }, null, 2));
copyFileSync(join(ELECTRON, "icons/128x128@2x.png"), join(STAGE, "icon.png"));

// The list of public suffixes, to tell sites apart: a single file, as the package publishes it.
const suffixes = dirname(createRequire(join(ELECTRON, "main.cjs")).resolve("tldts/package.json"));
const library = join(STAGE, "node_modules/tldts");
mkdirSync(library, { recursive: true });
copyFileSync(join(suffixes, "dist/index.cjs.min.js"), join(library, "index.js"));
copyFileSync(join(suffixes, "LICENSE"), join(library, "LICENSE"));
writeFileSync(join(library, "package.json"), JSON.stringify({ name: "tldts", main: "index.js" }));
