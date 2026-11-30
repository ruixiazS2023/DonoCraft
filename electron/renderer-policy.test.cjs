const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { isTrustedUrl, resolveRendererFile } = require("./renderer-policy.cjs");

test("renderer origin checks use exact origins, not prefixes", () => {
  assert.ok(isTrustedUrl("donocraft://app/agent"));
  for (const url of ["donocraft://app.evil/agent", "donocraft://app:8080/", "donocraft://user@app/", "https://app/", "invalid"]) {
    assert.equal(isTrustedUrl(url), false);
  }
  assert.ok(isTrustedUrl("http://localhost:3000/agent", "http://localhost:3000"));
  assert.equal(isTrustedUrl("http://localhost:30000/", "http://localhost:3000"), false);
});

test("static protocol resolves routes and denies escapes, links and missing files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-renderer-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  await fs.mkdir(out);
  await fs.writeFile(path.join(out, "agent.html"), "agent");
  await fs.writeFile(path.join(root, "private.txt"), "private");
  await fs.symlink(path.join(root, "private.txt"), path.join(out, "leak.txt"));
  assert.equal(await resolveRendererFile("donocraft://app/agent?x=1", out), path.join(await fs.realpath(out), "agent.html"));
  for (const url of ["donocraft://app/%2e%2e%2fprivate.txt", "donocraft://app/leak.txt", "donocraft://app/%", "donocraft://app/missing", "donocraft://other/agent"]) {
    assert.equal(await resolveRendererFile(url, out), null);
  }
});
