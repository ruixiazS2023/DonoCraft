# DonoCraft

[English](README.en.md) · [示例项目](examples/night-train/README.md) · [问题反馈](SUPPORT.md)

DonoCraft 是本地优先的桌面 AI 视频工作台。与 Dono 一起整理剧本和镜头，核对修改方案与生成费用，保留候选版本，再预览和导出选定成片。项目保存在本地，模型服务由你配置。

## 从源码启动

需要 [Node.js](https://nodejs.org/) **22.23.2**（见 `.node-version`）。预览和导出还需要 FFmpeg 与 FFprobe。macOS 可用 Homebrew 安装到预设搜索路径，也可以构建仓库固定版本。Windows 开发者可将 `ffmpeg.exe` 和 `ffprobe.exe` 放入 `build/media/`，具体见 [构建说明](docs/BUILD.md)。

```sh
npm ci
node node_modules/electron/install.js
npm run desktop
```

从源码启动后可离线新建项目。用 [《夜车》示例](examples/night-train/README.md) 可以在不调用模型的情况下走通导入、选版和导出。也可以在左侧「插件 → 安装」安装并启用编剧工作室，再从制作画布标签栏的「+」打开工作区和创作笔记。

## 模型、文件和更新

- 在「全局设置 → 模型服务」配置你自己的接口、模型与 API Key。Dono 对话和生成可能产生模型服务费用，生成提交前由你确认。
- 项目文件保存在本地目录。远程模型会接收本次所需的上下文和素材。API Key 保存在本机应用配置中，分享配置、截图和日志前请先脱敏。
- 模型直接读取本地原视频时，需要你自己的 [私有 R2 存储](docs/MEDIA_STORAGE_ADAPTER.md#桌面本地视频)。本地剪辑、预览、导出以及仅使用本地抽帧的流程无需 R2。
- 源码构建默认关闭应用更新源。官网目前提供的旧安装包按其原版本规则运行。 [官网安装说明](https://www.donocraft.com/install.html)

## 开发与许可

```sh
npm run typecheck
npm test
npm run desktop:host-smoke
```

参见[构建说明](docs/BUILD.md)、[贡献说明](CONTRIBUTING.md)和[安全问题报告说明](SECURITY.md)。DonoCraft 自有源码及示例适用 [MIT](LICENSE)。品牌和第三方组件见 [NOTICE](NOTICE.md)。
