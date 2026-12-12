// Latte run service: takes a GitHub repo, runs its `just test` in a sealed
// container, and keeps the result. No dependencies beyond Node 22 and Docker.
//
//   node runner/service/server.mjs          # listens on PORT (default 8787)
//
//   POST /runs        {"repo": "https://github.com/owner/name", "ref": "main"}
//   GET  /runs/:id    the run (status: queued | brewing | served | spilled | error)
//   GET  /runs/:id/log the full test log (text)
//   GET  /health
//
// Each run: shallow-clone on the host (time and size capped), then one
// throwaway container with no internet access (a private internal network),
// capped CPU / memory / processes, no Linux capabilities, a non-root user and
// the source mounted read-only,
// killed after RUN_TIMEOUT_MS. Runs execute one at a time (MAX_PARALLEL).
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const IMAGE = process.env.LATTE_RUNNER_IMAGE ?? "latte-runner:dev";
const DATA_DIR = resolve(process.env.LATTE_DATA_DIR ?? join(here, "..", "data"));
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS ?? 10 * 60_000);
const CLONE_TIMEOUT_MS = 90_000;
const MAX_REPO_BYTES = 200 * 1024 * 1024;
const MAX_PARALLEL = Number(process.env.MAX_PARALLEL ?? 1);
const LOG_TAIL_LINES = 60;

const LIMITS = {
  cpus: process.env.RUN_CPUS ?? "2",
  memory: process.env.RUN_MEMORY ?? "4g",
  pids: process.env.RUN_PIDS ?? "1024",
};


// ----------------------------------------------------------------- helpers

const GITHUB_REPO = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;
const SAFE_REF = /^[A-Za-z0-9._\/-]{1,100}$/;

/** Only public GitHub repos, as https URLs. Returns a normalised URL or null. */
export function parseRepo(input) {
  if (typeof input !== "string") return null;
  const m = GITHUB_REPO.exec(input.trim());
  if (!m || m[2] === "." || m[2] === "..") return null;
  return `https://github.com/${m[1]}/${m[2]}.git`;
}

export function parseRef(input) {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "string" || !SAFE_REF.test(input) || input.startsWith("-") || input.includes("..")) {
    throw new Error("ref must be a branch, tag or commit name");
  }
  return input;
}

/** Run a command; resolve with { code, out } (stdout+stderr), kill on timeout. */
function run(cmd, args, { timeoutMs, cwd, onData } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let out = "";
    let timedOut = false;
    const onChunk = (chunk) => {
      const text = chunk.toString();
      out += text;
      onData?.(text);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, timeoutMs)
      : null;
    child.on("error", (err) => {
      out += `\n${err.message}`;
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolvePromise({ code: code ?? -1, out, timedOut });
    });
  });
}

function dirSize(path) {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isSymbolicLink()) continue;
    total += entry.isDirectory() ? dirSize(full) : statSync(full).size;
    if (total > MAX_REPO_BYTES) return total;
  }
  return total;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const runPath = (id) => join(DATA_DIR, "runs", `${id}.json`);
const logPath = (id) => join(DATA_DIR, "runs", `${id}.log`);

function save(runRecord) {
  writeFileSync(runPath(runRecord.id), `${JSON.stringify(runRecord, null, 2)}\n`);
}

function load(id) {
  if (!/^[0-9a-f-]{36}$/.test(id) || !existsSync(runPath(id))) return null;
  return JSON.parse(readFileSync(runPath(id), "utf-8"));
}

let imageIdCache = null;
async function imageId() {
  if (imageIdCache) return imageIdCache;
  const { code, out } = await run("docker", ["image", "inspect", "--format", "{{.Id}}", IMAGE], { timeoutMs: 30_000 });
  if (code !== 0) throw new Error(`runner image ${IMAGE} not found; build it with: docker build -t ${IMAGE} runner/image`);
  imageIdCache = out.trim();
  return imageIdCache;
}

// --------------------------------------------------------------- the queue

const queue = [];
let active = 0;

function enqueue(id) {
  queue.push(id);
  pump();
}

function pump() {
  while (active < MAX_PARALLEL && queue.length > 0) {
    const id = queue.shift();
    active++;
    execute(id)
      .catch((err) => {
        const r = load(id);
        if (r) {
          r.status = "error";
          r.error = err instanceof Error ? err.message : String(err);
          r.finishedAt = new Date().toISOString();
          save(r);
        }
      })
      .finally(() => {
        active--;
        pump();
      });
  }
}

