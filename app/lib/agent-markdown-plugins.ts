import type { Root, RootContent, Text } from 'mdast';
import type { VFile } from 'vfile';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';

// CJK boundaries are handled by the parser extensions, including nested inline
// content. This fallback only repairs plain, space-padded bold pairs.
function remarkPaddedStrong() {
  return (tree: Root, file: VFile) => {
    const source = String(file);
    function visit(parent: Root | RootContent) {
      if (!('children' in parent)) return;
      const children: RootContent[] = [];
      for (const node of parent.children) {
        if (node.type !== 'text') {
          visit(node);
          children.push(node);
          continue;
        }
        const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
        // Decoded escapes/entities must never become new formatting.
        if (raw !== node.value) {
          children.push(node);
          continue;
        }
        let cursor = 0;
        const text = (value: string): Text => ({ type: 'text', value });
        for (const match of node.value.matchAll(/(?<!\*)\*\*([^*\r\n]+)\*\*(?!\*)/g)) {
          const inner = match[1];
          if (!/^[ \t]|[ \t]$/.test(inner) || !inner.trim()) continue;
          const leading = inner.match(/^[ \t]*/)?.[0] || '';
          const trailing = inner.match(/[ \t]*$/)?.[0] || '';
          children.push(text(node.value.slice(cursor, match.index) + leading));
          children.push({ type: 'strong', children: [text(inner.trim())] });
          children.push(text(trailing));
          cursor = match.index + match[0].length;
        }
        children.push(cursor ? text(node.value.slice(cursor)) : node);
      }
      // Only text nodes become phrasing nodes; block structure stays intact.
      parent.children = children as typeof parent.children;
    }
    visit(tree);
  };
}

// Keep this order: the CJK strikethrough extension must override GFM's tokenizer.
export const agentMarkdownPlugins = [remarkGfm, remarkCjkFriendly, remarkCjkStrikethrough, remarkPaddedStrong];
