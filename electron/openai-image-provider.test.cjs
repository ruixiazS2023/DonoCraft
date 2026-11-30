const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { createOpenAIImageProvider, imageBytesFromResponse, normalizeOutputAspect } = require("./openai-image-provider.cjs");

let png;
require('node:test').before(async () => { png = await require('sharp')({ create: { width: 1536, height: 864, channels: 3, background: '#345678' } }).png().toBuffer(); });
const input = { kind: "image", shot: "S01", shotId: "11111111-1111-4111-8111-111111111111", script: "山间古寺",
  prompt: "水墨电影感", aspectRatio: "16:9", durationSeconds: 8, seed: null, parentJobId: null, changeNote: "", assetRefs: [] };
const context = () => require('./fixtures/provider-context.cjs').providerContext({
  job: { id: "22222222-2222-4222-8222-222222222222", model: "gpt-image-2", providerJobId: null },
});

test("generates GPT-Image-2 PNG output and registers it without exposing the key", async () => {
  let request;
  let registered;
  const provider = createOpenAIImageProvider({
    baseUrl: "https://api.openai.com/v1", apiKey: "sk-image-secret", model: "gpt-image-2",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
    readReference: async () => { throw new Error("unused"); },
    registerArtifact: async (file, options) => { registered = { bytes: await fs.readFile(file), options }; return { id: "artifact-1" }; },
  });
  const result = await provider.run(input, await context());
  assert.equal(request.url, "https://api.openai.com/v1/images/generations");
  assert.equal(request.init.headers.Authorization, "Bearer sk-image-secret");
  assert.deepEqual(JSON.parse(request.init.body), { model: "gpt-image-2", prompt: "水墨电影感", size: "1536x864", quality: "medium", output_format: "png", n: 1 });
  assert.deepEqual(registered.bytes, png);
  assert.equal(registered.options.jobId, (await context()).job.id);
  assert.deepEqual(result, { state: "succeeded", artifactId: "artifact-1" });
  assert.equal(JSON.stringify(result).includes("secret"), false);
});

test("uses the image edit endpoint when trusted reference snapshots are present", async (t) => {
  let request;
  const reference = Buffer.from("reference-bytes");
  const withReference = { ...input, assetRefs: [{
    assetId: "33333333-3333-4333-8333-333333333333", versionId: "44444444-4444-4444-8444-444444444444",
    type: "character", name: "法山", version: 1, continuityNote: "灰色僧衣", locked: true,
    image: { format: "png", mimeType: "image/png", width: 512, height: 512, sizeBytes: reference.length,
      sha256: require("node:crypto").createHash("sha256").update(reference).digest("hex") },
  }] };
  const provider = createOpenAIImageProvider({
    baseUrl: "https://gateway.example/v1", apiKey: "sk-image-secret", model: "gpt-image-2",
    fetchImpl: async (url, init) => { request = { url, init }; return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })); },
    readReference: async () => {
      const directory = await fs.mkdtemp("/tmp/donocraft-openai-reference-");
      t.after(() => fs.rm(directory, { recursive: true, force: true }));
      const file = `${directory}/reference.png`;
      await fs.writeFile(file, reference);
      return { file, mimeType: "image/png", sizeBytes: reference.length, sha256: withReference.assetRefs[0].image.sha256 };
    },
    registerArtifact: async () => ({ id: "artifact-2" }),
  });
  await provider.run(withReference, await context());
  assert.equal(request.url, "https://gateway.example/v1/images/edits");
  assert.ok(request.init.body instanceof FormData);
  assert.equal(request.init.body.get("model"), "gpt-image-2");
  assert.equal(request.init.body.get("size"), "1536x1024");
  assert.equal(request.init.body.getAll("image").length, 1);
  assert.equal(request.init.body.get("n"), "1");
});

