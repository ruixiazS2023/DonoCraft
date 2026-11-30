# 媒体存储服务

可选的 `media-api` 是独立图片存储服务，读取调用方提供的 R2 配置。桌面无需运行此服务即可打开项目、编辑和导出。

## 适配器边界

`media-api/storage-adapter.cjs` 定义对象存储端口，`storage-adapter-factory.cjs` 根据 `DONOCRAFT_STORAGE_PROVIDER` 选择实现，当前实现为 `R2StorageAdapter`。业务层只依赖以下操作：

- `putObject({ key, body, contentType, sha256 })`
- `createReadUrl({ key, expiresIn })`
- `deleteObject({ key })`

后续接入阿里云 OSS、腾讯云 COS 或火山 TOS 时，只新增适配器并在工厂注册提供商，`MediaService` 和 HTTP 接口不变。

## 本地启动

复制 `media-api/.env.example` 为本地环境文件，并填入平台自己的对象存储凭证。当前示例使用 R2；环境文件只在后端进程使用，不能提交到 Git，也不能放进前端构建产物。

```bash
cp media-api/.env.example media-api/.env.local
npm run media:dev
```

`npm run media:dev` 会自动加载 `media-api/.env.local`；部署到服务器时改用平台的环境变量或 Secret，不要把环境文件上传到服务器仓库。

服务默认监听 `127.0.0.1:8787`：

- `GET /healthz`：健康检查
- `POST /v1/media/upload`：上传图片。需要 `Authorization: Bearer ...`、`X-DonoCraft-Project` 和图片 `Content-Type`，仅支持 PNG/JPEG/WebP，默认最大 20 MiB。
- `POST /v1/media/read-url`：为当前项目对象生成短期 HTTPS 读取地址。

上传成功后返回 `assetId`、对象路径、SHA-256、大小和 15 分钟临时 URL。R2 桶可以保持私有，视频模型读取的是临时地址。

## 安全边界

- R2 Access Key 和 Secret Access Key 只存在后端环境变量或部署平台 Secret 中。
- 项目标识和对象路径经过白名单校验，服务不会接受用户提供的任意路径。
- 上传内容限制 MIME、大小和 SHA-256；服务生成对象名，不使用原始文件名作为路径。
- 临时读取地址最长 1 小时，默认 15 分钟。
- 该服务当前只解决媒体上传和读取地址；模型提交、任务轮询和项目元数据仍由现有桌面端负责，后续再接入统一后端任务服务。

## 桌面本地视频

桌面主进程复用私有 R2 适配器。从设置了以下环境变量的进程启动 DonoCraft：

- `DONOCRAFT_R2_ENDPOINT` 为 R2 S3 API 的 HTTPS Endpoint。
- `DONOCRAFT_R2_BUCKET` 为私有桶名。
- `DONOCRAFT_R2_ACCESS_KEY_ID` 和 `DONOCRAFT_R2_SECRET_ACCESS_KEY` 为仅限该桶的对象读写凭据。

配置用于视频生视频、视频参考和需要原视频的画面理解。提交后上传已验证的 MP4/MOV 文件，模型读取有效期为一小时的签名链接。为 `donocraft/video-inputs/` 前缀设置对象生命周期规则，例如一天后删除。图片生视频和本地抽帧无需该配置。桌面直接连接 R2，独立的图片 `media-api` 服务可以另行运行。
