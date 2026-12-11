// Builds the extension into dist/ (load it unpacked from there), and with --zip the file the
// Chrome Web Store and Edge Add-ons take. Settings come from the environment or the repo's .env,
// like the Windows installer build:
//   ARMREST_RELAY_WS_URL   the relay's wss:// address (required for a release build)
//   ARMREST_PWA_BASE_URL   the phone app (default https://armrest-app.pages.dev)
//   ARMREST_CRASH_DSN      Sentry DSN for opt-in crash reports (optional; public by design)
//
//   node build.mjs            build once
//   node build.mjs --watch    rebuild on change
//   node build.mjs --zip      build, then write armrest-extension-<version>.zip
//   node build.mjs --test-grant   tests only: page access granted up front (never with --zip)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { zipSync } from "fflate";

const here = dirname(fileURLToPath(import.meta.url));
// ARMREST_EXT_OUT: tests build elsewhere, so they never replace the dist/ someone has loaded unpacked
const dist = process.env.ARMREST_EXT_OUT ? resolve(process.env.ARMREST_EXT_OUT) : join(here, "dist");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const args = new Set(process.argv.slice(2));

function setting(name) {
  for (const key of [`ARMREST_${name}`, `CJ_${name}`]) if (process.env[key]) return process.env[key];
  const env = join(here, "..", ".env");
  if (!existsSync(env)) return "";
  for (const line of readFileSync(env, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:ARMREST|CJ)_([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[1] === name) return m[2].replace(/^["']|["']$/g, "");
  }
  return "";
}

const relay = setting("RELAY_WS_URL");
const app = setting("PWA_BASE_URL") || "https://armrest-app.pages.dev";
const dsn = setting("CRASH_DSN");
if (args.has("--zip") && !relay.startsWith("wss://")) {
  throw new Error("A store build needs ARMREST_RELAY_WS_URL=wss://... (environment or .env)");
}
if (args.has("--zip") && args.has("--test-grant")) throw new Error("--test-grant is for tests and never ships");
if (!relay) console.warn("! no ARMREST_RELAY_WS_URL: this build cannot reach the relay");

const define = {
  __RELAY_URL__: JSON.stringify(relay),
  __APP_URL__: JSON.stringify(app.replace(/\/$/, "")),
  __CRASH_DSN__: JSON.stringify(dsn),
  __VERSION__: JSON.stringify(pkg.version),
  "process.env.NODE_ENV": JSON.stringify("production"),
};

const common = { bundle: true, minify: !args.has("--watch"), sourcemap: false, target: "chrome116", define, legalComments: "eof", logLevel: "info" };
const builds = [
  { ...common, entryPoints: { background: "src/background/index.ts" }, format: "esm", outdir: dist },
  // injected into the TV's tab on demand; also the desktop app's page snippets (snippets.gen.js)
  { ...common, entryPoints: { site: "src/site/inject.ts" }, format: "iife", outdir: dist },
  // the page's own world, before its scripts: remembers its media-key handlers (next / previous)
  { ...common, entryPoints: { "media-hook": "src/site/mediaHook.ts" }, format: "iife", outdir: dist },
  {
    ...common,
    entryPoints: { setup: "src/pages/setup.tsx", popup: "src/pages/popup.tsx", tv: "src/pages/tv.tsx" },
    format: "esm",
    outdir: dist,
    splitting: true, // the three pages share one copy of React
    chunkNames: "chunks/[name]-[hash]",
    jsx: "automatic",
  },
];

function copyStatic() {
  mkdirSync(dist, { recursive: true });
  cpSync(join(here, "public"), dist, { recursive: true });
  for (const page of ["setup", "popup", "tv"]) cpSync(join(here, "src", "pages", `${page}.html`), join(dist, `${page}.html`));
  const manifest = JSON.parse(readFileSync(join(here, "src", "manifest.json"), "utf8"));
  manifest.version = pkg.version;
  if (args.has("--test-grant")) manifest.host_permissions = ["<all_urls>"]; // an automated browser cannot click Allow
  writeFileSync(join(dist, "manifest.json"), JSON.stringify(manifest, null, 2));
}

function css() {
  const cli = join(here, "node_modules", "@tailwindcss", "cli", "dist", "index.mjs");
  execFileSync(process.execPath, [cli, "-i", "src/pages/styles.css", "-o", join(dist, "styles.css"), "--minify"], {
    cwd: here,
    stdio: "inherit",
  });
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

if (args.has("--watch")) {
  copyStatic();
  css();
  for (const options of builds) await (await esbuild.context(options)).watch();
  console.log("watching src/ (pages' CSS: rerun the build after changing classes)");
} else {
  rmSync(dist, { recursive: true, force: true });
  copyStatic();
  css();
  for (const options of builds) await esbuild.build(options);
  if (args.has("--zip")) {
    const entries = Object.fromEntries(files(dist).map((f) => [relative(dist, f).replaceAll("\\", "/"), readFileSync(f)]));
    const out = resolve(here, `armrest-extension-${pkg.version}.zip`);
    writeFileSync(out, zipSync(entries, { level: 9 }));
    console.log(`wrote ${out}`);
  }
}
