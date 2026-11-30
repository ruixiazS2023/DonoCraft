# DonoCraft

[简体中文](README.md) · [Sample project](examples/night-train/README.md) · [Support](SUPPORT.md)

DonoCraft is a local-first desktop workspace for AI video production. Work with Dono on scripts and shots, review proposals and generation costs, compare takes, and export a chosen cut. Projects live on your machine and you configure your own model providers.

## Run from source

Use [Node.js](https://nodejs.org/) **22.23.2**. FFmpeg and FFprobe are required for media preview and export. On macOS you can use Homebrew or build the pinned media tools. For Windows development, put `ffmpeg.exe` and `ffprobe.exe` into `build/media/`. See the [build guide](docs/BUILD.md).

```sh
npm ci
node node_modules/electron/install.js
npm run desktop
```

Create projects offline and try the [Night Train sample](examples/night-train/README.md) with no model calls. To try plugins, install the bundled Screenwriter Studio from the Plugins panel and open it with the canvas tab bar's plus menu.

## Models and data

Enter your own endpoint, model, and API key in Settings. Providers may charge for conversation and generation. Review the generation request before confirming. Projects are stored locally. Remote providers receive the context and assets needed for a request. Keep your local API key configuration private.

Workflows that send original video to a model use your own [private R2 storage](docs/MEDIA_STORAGE_ADAPTER.md#桌面本地视频). Local editing, preview, and export work without R2. Source builds ship with the update feed disabled. Previously published installers follow their original version rules.

Run `npm run typecheck`, `npm test`, and `npm run desktop:host-smoke` for development checks. DonoCraft's own source and examples are [MIT](LICENSE). See [NOTICE](NOTICE.md) for branding and third-party materials.
