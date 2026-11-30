import json
from pathlib import Path

source = json.loads(Path('input.json').read_text(encoding='utf-8'))
lines = [line.strip() for line in str(source.get('text', '')).splitlines() if line.strip()]
seconds = max(1, min(30, int(source.get('secondsPerLine', 3))))
def stamp(value):
    return f'{value // 3600:02}:{value // 60 % 60:02}:{value % 60:02},000'
result = '\n\n'.join(f'{i + 1}\n{stamp(i * seconds)} --> {stamp((i + 1) * seconds)}\n{line}' for i, line in enumerate(lines))
Path('subtitles.srt').write_text(result + '\n', encoding='utf-8')
print(f'已生成 {len(lines)} 条字幕；文本来自本次输入，没有读取项目目录。')
