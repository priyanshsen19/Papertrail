#!/usr/bin/env node
/**
 * One command to run everything:  npm start   (or  npm run dev  for hot reload)
 *
 *  1. installs dependencies if node_modules is missing
 *  2. creates .env from .env.example if there is none
 *  3. (npm start) builds the web app, unless --no-build is passed (the
 *     deploy service builds once at install time, not on every restart)
 *  4. starts the Express API and the Next.js web app, with prefixed logs
 *
 * Uses only Node built-ins so it works straight after a fresh clone.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const skipBuild = process.argv.includes("--no-build");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (args, opts = {}) => spawnSync(npm, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32", ...opts });

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20 || (major === 20 && minor < 9)) {
  console.error(`Node.js 20.9 or newer is required (you have ${process.versions.node}).`);
  process.exit(1);
}

if (!fs.existsSync(path.join(root, "node_modules", "better-sqlite3"))) {
  console.log("› Installing dependencies (first run)…");
  if (run(["install"]).status !== 0) process.exit(1);
}

const envPath = path.join(root, ".env");
if (!fs.existsSync(envPath)) {
  fs.copyFileSync(path.join(root, ".env.example"), envPath);
  console.log("› Created .env from .env.example. Add GEMINI_API_KEY (or ANTHROPIC_API_KEY) to it for AI-written answers.");
}
const env = { ...process.env };
for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const apiPort = env.API_PORT || "4000";
const webPort = env.WEB_PORT || "3000";
env.API_PORT = apiPort;

if (!dev && !skipBuild) {
  console.log("› Building the web app…");
  if (run(["run", "build", "--workspace", "@papertrail/web"], { env: { ...env, NEXT_TELEMETRY_DISABLED: "1" } }).status !== 0) {
    process.exit(1);
  }
}

const procs = [];
function start(name, color, args, extraEnv = {}) {
  const child = spawn(npm, args, {
    cwd: root,
    env: { ...env, ...extraEnv, FORCE_COLOR: "1" },
    shell: process.platform === "win32",
    // Own process group, so stopping it also stops grandchildren (next-server).
    detached: process.platform !== "win32",
  });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (d) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) out.write(prefix + l + "\n");
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    console.log(`${prefix}exited with code ${code}`);
    shutdown(code ?? 1);
  });
  procs.push(child);
}

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) {
    if (p.exitCode !== null) continue;
    try {
      if (process.platform === "win32") p.kill("SIGTERM");
      else process.kill(-p.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 500);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("api", "36", ["run", dev ? "dev" : "start", "--workspace", "@papertrail/api"]);
// WEB_HOST=127.0.0.1 keeps Next reachable only through a local HTTPS proxy (deploys).
const hostArgs = env.WEB_HOST ? ["-H", env.WEB_HOST] : [];
start("web", "35", ["exec", "--workspace", "@papertrail/web", "--", "next", dev ? "dev" : "start", "-p", webPort, ...hostArgs], {
  NEXT_TELEMETRY_DISABLED: "1",
});
setTimeout(() => {
  if (!stopping) console.log(`\n› Papertrail is running: http://localhost:${webPort}\n`);
}, dev ? 4000 : 2500);
