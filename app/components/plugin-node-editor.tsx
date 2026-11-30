'use client';
import { useState } from 'react';
import { useWorkspace } from './workspace-provider';
import type { LocalWorkflowNode } from '../lib/desktop-bridge';
export function PluginNodeEditor({ node, onClose }: { node: LocalWorkflowNode; onClose: () => void }) {
  const ws = useWorkspace();
  const [text, setText] = useState(JSON.stringify(node.data.extensionConfig || {}, null, 2)),
    [error, setError] = useState('');
  const save = () => {
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置必须是 JSON 对象');
      ws.updateWorkflow({
        ...ws.workflow,
        nodes: ws.workflow.nodes.map((n) =>
          n.id === node.id ? { ...n, data: { ...n.data, extensionConfig: value } } : n,
        ),
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="nodrag nopan canvas-node-editor">
      <h3>{node.data.extension?.title || '未安装的节点类型'}</h3>
      <p>
        {node.data.extension
          ? `${node.data.extension.pluginId}@${node.data.extension.version} · 类型 v${node.data.extension.typeVersion}`
          : `未知类型 ${node.data.unknownType}，原始内容保留；安装提供它的插件后再执行。`}
      </p>
      <label>
        节点配置 JSON
        <textarea aria-label="扩展节点配置" value={text} onChange={(e) => setText(e.target.value)} rows={8} />
      </label>
      <details>
        <summary>配置格式与原始定义</summary>
        <pre style={{ whiteSpace: 'pre-wrap' }}>
          {JSON.stringify(node.data.extension || node.data.unknownPayload, null, 2)}
        </pre>
      </details>
      {error && <p role="alert">{error}</p>}
      <button onClick={save} disabled={!ws.canCreate || !node.data.extension}>
        保存配置
      </button>
      <button onClick={onClose}>关闭</button>
    </div>
  );
}
export function PluginNodeEditorById({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const ws = useWorkspace();
  const node = ws.workflow.nodes.find((n) => n.id === nodeId);
  return node ? <PluginNodeEditor node={node} onClose={onClose} /> : null;
}
