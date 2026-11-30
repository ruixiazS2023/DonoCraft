// Plain UTF-8 documents from the frozen local export snapshot; no speech recognition.
function deliveryDocuments(snapshot, output) {
  const csv = value => { let text = String(value ?? ''); if (/^\s*[=+@-]/.test(text)) text = `'${text}`; return `"${text.replace(/"/g, '""')}"`; };
  const time = seconds => { const ms = Math.max(0, Math.round(seconds * 1000)); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  let cursor = 0;
  const cues = [], rows = [['顺序', '镜头', '标题', '成片入点秒', '成片出点秒', '视频版本', '原件入点秒', '原件出点秒', '配音版本', '配音镜头内入点秒', '审核', '审核备注']];
  for (const [index, clip] of snapshot.clips.entries()) {
    rows.push([index + 1, clip.number, clip.title, cursor.toFixed(3), (cursor + clip.playbackDuration).toFixed(3), clip.artifactId, clip.startSeconds.toFixed(3), clip.endSeconds.toFixed(3), clip.dubbing?.artifactId, clip.dubbing?.offsetSeconds.toFixed(3), clip.delivery?.reviewStatus, clip.delivery?.reviewNote]);
    const text = clip.dubbing?.text?.replace(/[<>]/g, char => char === '<' ? '＜' : '＞').replace(/\s+/g, ' ').trim();
    if (text) cues.push(`${cues.length + 1}\n${time(cursor + clip.dubbing.offsetSeconds)} --> ${time(Math.min(cursor + clip.playbackDuration, cursor + clip.dubbing.offsetSeconds + clip.dubbing.duration))}\n${text}\n`);
    cursor += clip.playbackDuration;
  }
  return {
    'shots.csv': `\ufeff${rows.map(row => row.map(csv).join(',')).join('\r\n')}\r\n`,
    ...(cues.length ? { 'subtitles-draft.srt': `${cues.join('\n')}\n` } : {}),
    'README.txt': `DonoCraft 本地交付整理\n\n成片：../${output.file}\n导出参数与校验：../${output.file}.json\n本包参数及原件映射：manifest.json\n镜头清单：shots.csv\n采用原件：sources/（完整保留，实际裁切见清单与参数）\n\n${cues.length ? 'subtitles-draft.srt 来自此次合成配音的已有文本，每段配音对应一条字幕，按已保存入点与实测时长排布。仅为字幕草稿，未逐字识别或强制对齐，请核对文字、换行与时间；没有烧录进成片。' : '此次未合成含文本的独立配音，未制作字幕；没有从视频原声自动识别字幕。'}\n\n本包包含当前导出采用的视频和实际合成配音原件、采用任务参数及审核备注。不含未采用历史、API密钥、服务连接设置、完整项目数据库、外部字体/音乐授权文件。项目内历史保持原样。此包用于交付追踪，不等同完整可恢复工程。版权文件、封面和发布文案仍需自行整理。\n`,
  };
}
module.exports = { deliveryDocuments };
