// Copies the Lumia motion engine (video/src/motion, the single source of truth shared with the render service) into
// lib/video/motion-engine so the Next.js app can bundle it without reaching outside its project root or pulling a second
// copy of React from video/node_modules. Run `npm run sync:motion` after the engine changes; `--check` fails on drift.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../../video/src/motion");
const dest = path.resolve(here, "../lib/video/motion-engine");
const files = readdirSync(src).filter((f) => !f.endsWith(".test.tsx") && !f.endsWith(".test.ts"));

if (process.argv.includes("--check")) {
  const drift = files.filter((f) => !existsSync(path.join(dest, f)) || readFileSync(path.join(src, f), "utf8") !== readFileSync(path.join(dest, f), "utf8"));
  if (drift.length) {
    console.error(`motion engine copy is stale: ${drift.join(", ")} (run npm run sync:motion)`);
    process.exit(1);
  }
  console.log("motion engine copy is up to date");
} else {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const f of files) cpSync(path.join(src, f), path.join(dest, f));
  console.log(`synced ${files.length} files to ${path.relative(process.cwd(), dest)}`);
}
