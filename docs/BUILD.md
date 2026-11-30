# 桌面开发与构建

## 运行环境

使用 `.node-version` 里的 Node.js 版本，安装锁定依赖。桌面开发验收覆盖 macOS Apple Silicon 与 Windows x64。

```sh
npm ci
node node_modules/electron/install.js
npm run desktop
```

`npm run desktop` 先生成 Cordis 宿主模块与 Next.js 静态页面，再启动 Electron。热更新时分别运行 `npm run dev` 与 `npm run desktop:dev`。浏览器可检查页面渲染，项目文件操作由 Electron 提供。

## 媒体工具

本地开发优先读取 `build/media/`，再尝试 `/opt/homebrew/bin`、`/usr/local/bin`、`/usr/bin`。macOS 可运行 `brew install ffmpeg`。Windows 将可执行文件放入 `build/media/`。工具缺失时可以打开项目，导入媒体、代理和导出需要工具。

构建供自己使用的 macOS ARM64 安装包时，需要 Xcode Command Line Tools 和 `pkg-config`。执行 `npm run desktop:package`。Windows x64 的媒体工具需按 [Windows 媒体构建脚本](../scripts/build-media-windows.sh) 的环境准备后构建。包的媒体源码、许可证和对应版本应按[第三方组件声明](../packaging/THIRD_PARTY_NOTICES.md)处理。源码仓库不分发官方签名密钥。

下载官网的旧包与本仓库源码构建属于不同版本。源码默认无更新源，只有自行配置的发布方才应设置更新地址和对应的公开验证公钥。

## 验证

```sh
npm run typecheck
npm test
npm run build
npm run desktop:host-smoke
node electron/onboarding-smoke.cjs
node electron/video-export-smoke.cjs
```

桌面冒烟使用隔离项目和模拟模型。确需原视频上传给远程模型时，见 [R2 配置](MEDIA_STORAGE_ADAPTER.md#桌面本地视频)。