async function execute(id) {
  const r = load(id);
  const workDir = join(tmpdir(), `latte-${id}`);
  rmSync(workDir, { recursive: true, force: true });
  try {
    r.status = "brewing";
    r.startedAt = new Date().toISOString();
    r.image = { tag: IMAGE, id: await imageId() };
    save(r);

    // 1. Clone (host side, no hooks run on clone). Shallow, single branch.
    const cloneArgs = ["-c", "core.symlinks=false", "-c", "core.autocrlf=false", "clone", "--depth", "1", "--single-branch", "--no-tags"];
    if (r.ref) cloneArgs.push("--branch", r.ref);
    cloneArgs.push("--", r.repo, workDir);
    const clone = await run("git", cloneArgs, { timeoutMs: CLONE_TIMEOUT_MS });
    if (clone.code !== 0) {
      throw new Error(clone.timedOut ? "clone timed out" : `clone failed: ${clone.out.trim().split("\n").pop()}`);
    }
    const head = await run("git", ["-C", workDir, "rev-parse", "HEAD"], { timeoutMs: 10_000 });
    r.commit = head.out.trim();
    if (dirSize(workDir) > MAX_REPO_BYTES) throw new Error("repo is larger than 200 MB");
    save(r);

    // 2. Test, sealed. Each run gets its own `--internal` Docker network: the
    // container has a local address (Yaci Store's H2 database needs one) but
    // no route to the internet, the host or any other run.
    const name = `latte-${id}`;
    const net = await run("docker", ["network", "create", "--internal", name], { timeoutMs: 30_000 });
    if (net.code !== 0) throw new Error(`could not create the run network: ${net.out.trim()}`);
    const args = [
      "run", "--rm", "--name", name,
      "--network", name,
      "--cpus", LIMITS.cpus,
      "--memory", LIMITS.memory, "--memory-swap", LIMITS.memory,
      "--pids-limit", LIMITS.pids,
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges",
      "--user", "1000:1000",
      "--mount", `type=bind,source=${workDir},target=/src,readonly`,
      IMAGE,
    ];
    let log = "";
    const started = Date.now();
    const test = await run("docker", args, {
      timeoutMs: RUN_TIMEOUT_MS,
      onData: (text) => {
        log += text;
      },
    });
    if (test.timedOut) {
      await run("docker", ["kill", name], { timeoutMs: 30_000 });
      log += `\nLATTE: stopped after ${RUN_TIMEOUT_MS / 60_000} minutes (time limit).\n`;
    }
    writeFileSync(logPath(id), log);

    r.finishedAt = new Date().toISOString();
    r.durationMs = Date.now() - started;
    r.exitCode = test.timedOut ? null : test.code;
    r.timedOut = test.timedOut;
    r.status = !test.timedOut && test.code === 0 ? "served" : "spilled";
    r.log = { sha256: sha256(log), bytes: Buffer.byteLength(log), tail: log.split("\n").slice(-LOG_TAIL_LINES).join("\n") };
    save(r);
  } finally {
    await run("docker", ["network", "rm", `latte-${id}`], { timeoutMs: 30_000 });
    rmSync(workDir, { recursive: true, force: true });
  }
}


function recoverRuns() {
  // On restart, runs that were mid-flight are marked as errors; queued ones resume.
  for (const file of readdirSync(join(DATA_DIR, "runs")).filter((f) => f.endsWith(".json"))) {
    const r = JSON.parse(readFileSync(join(DATA_DIR, "runs", file), "utf-8"));
    if (r.status === "brewing") {
      r.status = "error";
      r.error = "the runner restarted during this run";
      save(r);
    } else if (r.status === "queued") {
      queue.push(r.id);
    }
  }
  pump();
}

// ----------------------------------------------------------------- HTTP API

function send(res, status, body, type = "application/json") {
  const payload = type === "application/json" ? `${JSON.stringify(body, null, 2)}\n` : body;
  res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "access-control-allow-origin": "*" });
  res.end(payload);
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error("request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

export function publicRun(r) {
  return {
    id: r.id,
    status: r.status,
    repo: r.repo,
    ref: r.ref,
    commit: r.commit ?? null,
    createdAt: r.createdAt,
    startedAt: r.startedAt ?? null,
    finishedAt: r.finishedAt ?? null,
    durationMs: r.durationMs ?? null,
    exitCode: r.exitCode ?? null,
    timedOut: r.timedOut ?? false,
    error: r.error ?? null,
    image: r.image ?? null,
    command: "just test",
    limits: { network: "internal-only (no internet)", ...LIMITS, timeoutMs: RUN_TIMEOUT_MS },
    log: r.log ? { sha256: r.log.sha256, bytes: r.log.bytes, tail: r.log.tail } : null,
    queuePosition: r.status === "queued" ? queue.indexOf(r.id) + 1 : null,
  };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "content-type",
      });
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, { ok: true, image: IMAGE, queued: queue.length, active });
    }
    if (req.method === "POST" && url.pathname === "/runs") {
      const body = await readJson(req);
      const repo = parseRepo(body.repo);
      if (!repo) return send(res, 400, { error: "repo must be a public https://github.com/owner/name URL" });
      let ref;
      try {
        ref = parseRef(body.ref);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
      const r = { id: randomUUID(), status: "queued", repo, ref, createdAt: new Date().toISOString() };
      save(r);
      enqueue(r.id);
      return send(res, 202, publicRun(r));
    }
    const m = /^\/runs\/([0-9a-f-]{36})(\/log)?$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      const r = load(m[1]);
      if (!r) return send(res, 404, { error: "no such run" });
      if (m[2]) {
        if (!existsSync(logPath(r.id))) return send(res, 404, { error: "no log yet" });
        return send(res, 200, readFileSync(logPath(r.id), "utf-8"), "text/plain");
      }
      return send(res, 200, publicRun(r));
    }
    return send(res, 404, { error: "not found" });
  } catch (err) {
    return send(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(join(DATA_DIR, "runs"), { recursive: true });
  recoverRuns();
  server.listen(PORT, () => console.log(`Latte runner listening on http://localhost:${PORT} (image ${IMAGE})`));
}
