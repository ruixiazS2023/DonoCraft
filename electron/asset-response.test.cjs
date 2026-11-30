const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { assetResponse } = require("./asset-response.cjs");

test("reference response supports GET and HEAD while denying other methods", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-asset-response-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "reference.png");
  const bytes = Buffer.from("project-owned-reference");
  await fs.writeFile(file, bytes);
  const asset = {
    file,
    mimeType: "image/png",
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };

  const get = await assetResponse(asset, new Request("https://asset.invalid/reference", { method: "GET" }));
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("content-type"), "image/png");
  assert.equal(get.headers.get("content-length"), String(bytes.length));
  assert.equal(get.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), bytes);

  const head = await assetResponse(asset, new Request("https://asset.invalid/reference", { method: "HEAD" }));
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(bytes.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const denied = await assetResponse(asset, new Request("https://asset.invalid/reference", { method: "POST" }));
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("allow"), "GET, HEAD");
});
