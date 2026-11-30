# 第三方组件与媒体源码

DonoCraft 使用 Electron（MIT）、better-sqlite3（MIT）、OpenAI Agents SDK（MIT）、Zod（MIT）及其依赖。前端包含 Next.js、React、React DOM、Lucide 和 XYFlow 等组件。各组件许可保留在应用资源的 licenses/javascript 与 app.asar 中；licenses/javascript 也保留构建工具的许可，但不包含工具代码。Electron 和 Chromium 许可位于 licenses/Electron-LICENSE 和 licenses/LICENSES.chromium.html。

画布排布使用未经修改的 elkjs 0.12.0，按 Eclipse Public License 2.0 使用及分发。许可全文随组件保留在 licenses/javascript/elkjs/LICENSE.md。对应源码可从 https://github.com/kieler/elkjs/tree/0.12.0 获取；其生成的布局引擎来源于 Eclipse Layout Kernel，对应源码为 https://github.com/eclipse-elk/elk/tree/v0.12.0 。DonoCraft 的业务分区和布局适配不修改上游实现。

附件图片解码与缩放使用 sharp（Apache-2.0）及动态链接的 libvips（LGPL-3.0-or-later）。libvips 与其图像库依赖的许可和源码来源见应用内 @img/sharp-libvips 对应平台包的 README 与 versions.json，以及 https://github.com/lovell/sharp-libvips 和 https://github.com/libvips/libvips；这些组件未作修改。

媒体处理通过独立子进程执行 FFmpeg 8.0.1 和 x264（固定提交见 media/manifest.json）。此构建启用 GPL 和 libx264，不启用 nonfree 或 version3，按 GPL-2.0-or-later 分发。许可全文位于 media/COPYING.GPLv2、media/FFmpeg-LICENSE.md、media/x264-COPYING。这些程序不提供任何担保。

完整的对应上游源码归档随安装包放在 Contents/Resources/media-sources/，校验值、构建脚本和构建参数随包提供。源码未作修改。将两个归档放入该目录下新建的 build/media-sources/ 后，可在 Apple Silicon Mac 上执行 node scripts/build-media-tools.cjs 重建；需要 Xcode Command Line Tools、Node.js 和 pkg-config。此脚本仅用于开发构建，最终用户不需要安装任何开发工具。

上游：https://ffmpeg.org/ 和 https://code.videolan.org/videolan/x264 。本说明不授予额外的编解码专利权。

宿主服务组合纳入 Cordis 4.1.0 和 cosmokit 1.9.0（MIT，Shigma），来源为 https://github.com/deepseek-ai/deepseek-harness/tree/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/vendor 。源码与原许可未经修改，本地包身份为 @donocraft/cordis 和 @donocraft/cosmokit。二者由本仓库源码编译为 app.asar/electron/host-runtime/generated/cordis.mjs，不从 npm 或网络加载框架；许可全文位于 licenses/cordis/LICENSE 与 licenses/cosmokit/LICENSE。仅使用核心服务/生命周期能力，未引入 Harness 应用或 loader。
