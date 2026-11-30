export type ScriptRange = { start: number; end: number };

export type ScriptScene = {
  title: string;
  explicit: boolean;
  titleStart: number;
  titleEnd: number;
  bodyStart: number;
  bodyEnd: number;
  contentStart: number;
  contentEnd: number;
};

export type ScriptChapter = {
  title: string;
  explicit: boolean;
  titleStart: number;
  titleEnd: number;
  start: number;
  end: number;
  scenes: ScriptScene[];
};

type Heading = { kind: 'chapter' | 'scene'; title: string; titleStart: number; titleEnd: number };

function headingFor(line: string, start: number): Heading | null {
  const markdown = /^(#{1,2})[ \t]+([^\r\n]*)$/.exec(line);
  if (markdown) {
    const spacing = /^[ \t]*/.exec(line.slice(markdown[1].length))?.[0].length || 0;
    const titleStart = start + markdown[1].length + spacing;
    return { kind: markdown[1].length === 1 ? 'chapter' : 'scene', title: markdown[2], titleStart, titleEnd: titleStart + markdown[2].length };
  }
  const chapter = /^第[一二三四五六七八九十百千万零〇两\d]{1,12}章(?:[\s·:：.、-].{1,60})?$/.test(line);
  const scene = /^(?:第[一二三四五六七八九十百千万零〇两\d]{1,12}场|场景[一二三四五六七八九十百千万零〇两\d]{1,12})(?:[\s·:：.、-].{1,60})?$/.test(line);
  if (!chapter && !scene) return null;
  return { kind: chapter ? 'chapter' : 'scene', title: line, titleStart: start, titleEnd: start + line.length };
}

function makeScene(title: string, explicit: boolean, titleStart: number, titleEnd: number, bodyStart: number): ScriptScene {
  return { title, explicit, titleStart, titleEnd, bodyStart, bodyEnd: bodyStart, contentStart: bodyStart, contentEnd: bodyStart };
}

export function parseScript(script: string): ScriptChapter[] {
  const chapters: ScriptChapter[] = [];
  let chapter: ScriptChapter = { title: '未分章', explicit: false, titleStart: 0, titleEnd: 0, start: 0, end: 0, scenes: [] };
  let scene = makeScene('正文', false, 0, 0, 0);
  const closeScene = (end: number, force = false) => {
    scene.bodyEnd = end;
    scene.contentStart = scene.bodyStart;
    scene.contentEnd = end;
    if (scene.explicit || chapter.explicit) {
      while (scene.contentStart < scene.contentEnd && script[scene.contentStart] === '\n') scene.contentStart++;
      while (scene.contentEnd > scene.contentStart && /[\r\n]/.test(script[scene.contentEnd - 1])) scene.contentEnd--;
    }
    if (scene.explicit || script.slice(scene.bodyStart, end).trim() || force) chapter.scenes.push(scene);
  };
  const closeChapter = (end: number) => {
    closeScene(end, !chapter.scenes.length);
    chapter.end = end;
    if (chapter.explicit || script.slice(chapter.start, end).trim()) chapters.push(chapter);
  };
  let offset = 0;
  for (const raw of script.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const line = raw.replace(/\r?\n$/, '');
    const heading = headingFor(line, offset);
    if (heading?.kind === 'chapter') {
      if (offset > 0) closeChapter(offset);
      chapter = { title: heading.title, explicit: true, titleStart: heading.titleStart, titleEnd: heading.titleEnd, start: offset, end: script.length, scenes: [] };
      scene = makeScene('章节正文', false, offset + raw.length, offset + raw.length, offset + raw.length);
    } else if (heading?.kind === 'scene') {
      if (offset > chapter.start || chapter.explicit) closeScene(offset);
      scene = makeScene(heading.title, true, heading.titleStart, heading.titleEnd, offset + raw.length);
    }
    offset += raw.length;
  }
  closeChapter(script.length);
  if (!chapters.length) chapters.push({ title: '未分章', explicit: false, titleStart: 0, titleEnd: 0, start: 0, end: script.length, scenes: [makeScene('正文', false, 0, 0, 0)] });
  return chapters;
}

export function replaceScriptText(script: string, ranges: Record<string, ScriptRange>, start: number, end: number, replacement: string) {
  const before = script.slice(start, end);
  let prefix = 0;
  while (prefix < before.length && prefix < replacement.length && before[prefix] === replacement[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < replacement.length - prefix && before[before.length - 1 - suffix] === replacement[replacement.length - 1 - suffix]) suffix++;
  const editStart = start + prefix;
  const removed = before.length - prefix - suffix;
  const inserted = replacement.length - prefix - suffix;
  const editEnd = editStart + removed;
  const delta = inserted - removed;
  const shift = (position: number, side: 'start' | 'end') => {
    if (editEnd <= position && (side === 'start' || editStart < position)) return position + delta;
    if (editStart >= position) return position;
    return editStart + (side === 'end' ? inserted : 0);
  };
  const nextScript = script.slice(0, start) + replacement + script.slice(end);
  const nextRanges: Record<string, ScriptRange> = {};
  for (const [id, range] of Object.entries(ranges)) {
    const next = { start: shift(range.start, 'start'), end: shift(range.end, 'end') };
    if (next.end > next.start && next.end <= nextScript.length) nextRanges[id] = next;
  }
  return { script: nextScript, scriptRanges: nextRanges };
}
