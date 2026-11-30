"use client";

import { useUiTranslation } from "./ui-language-provider";
import { createContext, memo, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { agentMarkdownPlugins } from '../lib/agent-markdown-plugins';
import { ArrowRight, FileImage, Film, PanelsTopLeft } from 'lucide-react';
import { parseAgentReference, replyReferences, type AgentReference } from '../lib/agent-references';
import { useAgentObjectReferences } from './use-agent-object-references';
import { useWorkspace } from './workspace-provider';

function ReferencePreview({ url, kind, title }: { url: string; kind: string; title: string }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (failed) return <p className="agent-reference-unavailable" role="status">{t("预览不可用，可点击卡片查看项目记录")}</p>;
  return kind === 'image' ? <img src={url} alt={title} loading="lazy" onError={() => setFailed(true)} />
    : kind === 'audio' ? <audio src={url} controls preload="metadata" aria-label={title} onError={() => setFailed(true)} />
    : <video src={url} controls preload="metadata" aria-label={title} onError={() => setFailed(true)} />;
}

// Resolve model references against this project's records; preview URLs never come from model text.
export function AgentMarkdown({ children, onReveal }: { children: string; onReveal?: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const refs = useMemo(() => replyReferences(children), [children]);
  const objects = useAgentObjectReferences(refs);
  const resolve = objects.resolve;
  const reveal = (ref: AgentReference) => objects.reveal(ref, onReveal);
  const nodeIds = new Set(refs.filter(ref => ref.kind === 'node' && resolve(ref).exists).map(ref => ref.id));
  const edges = ws.workflow.edges.filter(edge => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  return <div className="agent-markdown">
    <ReferenceContext.Provider value={{ resolve, reveal }}><MarkdownBody>{children}</MarkdownBody></ReferenceContext.Provider>
    {refs.length > 0 && <section className="agent-reply-references" aria-label={t("回复引用的项目内容")}>{refs.map(ref => {
      const value = resolve(ref);
      return <article key={ref.key} className="agent-reference-card" data-reference={ref.key}>
        <button type="button" disabled={!value.exists} onClick={() => reveal(ref)} aria-label={t("定位引用：{{value0}}", { value0: value.title })} title={`${value.title} · ${t(value.detail)}`}>
          {ref.kind === 'node' ? <PanelsTopLeft size={16} /> : ref.kind === 'media' || value.kind === 'image' ? <FileImage size={16} /> : <Film size={16} />}<span><strong>{value.title}</strong><small>{t(value.detail)}</small></span><ArrowRight size={14} />
        </button>
        {value.preview && <ReferencePreview url={value.preview} kind={value.kind || 'video'} title={value.title} />}
      </article>;
    })}</section>}
    {edges.length > 0 && <div className="agent-reference-relations" aria-label={t("引用节点的画布连接")}>{edges.slice(0, 20).map(edge => <div key={edge.id}><span>{ws.workflow.nodes.find(node => node.id === edge.source)?.data.label}</span><ArrowRight size={16} /><span>{ws.workflow.nodes.find(node => node.id === edge.target)?.data.label}</span></div>)}</div>}
  </div>;
}

const ReferenceContext = createContext<{
  resolve: (reference: AgentReference) => { exists: boolean; title: string; detail: string };
  reveal: (reference: AgentReference) => void;
} | null>(null);
function ReferenceChip({ reference, children }: { reference: AgentReference; children?: ReactNode }) {
  const { t } = useUiTranslation();
  const context = useContext(ReferenceContext)!;
  const value = context.resolve(reference);
  return <button type="button" className="agent-reference-chip" title={`${value.title} · ${t(value.detail)}`} aria-label={t("定位引用：{{value0}}", { value0: `${value.title} · ${t(value.detail)}` })} disabled={!value.exists} onClick={() => context.reveal(reference)}>{children || value.title}</button>;
}
// Workspace updates may refresh reference chips; only changed text reparses Markdown.
const MarkdownBody = memo(function MarkdownBody({ children }: { children: string }) {
  const { t } = useUiTranslation();
  const footnotePrefix = `dono-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-`;
  return (
    <Markdown remarkPlugins={agentMarkdownPlugins} skipHtml remarkRehypeOptions={{ clobberPrefix: footnotePrefix }}
      urlTransform={url => parseAgentReference(url) || /^https?:\/\//i.test(url) || url.startsWith(`#${footnotePrefix}fn`) ? url : ''}
      components={{
        h2: ({ id, children, className }) => <h2 className={className} id={id === 'footnote-label' ? `${footnotePrefix}label` : id}>{children}</h2>,
        a: ({ href, children, title, id, 'aria-label': ariaLabel, 'aria-describedby': describedBy }) => {
          const ref = href ? parseAgentReference(href) : null;
          if (href?.startsWith(`#${footnotePrefix}fn`)) return <a href={href} id={id} aria-label={ariaLabel} aria-describedby={describedBy === 'footnote-label' ? `${footnotePrefix}label` : describedBy} onClick={event => {
            event.preventDefault();
            // mdast uses the encoded identifier in both href and id.
            const target = document.getElementById(href.slice(1));
            target?.scrollIntoView({ block: 'nearest' });
            if (target) {
              if (target.tagName !== 'A') target.tabIndex = -1;
              target.focus({ preventScroll: true });
            }
          }}>{children}</a>;
          return ref ? <ReferenceChip reference={ref}>{children}<ArrowRight size={11} /></ReferenceChip>
            : href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
        },
        img: ({ alt, src }) => { const ref = typeof src === 'string' ? parseAgentReference(src) : null; return ref ? <ReferenceChip reference={ref}>{alt}</ReferenceChip> : <span className="agent-markdown-image">{t("[图片：")}{alt || t("未命名")}]</span>; },
        table: ({ children }) => <div className="agent-markdown-table" role="region" aria-label={t("回复表格")} tabIndex={0}><table>{children}</table></div>,
      }}>{children}</Markdown>
  );
});