test('both Image 2.5 models send their actual job model for text and reference requests', async t => {
  const directory = await fs.mkdtemp('/tmp/donocraft-image25-reference-');
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const reference = Buffer.from('trusted-reference');
  const file = `${directory}/reference.png`;
  await fs.writeFile(file, reference);
  const snapshot = { format: 'png', mimeType: 'image/png', width: 512, height: 512, sizeBytes: reference.length,
    sha256: require('node:crypto').createHash('sha256').update(reference).digest('hex') };
  const ref = { versionId: 'fixture-version', name: '场景', image: snapshot };
  for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
    for (const count of [0, 1, 2]) {
      let request;
      const provider = createOpenAIImageProvider({ baseUrl: 'https://gateway.example/v1', apiKey: 'fixture-image-key',
        fetchImpl: async (url, init) => { request = { url, init }; return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })); },
        readReference: async () => ({ file, ...snapshot }), registerArtifact: async () => ({ id: 'artifact-25' }) });
      const ctx = await context();
      ctx.job.model = model;
      await provider.run({ ...input, assetRefs: Array.from({ length: count }, () => ref) }, ctx);
      assert.equal(request.init.headers['Idempotency-Key'], ctx.job.id);
      if (count) {
        assert.ok(request.url.endsWith('/images/edits'));
        assert.equal(request.init.body.get('model'), model);
        assert.equal(request.init.body.get('size'), '1536x864');
        assert.equal(request.init.body.has('quality'), false);
        assert.equal(request.init.body.get('n'), '1');
        assert.equal(request.init.body.getAll(count === 1 ? 'image' : 'image[]').length, count);
      } else {
        assert.ok(request.url.endsWith('/images/generations'));
        assert.deepEqual(JSON.parse(request.init.body), { model, prompt: input.prompt, size: '1536x864', output_format: 'png', n: 1 });
      }
    }
  }
});

test('unconfirmed submissions are safe, non-retryable and distinct from input errors', async () => {
  let submissions = 0;
  const provider = createOpenAIImageProvider({ baseUrl: 'https://gateway.example/v1', apiKey: 'fixture-image-key',
    fetchImpl: async () => { submissions++; return new Response(JSON.stringify({ error: {
      code: 'image_generation_submission_unknown', message: 'Authorization: Bearer must-not-leak',
    } }), { status: 409 }); }, readReference: async () => null, registerArtifact: async () => ({ id: 'unused' }) });
  await assert.rejects(provider.run(input, await context()), error => error.code === 'service' && error.submissionUnknown &&
    !error.retryable && /尚未确认/.test(error.message) && !error.message.includes('must-not-leak'));
  assert.equal(submissions, 1);
});

test('oversized or invalid error bodies never expose upstream text', async () => {
  for (const [body, unknown] of [['not JSON', false], [JSON.stringify({ error: { code: 'image_generation_submission_unknown', message: 'x'.repeat(20 * 1024) } }), true]]) {
    const provider = createOpenAIImageProvider({ baseUrl: 'https://gateway.example/v1', apiKey: 'fixture-image-key',
      fetchImpl: async () => new Response(body, { status: 409 }), readReference: async () => null,
      registerArtifact: async () => ({ id: 'unused' }) });
    await assert.rejects(provider.run(input, await context()), error => error.code === 'service' && !error.retryable &&
      error.submissionUnknown === unknown && error.message.length <= 240);
  }
});

test("crops canonical edit output back to the requested 16:9 canvas", async () => {
  const image = await require("sharp")({ create: { width: 1536, height: 1024, channels: 4, background: "#111" } }).png().toBuffer();
  const output = await normalizeOutputAspect(image, "16:9");
  const metadata = await require("sharp")(output).metadata();
  assert.deepEqual({ width: metadata.width, height: metadata.height }, { width: 1536, height: 864 });
});

test("classifies authentication failures and rejects malformed image payloads", async () => {
  const provider = createOpenAIImageProvider({
    baseUrl: "https://api.openai.com/v1", apiKey: "sk-image-secret", model: "gpt-image-2",
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "secret upstream detail" } }), { status: 401 }),
    readReference: async () => null,
    registerArtifact: async () => ({ id: "unused" }),
  });
  await assert.rejects(provider.run(input, await context()), (error) => error.code === "auth" && !error.message.includes("upstream"));
  assert.throws(() => imageBytesFromResponse(Buffer.from('{"data":[]}')), /缺少有效图片/);
  assert.throws(() => imageBytesFromResponse(Buffer.from(JSON.stringify({ data: [{ b64_json: Buffer.from("not-png").toString("base64") }] }))), /格式无效/);
});
