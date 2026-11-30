const fs = require("node:fs/promises");
const path = require("node:path");

function isTrustedUrl(value, developmentUrl) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (!developmentUrl) return url.protocol === "donocraft:" && url.host === "app";
    const expected = new URL(developmentUrl);
    return url.origin === expected.origin;
  } catch {
    return false;
  }
}

async function resolveRendererFile(value, directory) {
  if (!isTrustedUrl(value)) return null;
  try {
    const pathname = decodeURIComponent(new URL(value).pathname);
    if (pathname.includes("\\") || pathname.includes("\0")) return null;
    const relative = pathname.replace(/^\/+/, "").replace(/\/$/, "") || "index.html";
    const target = path.extname(relative) ? relative : `${relative}.html`;
    const root = await fs.realpath(directory);
    const resolved = await fs.realpath(path.resolve(root, target));
    if (!resolved.startsWith(root + path.sep)) return null;
    return (await fs.stat(resolved)).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

module.exports = { isTrustedUrl, resolveRendererFile };
