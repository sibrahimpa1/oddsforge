/**
 * Builds the static demo into web/out: `npm run demo`, after `oddsforge all`.
 * Needs the `oddsforge` command (activate the backend's virtual environment, or set ODDSFORGE_CLI).
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const WEB = join(import.meta.dirname, "..");
const [DATA, OUT] = [join(WEB, ".demo"), join(WEB, "out")];
const BASE = process.env.DEMO_BASE_PATH ?? "/oddsforge";
const run = (cmd, args, env) => execFileSync(cmd, args, { cwd: WEB, stdio: "inherit", env: { ...process.env, ...env } });
const hash = (names) => {
  const h = createHash("sha256");
  for (const n of names) h.update(n).update(readFileSync(join(DATA, n)));
  return h.digest("hex").slice(0, 12);
};

run(process.env.ODDSFORGE_CLI ?? "oddsforge", ["demo", DATA], { ODDSFORGE_OFFLINE: "1" });
const files = readdirSync(DATA).sort();

rmSync(OUT, { recursive: true, force: true });
run("npx", ["next", "build", "--turbopack"], {
  NEXT_PUBLIC_DEMO: hash(files), // asks for exactly these data files
  NEXT_PUBLIC_DATA: hash(files.filter((n) => n.startsWith("results-"))), // match numbers a saved player relies on
  NEXT_PUBLIC_BASE_PATH: BASE,
});
cpSync(DATA, join(OUT, "data"), { recursive: true });
writeFileSync(join(OUT, ".nojekyll"), ""); // GitHub Pages would leave out _next

// A static page has no per-request nonce, so its policy names the hash of every inline script it holds.
const all = readdirSync(OUT, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name));
for (const page of all.filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(page, "utf8");
  const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const hashes = [...new Set(inline)].map((x) => `'sha256-${createHash("sha256").update(x).digest("base64")}'`);
  const csp = [
    "default-src 'none'",
    `script-src 'self' ${hashes.join(" ")}`,
    "style-src 'self' 'unsafe-inline'", // chart geometry is set through style attributes
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
  const head = `<meta http-equiv="Content-Security-Policy" content="${csp}"/><meta name="referrer" content="strict-origin-when-cross-origin"/>`;
  if (!html.includes("<head>")) throw new Error(`${page} has no head`);
  writeFileSync(page, html.replace("<head>", () => `<head>${head}`));
}

// Nothing of the machine that built it may end up in public.
const secret = [WEB, homedir(), "sourceMappingURL", "ANTHROPIC_API_KEY", "ODDS_API_KEY"];
for (const f of all) {
  if (f.endsWith(".map")) throw new Error(`source map in the output: ${f}`);
  if (!/\.(html|js|css|json|txt)$/.test(f)) continue;
  const text = readFileSync(f, "utf8");
  const found = secret.find((x) => text.includes(x)) ?? text.match(/[\w.+-]+@[\w-]+\.(com|net|org|io)\b/)?.[0];
  if (found) throw new Error(`${f} contains ${found}`);
}

const gz = (list) => Math.round(list.reduce((n, f) => n + gzipSync(readFileSync(f)).length, 0) / 1024);
const index = readFileSync(join(OUT, "index.html"), "utf8");
const first = [...new Set([...index.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => join(OUT, m[1].slice(BASE.length))))];
console.log(`\nDemo in web/out for ${BASE || "/"}: first page ${gz(first)} KB of code and styles, gzipped.`);
console.log(`Data: ${gz([join(DATA, "core.json"), join(DATA, "live.json")])} KB for the first page, ${gz(files.map((n) => join(DATA, n)))} KB in all.`);
