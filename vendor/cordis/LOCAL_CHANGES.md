# cordis 本地差异

2026-11-05，Asia/Shanghai（UTC+08:00）；对应首次接入提交可通过本文件的 Git 历史定位。

- 源码、LICENSE 与 README 无修改。
- 包身份改为私有 `@donocraft/cordis`，保留原版本 `4.1.0`、仓库、作者及 MIT 归属，移除 publishConfig。main/types/exports 指向纳入的 TypeScript 源码，files 只列源码和许可；未安装为 npm 工作区包，也不直接在 Node 中执行这些 TypeScript。
- Cordis 的 cosmokit 依赖描述改为本地 `file:../cosmokit`；删除未采用的可选 loader/include peer 和未纳入的 CLI bin 声明。构建直接从源码入口打包，并将原始 `@deepseek-ai/cosmokit` import 映射至本地源码，因此无需改写上游源码。
- `@standard-schema/spec` 1.1.0 为类型依赖，由根项目锁定为 devDependency，运行产物没有外部 import。

共同编译配置在 `vendor/tsconfig.json`。仅 vendor 匹配上游的 noImplicitAny/noImplicitThis/strictFunctionTypes 设置，业务代码严格设置不变。打包使用根项目 esbuild 0.28.2（MIT），构建时核对上游清单中除 package.json 外的所有文件 SHA-256；任何源码改动都必须连同差异说明及经过审核的完整性记录一起提交，不能静默绕过校验。

验证：Node 22.23.2 运行/生命周期检查、项目类型检查和 Next 构建已通过。真实 Electron、包内资源与回归结果以阶段 0 实施记录为准，不把本地包名视为已发布的 npm 包。
