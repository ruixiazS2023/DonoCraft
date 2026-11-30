# cosmokit 本地差异

2026-11-05，Asia/Shanghai（UTC+08:00）；对应首次接入提交可通过本文件的 Git 历史定位。

- 源码、LICENSE 与 README 无修改；README 第 18 行的上游尾空格保留，以便哈希对照，不为格式检查改写来源文件。
- 包身份改为私有 `@donocraft/cosmokit`，保留原版本 `1.9.0`、仓库、作者及 MIT 归属，移除 publishConfig。main/types/exports 指向纳入的 TypeScript 源码，files 只列源码和许可；未安装为 npm 工作区包，也不直接在 Node 中执行这些 TypeScript。
- 此包只通过 Cordis 构建别名参与主进程 bundle，没有独立 lib 产物，也不成为远程运行依赖。

共同编译配置在 `vendor/tsconfig.json`。仅 vendor 匹配上游的 noImplicitAny/noImplicitThis/strictFunctionTypes 设置，业务代码严格设置不变。打包使用根项目 esbuild 0.28.2（MIT），构建时核对上游清单中除 package.json 外的所有文件 SHA-256；任何源码改动都必须连同差异说明及经过审核的完整性记录一起提交，不能静默绕过校验。

验证：Node 22.23.2 运行/生命周期检查、项目类型检查和 Next 构建已通过。真实 Electron、包内资源与回归结果以阶段 0 实施记录为准，不把本地包名视为已发布的 npm 包。
