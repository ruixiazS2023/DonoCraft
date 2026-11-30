const fs = require("node:fs");
const { thumbnail } = require('./thumbnail-cache.cjs');
const { Readable } = require("node:stream");

async function assetResponse(asset, request) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const stat = await fs.promises.stat(asset.file);
  if (!stat.isFile() || stat.size !== asset.sizeBytes) throw new Error("Reference image unavailable");
  if (new URL(request.url).searchParams.get('thumbnail') === '1') {
    const body = await thumbnail(asset);
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: {
      'Content-Type': 'image/webp', 'Content-Length': String(body.length),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ETag: `"${asset.sha256}-640-webp"`,
    } });
  }
  const headers = {
    "Content-Type": asset.mimeType,
    "Content-Length": String(stat.size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ETag: `"${asset.sha256}"`,
  };
  const body = request.method === "HEAD" ? null : Readable.toWeb(fs.createReadStream(asset.file));
  return new Response(body, { status: 200, headers });
}

module.exports = { assetResponse };
