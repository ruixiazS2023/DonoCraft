const { safeMessage } = require('./generation-provider.cjs');
const actions = {
  ENOSPC: '磁盘空间不足，请释放空间后重试', EDQUOT: '磁盘配额不足，请释放空间后重试',
  EACCES: '没有读写权限，请检查目录权限或选择其他位置', EPERM: '操作被系统拒绝，请检查权限或文件占用',
  EROFS: '目录只读，请选择可写入的位置', EBUSY: '文件被占用，请关闭占用程序后重试',
  ENOENT: '文件或目录不存在，请重新选择或恢复原文件', EEXIST: '目标已存在，请选择新名称',
  ECONNRESET: '连接中断，请检查网络后重试', ECONNREFUSED: '连接被拒绝，请检查代理和网络',
  EAI_AGAIN: '域名解析暂时失败，请检查网络后重试', ENOTFOUND: '无法解析服务地址，请核对地址和网络',
  ETIMEDOUT: '连接超时，请检查网络后重试', UPDATE_SIZE_MISMATCH: '安装包大小不符，请重新下载',
  UPDATE_HASH_MISMATCH: '安装包校验不符，请重新下载',
  UPDATE_SIGNATURE_INVALID: '更新签名无效，已阻止安装；请等待有效发布后重新检查',
  UPDATE_MANIFEST_INVALID: '更新清单格式无效，请等待修复后重新检查',
  UPDATE_EMPTY_RESPONSE: '更新服务未返回完整数据，请检查网络后重试',
};
function systemErrorCode(error) {
  const codes = [error?.details?.systemCode, error?.code, error?.cause?.code, /net::(ERR_[A-Z_]+)/.exec(error?.message || '')?.[1]];
  return codes.find(code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code)) || '';
}
function operationError(error, fallback) {
  const code = systemErrorCode(error);
  const reason = actions[code] || (/^HTTP_\d{3}$/.test(code) ? `服务返回 HTTP ${code.slice(5)}，请稍后重试` : '');
  return safeMessage(`${fallback}${reason ? `：${reason}` : ''}${code ? `（${code}）` : ''}`);
}
function recordCleanupFailure(error, context) {
  // Cleanup is secondary to the result/error already produced by the operation.
  // Never replace that result, even when the diagnostic listener also fails.
  try { context?.recordDiagnostic?.({ code: 'storage', message: operationError(error, '临时文件清理失败，原任务结果保留'),
    details: { stage: 'register', causes: [{ layer: 'cleanup', systemCode: systemErrorCode(error) || 'CLEANUP_FAILED' }] } }); } catch {}
}
async function cleanupTemporary(directory, context) {
  try { await require('node:fs/promises').rm(directory, { recursive: true, force: true }); }
  catch (error) { recordCleanupFailure(error, context); }
}
module.exports = { operationError, systemErrorCode, recordCleanupFailure, cleanupTemporary };
