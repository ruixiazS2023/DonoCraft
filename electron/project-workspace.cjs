const fs = require("node:fs/promises");
const path = require("node:path");

const DEFAULT_PROJECTS_ROOT_NAME = "DonoCraftProjects";

function projectsRootPath(documentsPath) {
  if (typeof documentsPath !== "string" || !documentsPath.trim()) throw new Error("无法确定项目根目录");
  return path.join(path.resolve(documentsPath), DEFAULT_PROJECTS_ROOT_NAME);
}

async function ensureProjectsRoot(documentsPath) {
  const root = projectsRootPath(documentsPath);
  try {
    const info = await fs.lstat(root);
    if (info.isSymbolicLink()) throw new Error(`${DEFAULT_PROJECTS_ROOT_NAME} 不能是链接`);
    if (!info.isDirectory()) throw new Error(`${DEFAULT_PROJECTS_ROOT_NAME} 必须是文件夹`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.mkdir(root, { recursive: true });
  }
  return fs.realpath(root);
}

async function resolveNewProjectPath(selectedPath) {
  if (typeof selectedPath !== "string" || !selectedPath.trim()) throw new Error("项目路径不能为空");
  const candidate = path.resolve(selectedPath);
  let parent;
  try {
    parent = await fs.realpath(path.dirname(candidate));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    parent = path.resolve(path.dirname(candidate));
  }
  const normalizedCandidate = path.join(parent, path.basename(candidate));
  try {
    const info = await fs.lstat(candidate);
    if (info.isSymbolicLink()) throw new Error("新项目目录不能是链接");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return normalizedCandidate;
}

module.exports = { DEFAULT_PROJECTS_ROOT_NAME, projectsRootPath, ensureProjectsRoot, resolveNewProjectPath };
