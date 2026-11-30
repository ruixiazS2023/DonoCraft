export type WorkflowNodeKind = 'extension' | 'script' | 'image' | 'video' | 'audio' | 'review';
export type WorkflowDataType = 'json' | 'text' | 'image' | 'video' | 'audio' | 'reference-image';
export type WorkflowNodeDefinition = {
  label: string; menuLabel: string; tone: 'amber' | 'cyan' | 'blue' | 'green';
  input: { id: string; accepts: WorkflowDataType[]; label: string } | null;
  output: { id: string; type: WorkflowDataType; label: string } | null;
};
type NodeData = { extension?: PluginNodeSnapshot; unknownType?: string; kind: WorkflowNodeKind; referenceVersionId?: string; mediaArtifactId?: string };
type Node = { id: string; data: NodeData };
type Connection = { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null };
export const definitions: Record<WorkflowNodeKind, WorkflowNodeDefinition>;
export function definitionFor(data: NodeData): WorkflowNodeDefinition;
export function connectionError(nodes: Node[], edges: Connection[], connection: Connection): string | null;
export function validateGraph(nodes: Node[], edges: Connection[]): void;

export type PluginNodeSnapshot = { pluginId:string; version:string; name:string; title:string; typeVersion:number; input:WorkflowNodeDefinition['input']; output:WorkflowNodeDefinition['output']; configSchema:Record<string,unknown>; defaults:Record<string,unknown>; execution:{kind:'tool'|'agent'|'driver'|'review';name:string|null} };
export function validateExtension(value: unknown): PluginNodeSnapshot;
export function extensionDefinition(extension: PluginNodeSnapshot): WorkflowNodeDefinition;
