// Unit tests for the run service's input checks (the security-relevant part:
// what the service agrees to clone). Run: node --test runner/service/server.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRef, parseRepo, publicRun } from "./server.mjs";

test("accepts public GitHub repo URLs and normalises them", () => {
  assert.equal(parseRepo("https://github.com/ibnweb3/ibnada-labs"), "https://github.com/ibnweb3/ibnada-labs.git");
  assert.equal(parseRepo("https://github.com/ibnweb3/ibnada-labs.git"), "https://github.com/ibnweb3/ibnada-labs.git");
  assert.equal(parseRepo("  https://github.com/a-b/c.d_e/  "), "https://github.com/a-b/c.d_e.git");
});

test("refuses anything that is not a public GitHub https URL", () => {
  for (const bad of [
    "http://github.com/a/b",
    "git@github.com:a/b.git",
    "https://gitlab.com/a/b",
    "https://github.com.evil.com/a/b",
    "https://user:pass@github.com/a/b",
    "file:///etc/passwd",
    "/home/node/job",
    "https://github.com/a",
    "https://github.com/a/b/c",
    "https://github.com/a/..",
    "https://github.com/a/b?x=1",
    "--upload-pack=touch /tmp/x",
    "",
    42,
    null,
  ]) {
    assert.equal(parseRepo(bad), null, `should refuse ${JSON.stringify(bad)}`);
  }
});

test("accepts branch, tag and commit names as refs", () => {
  assert.equal(parseRef(undefined), null);
  assert.equal(parseRef(""), null);
  assert.equal(parseRef("main"), "main");
  assert.equal(parseRef("feature/tab-v2"), "feature/tab-v2");
  assert.equal(parseRef("v1.2.3"), "v1.2.3");
});

test("refuses refs that could be read as git options or escape a path", () => {
  for (const bad of ["-u", "--upload-pack=x", "a..b", "main;rm -rf /", "a b", "x".repeat(101), 7]) {
    assert.throws(() => parseRef(bad), `should refuse ${JSON.stringify(bad)}`);
  }
});

test("public view of a run states the sandbox limits", () => {
  const view = publicRun({ id: "x", status: "queued", repo: "r", ref: null, createdAt: "t" });
  assert.equal(view.command, "just test");
  assert.match(view.limits.network, /no internet/);
  assert.ok(view.limits.timeoutMs > 0);
});
