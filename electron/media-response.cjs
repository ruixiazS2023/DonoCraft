const fs = require("node:fs");
const { Readable } = require("node:stream");

async function mediaResponse(file, request, mimeType = "video/mp4") {
  if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
  const { size } = await fs.promises.stat(file);
  const headers = { "Content-Type": mimeType, "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
  if (!size) return new Response(null, { status: 200, headers: { ...headers, "Content-Length": "0" } });
  let start = 0;
  let end = size - 1;
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    if (!match[1]) start = Math.max(0, size - Number(match[2]));
    else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  headers["Content-Length"] = String(end - start + 1);
  return new Response(request.method === "HEAD" ? null : Readable.toWeb(fs.createReadStream(file, { start, end })), { status: range ? 206 : 200, headers });
}
module.exports = { mediaResponse };
