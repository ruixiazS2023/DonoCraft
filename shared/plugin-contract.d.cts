export const API_VERSION: '1.0.0';
export const PACKAGE_FORMAT: 2;
export type PluginEffect = 'read' | 'write';
export type PluginPermission = 'project.read' | 'canvas.read' | 'canvas.propose' | 'project.write';
export type PluginContribution = {
  name: string; title: string; description: string;
  inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown>;
  permissions: PluginPermission[];
};
export type PluginManifest = {
  format: 2; api: string; runtime: 'web'; entry: string; resources: string[];
  id: string; name: string; version: string; description: string;
  tools: PluginContribution[];
  contributes?: { commands?: PluginContribution[]; views?: PluginView[]; workspaces?: PluginWorkspace[]; localTasks?: {name:string;title:string;purpose:'run'|'build';interpreter:'python3'|'sh'|'node';entry:string;args:string[];outputs:string[];timeoutSeconds:number}[]; triggers?: {name:string;title:string;event:'job.completed';node:string;limit:number}[]; nodes?: Omit<import('./workflow-definitions.cjs').PluginNodeSnapshot,'pluginId'|'version'>[]; agents?: PluginAgent[]; drivers?: PluginDriver[] };
  examples: { tool?: string; command?: string; input: unknown; expect?: unknown }[];
  forkOf?: {id:string;version:string};
  dependencies?: Record<string,string>;
  publisher: { type: 'local' };
};
export type PluginPackage = { manifest: PluginManifest; files: Record<string, string> };
export type PluginCallContext = { instanceId: string; sessionId: string; pluginId: string; version: string };
export function contributionId(pluginId: string, kind: string, name: string): string;
export function exposedName(pluginId: string, name: string): string;
export function contributionEffect(contribution: { permissions: string[] }): PluginEffect;
export const FILE_PATH: RegExp;

export type PluginView = { name: string; title: string; entry: string; permissions: ('project.read' | 'canvas.read')[] };
export type PluginWorkspace = { name: string; title: string; primary: { builtin: 'script' | 'storyboard' | 'assets' | 'media' | 'delivery' } | { view: string; plugin?: string }; secondary: { view: string; plugin?: string; width: number } };

export type PluginAgent = { name: string; title: string; instructions: string; model: "current"; memory: "none" | "project"; permissions: PluginPermission[]; tools: string[]; outputSchema: Record<string, unknown> | null; budget: { modelSteps: number; toolCalls: number; timeoutSeconds: number } };
export type PluginDriver = PluginContribution & { agents: string[]; budget: { agentCalls: number; timeoutSeconds: number } };
