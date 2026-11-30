# cosmokit 来源记录

纳入时间：2026-11-05，Asia/Shanghai（UTC+08:00）。

- 仓库：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness/tree/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/vendor/cosmokit)
- 固定提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`；原始路径：`vendor/cosmokit`；包版本：`1.9.0`。
- 许可证：MIT，版权归属保留在原始 `LICENSE` 中。
- 逐文件清单、上游 Git blob 和原始 SHA-256 见 [upstream.json](./upstream.json)。下载时逐一核对 Git blob；源码、许可及 README 保持上游原始字节。
- 上游 package.json 原文哈希也记录在清单中；本地包元数据有明确修改，见 [LOCAL_CHANGES.md](./LOCAL_CHANGES.md)。

选择此固定版本是为了复用 Harness 已管理的 Cordis 核心及其小型依赖，避免重写通用服务容器；未导入 Harness 应用、Agent Loop、loader、HMR 或工作区。实际维护与验收见 [阶段 0 实施记录](../../docs/CORDIS_STAGE0.md)。

升级流程：单独固定目标 SHA，比较全部纳入文件、依赖和安全公告，审核本地差异后再更新清单；重跑构建、类型检查、生命周期、真实 Electron 与打包回归。不跟踪移动分支，不在安装或运行时下载框架。
