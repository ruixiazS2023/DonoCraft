const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { PROJECT_FILE, DATABASE_FILE } = require("./project-store.cjs");

const internalNames = new Set([".donocraft", ".git", ".DS_Store", PROJECT_FILE, DATABASE_FILE, `${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`]);
const previewTypes = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska" };

class ProjectFiles {
  constructor(project) { this.project = project; this.importing = false; }

  async resolve(relative = "") {
    if (typeof relative !== "string" || relative.length > 4096 || relative.includes("\\") || relative.includes("\0") || path.isAbsolute(relative)) throw new Error("无效项目路径");
    const parts = relative ? relative.split("/") : [];
    if (parts.some((part) => !part || part === "." || part === ".." || internalNames.has(part))) throw new Error("无效项目路径");
    let current = await fs.realpath(this.project.rootPath);
    for (const part of parts) {
      current = path.join(current, part);
      const info = await fs.lstat(current);
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error("无法读取链接或特殊文件");
    }
    return current;
  }

  async list(relative = "") {
    const directory = await this.resolve(relative);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => !internalNames.has(entry.name) && (entry.isDirectory() || entry.isFile()))
      .map((entry) => {
        const mimeType = previewTypes[path.extname(entry.name).toLowerCase()] || null;
        return { name: entry.name, relativePath: [relative, entry.name].filter(Boolean).join("/"),
          kind: entry.isDirectory() ? "directory" : mimeType?.startsWith("image/") ? "image" : mimeType?.startsWith("video/") ? "video" : "file" };
      }).sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  }

  async preview(relative) {
    const file = await this.resolve(relative);
    const mimeType = previewTypes[path.extname(file).toLowerCase()];
    if (!mimeType || !(await fs.lstat(file)).isFile()) throw new Error("此文件不支持预览");
    return { file, mimeType };
  }

  async import(sources, relative, { assertCurrent = () => {} } = {}) {
    if (this.importing) throw new Error("正在导入文件");
    if (!Array.isArray(sources) || !sources.length || sources.length > 100) throw new Error("每次请选择 1 至 100 项");
    this.importing = true;
    const result = { imported: [], failures: [] };
    try {
      const directory = await this.resolve(relative);
      if (!(await fs.stat(directory)).isDirectory()) throw new Error("导入位置不是文件夹");
      for (const source of sources) {
        let destination;
        let owned = false;
        const name = path.basename(source);
        try {
          assertCurrent();
          if (internalNames.has(name)) throw new Error("此名称由项目使用");
          const info = await fs.lstat(source);
          if (!info.isFile() && !info.isDirectory()) throw new Error("不支持导入链接或特殊文件");
          const realSource = await fs.realpath(source);
          if (info.isDirectory() && (directory === realSource || directory.startsWith(realSource + path.sep))) throw new Error("不能把文件夹导入到它自身内部");
          const parsed = path.parse(name);
          for (let index = 0; index < 10000; index++) {
            const unique = index ? info.isDirectory() ? `${name} (${index})` : `${parsed.name} (${index})${parsed.ext}` : name;
            destination = path.join(directory, unique);
            assertCurrent();
            await this.resolve(relative);
            try {
              if (info.isDirectory()) await fs.mkdir(destination);
              else await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
              owned = true;
              break;
            } catch (error) { if (error.code !== "EEXIST") throw error; }
          }
          if (!owned) throw new Error("同名文件过多");
          if (info.isDirectory()) {
            // Never follow links while copying a user-selected folder.
            const copy = async (from, to) => {
              for (const entry of await fs.readdir(from, { withFileTypes: true })) {
                assertCurrent();
                const input = path.join(from, entry.name);
                const output = path.join(to, entry.name);
                const stat = await fs.lstat(input);
                if (stat.isDirectory()) { await fs.mkdir(output); await copy(input, output); }
                else if (stat.isFile()) await fs.copyFile(input, output, constants.COPYFILE_EXCL);
                else throw new Error("文件夹含有链接或特殊文件");
              }
            };
            await copy(source, destination);
          }
          assertCurrent();
          result.imported.push([relative, path.basename(destination)].filter(Boolean).join("/"));
        } catch (error) {
          if (owned) await fs.rm(destination, { recursive: true, force: true });
          result.failures.push({ name, error: error.message });
        }
      }
      return result;
    } finally { this.importing = false; }
  }
}

module.exports = { ProjectFiles };
