const { operationError, systemErrorCode } = require('./operation-error.cjs');
const semver = require('semver');
const { parseReleaseManifest } = require('../shared/release-manifest.cjs');
const { publicHttpsUrl } = require('../shared/public-https-url.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { verifyRelease, publicKey } = require('../shared/update-signature.cjs');

function validateRelease(input, manifestUrl) {
  const manifest = parseReleaseManifest(input);
  const source = publicHttpsUrl(manifestUrl);
  const prefix = source.pathname.slice(0, source.pathname.lastIndexOf('/') + 1);
  for (const artifact of manifest.artifacts) {
    const target = publicHttpsUrl(artifact.url);
    if (target.origin !== source.origin || !target.pathname.startsWith(prefix) ||
        decodeURIComponent(target.pathname.split('/').at(-1)) !== artifact.fileName) {
      throw new Error('安装包必须位于更新源同域目录下且文件名一致');
    }
  }
  return manifest;
}

class AppUpdates {
  constructor({ version, manifestUrl = null, platform = process.platform, arch = process.arch,
    fetchImpl = fetch, now = Date.now, timeoutMs = 10000, maxBytes = 65536,
    cacheDirectory, signingPublicKey = publicKey, installer, onChange = () => {}, downloadTimeoutMs = 30 * 60 * 1000 }) {
    if (!semver.valid(version)) throw new Error('无效的当前版本');
    this.version = version; this.manifestUrl = manifestUrl; this.platform = platform; this.arch = arch;
    this.fetch = fetchImpl; this.now = now; this.cacheDirectory = cacheDirectory;
    this.signingPublicKey = signingPublicKey; this.installer = installer; this.onChange = onChange;
    this.downloadTimeoutMs = downloadTimeoutMs; this.downloadPending = null; this.controller = null; this.downloaded = null;
    this.timeoutMs = timeoutMs; this.maxBytes = maxBytes;
    this.lastAttempt = null; this.pending = null; this.artifact = null;
    this.state = this.result(manifestUrl ? 'idle' : 'unconfigured', manifestUrl ? '尚未检查更新' : '更新源尚未配置');
  }
  result(status, message, extra = {}) {
    return { status, message, currentVersion: this.version, latestVersion: null, notes: [], artifact: null, checkedAt: null,
      downloadedBytes: 0, progress: 0, installationError: this.installationError || null, ...extra };
  }
  update(extra) { this.state = { ...this.state, ...extra }; try { this.onChange(this.state); } catch {} return this.state; }
  getStatus() { return this.pending || (this.lastAttempt === null ? this.check() : Promise.resolve(this.state)); }
  check() {
    if (this.downloadPending || ['ready', 'installing'].includes(this.state.status)) return Promise.resolve(this.state);
    if (this.pending) return this.pending;
    if (this.lastAttempt !== null && this.now() - this.lastAttempt < 60000) return Promise.resolve(this.state);
    this.lastAttempt = this.now();
    this.pending = this.perform().finally(() => { this.pending = null; });
    return this.pending;
  }
  async perform() {
    this.artifact = null;
    if (!this.manifestUrl) return (this.state = this.result('unconfigured', '更新源尚未配置'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      publicHttpsUrl(this.manifestUrl);
      const response = await this.fetch(this.manifestUrl, { redirect: 'error', credentials: 'omit',
        cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok || response.redirected || !response.body) throw Object.assign(new Error('更新服务不可用'), { code: `HTTP_${response.status}` });
      if (Number(response.headers.get('content-length')) > this.maxBytes) throw new Error('清单过大');
      const reader = response.body.getReader();
      const chunks = []; let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > this.maxBytes) throw new Error('清单过大');
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      let manifest;
      try { manifest = validateRelease(JSON.parse(Buffer.concat(chunks).toString('utf8')), this.manifestUrl); }
      catch { throw Object.assign(new Error('更新清单无效'), { code: 'UPDATE_MANIFEST_INVALID' }); }
      const extra = { latestVersion: manifest.version, notes: manifest.notes, checkedAt: new Date(this.now()).toISOString() };
      if (!manifest.version) return (this.state = this.result('unpublished', '尚无已发布版本', extra));
      // Stable builds do not offer preview versions. Preview builds may move to newer previews or stable.
      if (!semver.gt(manifest.version, this.version) || (!semver.prerelease(this.version) && semver.prerelease(manifest.version))) {
        return (this.state = this.result('current', '当前已是最新可用版本', extra));
      }
      const signatureUrl = new URL(`releases/${manifest.version}/release.sig`, this.manifestUrl).href;
      const signatureResponse = await this.fetch(signatureUrl, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal });
      if (!signatureResponse.ok || signatureResponse.redirected || !signatureResponse.body) throw Object.assign(new Error('更新签名不可用'), { code: `HTTP_${signatureResponse.status}` });
      const signatureChunks = []; let signatureBytes = 0;
      for await (const chunk of signatureResponse.body) {
        signatureBytes += chunk.byteLength;
        if (signatureBytes > 1024) throw new Error('更新签名过大');
        signatureChunks.push(Buffer.from(chunk));
      }
      try { verifyRelease(manifest, Buffer.concat(signatureChunks).toString('utf8'), this.signingPublicKey); }
      catch { throw Object.assign(new Error('更新签名无效'), { code: 'UPDATE_SIGNATURE_INVALID' }); }
      const platform = this.platform === 'darwin' ? `mac-${this.arch}` : this.platform === 'win32' ? `windows-${this.arch}` : '';
      const choices = manifest.artifacts.filter(item => item.platform === platform);
      this.artifact = choices.find(item => item.format === (this.platform === 'darwin' ? 'zip' : 'exe')) || null;
      if (!this.artifact) return (this.state = this.result('unsupported', '有新版本，但暂未提供当前平台安装包', extra));
      return (this.state = this.result('available', '发现新版本，可以在应用内下载更新', { ...extra, artifact: this.artifact }));
    } catch (error) {
      return (this.state = this.result('error', operationError(error, '检查更新失败；可在60秒后重试')));
    } finally { clearTimeout(timer); controller.abort(); }
  }
  download() {
    if (this.downloadPending) return this.downloadPending;
    if (!['available', 'download-error'].includes(this.state.status) || !this.artifact || !this.cacheDirectory) {
      return Promise.reject(new Error('没有已验证的可用更新'));
    }
    this.downloadPending = this.performDownload().finally(() => { this.downloadPending = null; this.controller = null; });
    return this.downloadPending;
  }
  async performDownload() {
    const artifact = { ...this.artifact };
    this.controller = new AbortController();
    const controller = this.controller;
    const timer = setTimeout(() => controller.abort(), this.downloadTimeoutMs);
    let directory, file;
    this.update({ status: 'downloading', message: '正在下载更新，可继续制作', progress: 0, downloadedBytes: 0 });
    try {
      await fs.mkdir(this.cacheDirectory, { recursive: true, mode: 0o700 });
      directory = await fs.mkdtemp(path.join(this.cacheDirectory, 'download-'));
      const destination = path.join(directory, artifact.fileName);
      const response = await this.fetch(artifact.url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal });
      if (!response.ok || response.redirected || !response.body) throw Object.assign(new Error('下载失败'), { code: `HTTP_${response.status}` });
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== artifact.sizeBytes) throw Object.assign(new Error('大小不符'), { code: 'UPDATE_SIZE_MISMATCH' });
      file = await fs.open(destination, 'wx', 0o600);
      const hash = createHash('sha256'); let size = 0, lastProgress = -1;
      for await (const chunk of response.body) {
        controller.signal.throwIfAborted(); size += chunk.byteLength;
        if (size > artifact.sizeBytes) throw Object.assign(new Error('大小不符'), { code: 'UPDATE_SIZE_MISMATCH' });
        hash.update(chunk); await file.writeFile(chunk);
        const progress = Math.floor(size * 100 / artifact.sizeBytes);
        if (progress !== lastProgress) {
          lastProgress = progress; this.update({ progress, downloadedBytes: size });
        }
      }
      controller.signal.throwIfAborted();
      this.update({ status: 'verifying', message: '正在校验更新包' });
      if (size !== artifact.sizeBytes) throw Object.assign(new Error('大小不符'), { code: 'UPDATE_SIZE_MISMATCH' });
      if (hash.digest('hex') !== artifact.sha256) throw Object.assign(new Error('校验失败'), { code: 'UPDATE_HASH_MISMATCH' });
      await file.sync(); await file.close(); file = null;
      this.downloaded = { file: destination, artifact, version: this.state.latestVersion };
      return this.update({ status: 'ready', message: '更新已下载并通过校验，重启即可安装', progress: 100 });
    } catch (error) {
      await file?.close().catch(() => {});
      let cleanup = '';
      if (directory) try { await fs.rm(directory, { recursive: true, force: true }); }
      catch (cleanupError) { cleanup = `；临时文件清理未完成（${systemErrorCode(cleanupError) || 'unknown'}），不影响重新下载`; }
      this.downloaded = null;
      return this.update({ status: this.cancelled ? 'available' : 'download-error', progress: 0, downloadedBytes: 0,
        message: (this.cancelled ? '已取消下载，稍后可以重新下载' : operationError(error, '更新下载或校验失败，请重试')) + cleanup });
    } finally { clearTimeout(timer); controller.abort(); this.cancelled = false; }
  }
  async cancelDownload() {
    if (!this.controller || this.state.status !== 'downloading') return this.state;
    this.cancelled = true; this.controller.abort();
    await this.downloadPending;
    return this.state;
  }
  async install() {
    if (this.state.status !== 'ready' || !this.downloaded || !this.installer) throw new Error('请先下载更新');
    this.update({ status: 'installing', message: '正在准备安装更新…' });
    try { await this.installer(this.downloaded); }
    catch (error) {
      let cleanup = '';
      if (error.code === 'UPDATE_PACKAGE_INVALID') {
        try { await fs.rm(path.dirname(this.downloaded.file), { recursive: true, force: true }); }
        catch (failure) { cleanup = `；临时安装包清理未完成（${systemErrorCode(failure) || 'CLEANUP_FAILED'}），可重新下载`; }
        this.downloaded = null;
      }
      this.update({ status: this.downloaded ? 'ready' : 'download-error', message: (error.message || '更新未安装，请重试') + cleanup }); throw error;
    }
    return this.state;
  }
}

module.exports = { AppUpdates, publicHttpsUrl, validateRelease };
