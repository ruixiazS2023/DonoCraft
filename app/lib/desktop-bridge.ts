import type { AgentObjectReference } from '../../shared/agent-object-references.cjs';
import type { WorkflowNodeKind, WorkflowDataType } from '../../shared/workflow-definitions.cjs';
export type { WorkflowNodeKind } from '../../shared/workflow-definitions.cjs';

export type LocalProject = {
  warning?: string;
  sessionId: string;
  id: string;
  name: string;
  projectType: string;
  rootPath: string;
  databasePath: string;
  updatedAt: string;
};
export type RecentProject = Omit<LocalProject, "sessionId" | "databasePath" | "updatedAt"> & { lastOpenedAt: string };
export type LocalShot = { id: string; shotNumber: string; title: string; status: string; createdAt: string };
export type GenerationKind = 'image' | 'video' | 'audio';
export type VoiceProfile = { id: string; name: string; provider: 'elevenlabs' | 'minimax' | 'custom'; voiceId: string; characterId: string | null; revision: number };
export type VideoProviderId = 'custom' | 'local-demo' | 'volcengine-ark' | 'minimax' | 'kling' | 'aliyun-wan';
export type CreationOptions = { videoTaskType?: 'reference' | 'edit' | 'extend'; generateAudio?: boolean; negativePrompt?: string; shotMode?: 'single' | 'multi' | 'custom'; multiShots?: {prompt:string;durationSeconds:number}[]; resolution?: VideoBillingSettings['resolution'] | null; connectionId?: string | null; videoProviderId?: VideoProviderId | null; videoInputMode?: 'text' | 'reference' | 'first_frame' | 'last_frame' | 'first_last_frame' | 'video'; referenceVideoArtifactId?: string | null; candidateCount?: number; referenceVersionIds?: string[]; referenceRoles?: Record<string, 'reference_image' | 'first_frame' | 'last_frame'>; voiceProfileId?: string | null; audioOffsetSeconds?: number; referenceAudioArtifactId?: string | null; additionalVideoArtifactIds?: string[]; additionalAudioArtifactIds?: string[] };
export type VideoReference = { artifactId: string; mimeType: 'video/mp4' | 'video/quicktime'; width: number; height: number; duration: number; sizeBytes: number; sha256: string };
export type AudioReference = { jobId: string | null; artifactId: string; name: string; mimeType: 'audio/mpeg' | 'audio/wav'; duration: number; sizeBytes: number; sha256: string };
export type AssetView = 'front' | 'side' | 'back' | 'expression' | 'outfit' | 'scene' | 'detail';
export type AssetTarget = { entityId: string; view: AssetView };
export type LocalWorkflowNode = {
  id: string; type: "media"; shotId: string | null;
  position: { x: number; y: number };
  data: { extension?: import('../../shared/workflow-definitions.cjs').PluginNodeSnapshot; extensionConfig?: Record<string, unknown>; unknownType?: string; unknownPayload?: unknown; kind: WorkflowNodeKind; kindLabel: string; label: string; meta: string; configId?: string | null; referenceVersionId?: string; mediaArtifactId?: string; generationDraft?: Pick<GenerationConfig, 'prompt' | 'model' | 'aspectRatio' | 'durationSeconds'> & CreationOptions & { assetTarget?: AssetTarget }; status: string; tone: "amber" | "cyan" | "blue" | "green" };
};
export type LocalWorkflowEdge = { id: string; source: string; target: string; sourceHandle: string | null; targetHandle: string | null };
export type LocalWorkflow = { nodes: LocalWorkflowNode[]; edges: LocalWorkflowEdge[] };
export type CanvasFileImport = { items: { kind: 'image' | 'video'; name: string; versionId?: string; artifactId?: string }[]; failures: { name: string; error: string }[] };
export type WorkflowMediaOutput = {
  artifactId: string; jobId: string | null; kind: GenerationKind; mimeType: string;
  width: number; height: number; duration: number; sizeBytes: number; sha256: string;
};
export type WorkflowMediaInput = WorkflowMediaOutput & {
  sourceNodeId: string; sourcePort: string; targetPort: string; role?: 'reference_image' | 'first_frame' | 'last_frame';
};
export type WorkflowTextOutput = { kind: 'text'; text: string; workspaceRevision: number };
export type WorkflowRunNodeStatus = "pending" | "queued" | "running" | "waiting_review" | "succeeded" | "failed" | "stopped" | "detached" | "changes_requested";
export type WorkflowRunNode = {
  runId: string; nodeId: string; kind: WorkflowNodeKind | null; label: string; shotId: string | null;
  review?: boolean; status: WorkflowRunNodeStatus; jobId: string | null; reused?: boolean; attemptCount: number; inputFrozen: boolean;
  mediaInputs: WorkflowMediaInput[]; output: WorkflowMediaOutput | WorkflowTextOutput | {kind:'json';value:unknown} | null;
  reviewDecision: "approved" | "changes_requested" | null; reviewNote: string | null;
  error: string | null; startedAt: string | null; completedAt: string | null; updatedAt: string;
};
export type WorkflowRunStatus = "queued" | "running" | "waiting_review" | "succeeded" | "failed" | "stopped" | "changes_requested";
export type ProductionState = {
  assets: { id: string; name: string; type: 'character' | 'scene' | 'prop'; shots: string[];
    adoptedViews: { view: AssetView; versionId: string }[]; primaryVersionId: string | null; needsReference: boolean; sourceChanged: boolean }[];
  nodes: { nodeId: string; label: string; kind: WorkflowNodeKind; jobId: string | null; adopted: boolean; status: string; needsUpdate: boolean; changes: string[] }[];
  waiting: { runId: string; nodes: { nodeId: string; label: string; kind: WorkflowNodeKind | null }[] }[];
};
export type WorkflowRun = {
  id: string; scope: "all" | "shot" | "node"; shotId: string | null; status: WorkflowRunStatus;
  workspaceRevision: number; error: string | null; createdAt: string; updatedAt: string;
  completedAt: string | null; nodes: WorkflowRunNode[];
};
export type ExportAudio = { artifactId: string; duration: number; offsetSeconds: number; originalOffset: number; issue: string; sourceIssue?: string; voice?: { name: string }; text: string };
export type VideoExportInput = { scope?: 'current'; shotIds: string[]; aspectRatio: '16:9' | '9:16' | '1:1'; resolution: '720p' | '1080p'; includeAudio: boolean; includeDubbing?: boolean; includeDelivery?: boolean };
export type VideoExportPreview = {
  options: VideoExportInput;
  fingerprint: string; width: number; height: number; duration: number; fps: number;
  clips: { shotId: string; number: string; title: string; artifactId: string; duration: number; startSeconds: number; endSeconds: number; playbackDuration: number; audio?: ExportAudio; dubbing?: ExportAudio }[];
};
export type VideoExportResult = { videoPath: string; manifestPath: string; deliveryPath?: string; shotCount: number; width: number; height: number; duration: number; hasAudio: boolean };
export type VideoExportStatus = {
  id: string | null; status: 'idle' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  phase: 'choosing' | 'staging' | 'encoding' | 'assembling' | 'publishing' | null;
  currentClip: number; clipCount: number; result: VideoExportResult | null; error: string | null;
};
export type AssetType = "character" | "scene" | "prop" | "effect" | "reference";
export type AssetReferenceImage = {
  format: "png" | "jpeg" | "webp"; mimeType: "image/png" | "image/jpeg" | "image/webp";
  width: number; height: number; sizeBytes: number; sha256: string; previewUrl?: string | null;
};
export type AssetVersionReference = {
  assetId: string; versionId: string; usage?: "general" | "subject" | "identity" | "scene" | "composition" | "style"; type: AssetType; name: string; version: number;
  continuityNote: string; locked: boolean; image: AssetReferenceImage | null; role?: 'reference_image' | 'first_frame' | 'last_frame';
};
export type LocalContinuityAsset = {
  id: string; type: AssetType; name: string; versionCount: number;
  fileName: string | null;
  latestVersion: { id: string; version: number; continuityNote: string; locked: boolean; createdAt: string; image: AssetReferenceImage | null };
};
export type LocalAssetDetail = {
  asset: LocalContinuityAsset;
  versions: (LocalContinuityAsset['latestVersion'] & {
    usages: { versionId: string; shotId: string; shotNumber: string; title: string; status: string }[];
  })[];
};
export type AssetImportResult = {
  assets: LocalContinuityAsset[];
  failures: { name: string; error: string }[];
};
export type ProjectFile = { name: string; relativePath: string; kind: "directory" | "image" | "video" | "file"; previewUrl: string | null };
export type FileImportResult = { imported: string[]; failures: { name: string; error: string }[] };
export type ContinuityIssue = {
  severity: "error" | "warning" | "info"; code: string; title: string; detail: string;
};
export type ContinuityState = {
  shot: Pick<LocalShot, "id" | "shotNumber" | "title" | "status">;
  assets: LocalContinuityAsset[];
  references: AssetVersionReference[];
  issues: ContinuityIssue[];
  summary: { errors: number; warnings: number; infos: number };
  enabled: boolean;
  requiresImage: boolean;
  revision: string;
};

export type DesktopRuntimeInfo = {
  mode: "development" | "production";
  platform: string;
  appVersion: string;
  desktop: true;
};

export type StudioBrief = {
  intent: "product" | "story" | "character";
  subject: string;
  action: string;
  visualFocus: string;
  referenceNotes: string;
  aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive";
  durationSeconds: number;
};

export type WorkflowQuote = { fingerprint: string; generations: number;
  sources: { nodeId: string; label: string; reused: boolean; kind: WorkflowNodeKind }[];
  jobs: (Pick<CreationOptions,'videoTaskType'|'generateAudio'|'negativePrompt'|'shotMode'|'multiShots'> & { nodeId: string; label: string; candidateCount?: number; voice?: VoiceProfile | null; audioOffsetSeconds?: number; videoReference?: VideoReference | null; additionalVideoReferences?: VideoReference[]; audioReference?: AudioReference | null; additionalAudioReferences?: AudioReference[]; provider: GenerationProviderInfo })[] };
export type VideoBillingSettings = { resolution: '480p' | '720p' | '768p' | '1080p' | '2k' | '4k'; generateAudio?: boolean; mode: 'automatic' | 'manual'; unit: 'million_tokens' | 'second' | 'task'; unitPrice: number | null; currency: 'CNY' | 'USD'; maxAmount: number | null; model: string; durationSeconds?: number | null };
export type GenerationCost = { mode: 'none' | 'unknown' | 'estimated'; amount: number | null; currency: string | null; details?: {
  resolution: string; model: string; unit: 'million_tokens' | 'second' | 'task' | 'characters'; unitPrice: number | null;
  basis: string; sourceUrl?: string; checkedAt?: string; notice: string; formula?: string;
  width?: number; height?: number; fps?: number; estimatedTokens?: number;
  budgetLimit: number | null; budgetCurrency: string; blocked: boolean; reason?: string;
} };
export type GenerationUsageCost = { mode: 'calculated' | 'unavailable'; amount: number | null; currency: string | null; completionTokens: number | null; basis: string; notice: string };
export type ProviderChannelSettings = {
  providerId: VideoProviderId | "custom" | "openai" | 'aliyun' | 'elevenlabs' | 'deepseek' | 'zhipu' | 'kimi' | 'anthropic';
  providerName: string;
  profileId: string;
  profileName: string;
  enabled: boolean;
  baseUrl: string;
  model: string;
  configured: boolean;
  hasApiKey: boolean;
  apiKeyHint: string;
  models?: string[];
  protocol?: string;
  billing?: VideoBillingSettings;
  videoCapability?: import('../../shared/agent-video-capabilities.cjs').AgentVideoCapability;
  videoCapabilities?: Record<string, import('../../shared/agent-video-capabilities.cjs').AgentVideoCapability>;
};
export type ProviderChannelInput = Pick<ProviderChannelSettings, "providerId" | "baseUrl" | "model"> & { apiKey?: string; protocol?: string; models?: string[]; billing?: VideoBillingSettings };
export type ProviderProfileInput = { id?: string; name: string; enabled?: boolean; connection: Pick<ProviderChannelInput, 'providerId' | 'baseUrl' | 'apiKey'> };
export type ProviderSettings = {
  connections: Record<'agent' | 'image' | 'video' | 'audio', Record<string, ProviderChannelSettings>>;
  agentConnections: Record<string, ProviderChannelSettings>;
  agent: ProviderChannelSettings;
  image: ProviderChannelSettings;
  video: ProviderChannelSettings;
  videoServices: Partial<Record<VideoProviderId, ProviderChannelSettings>>;
  audio: ProviderChannelSettings;
  profiles: { id: string; name: string; enabled: boolean; capabilities: string[] }[];
  configured: boolean;
  requiresKeyReentry: boolean;
  updatedAt: string | null;
};

export type JobInput = Pick<CreationOptions,'videoTaskType'|'generateAudio'|'negativePrompt'|'shotMode'|'multiShots'> & {
  connectionId?: string | null;
  providerId?: string | null; videoProviderId?: VideoProviderId | null;
  nodeId?: string | null; configId?: string | null; configRevision?: number | null; scriptRange?: { start: number; end: number } | null;
  kind: GenerationKind; shot: string; script: string; prompt?: string;
  voice?: VoiceProfile; audioOffsetSeconds?: number;
  videoReference?: VideoReference | null; additionalVideoReferences?: VideoReference[]; audioReference?: AudioReference | null; additionalAudioReferences?: AudioReference[];
  scope?: "shot" | "project"; name?: string; model?: string;
  aspectRatio?: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive"; durationSeconds?: number; seed?: number | null;
  resolution?: '480p' | '720p' | '768p' | '1080p' | '2k' | '4k' | null;
  assetRefs?: AssetVersionReference[]; parentJobId?: string | null; changeNote?: string;
  settingSnapshot?: ProjectSettingSnapshot | null;
  playbookSource?: { itemId: string; kind: "preset" | "recipe"; sourceJobId: string | null } | null;
};
export type ProjectSettings = { visualStyle: string; colorPalette: string; mood: string; cameraLanguage: string; continuityRules: string };
export type ProjectSettingSnapshot = { version: 1; projectRevision: number; shotRevision: number; values: ProjectSettings; sources: Record<keyof ProjectSettings, "project" | "shot" | "unset"> };
export type PlaybookTemplate = { id: string; name: string; description: string; settings: ProjectSettings; config: { prompt: string; model: string; aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive"; durationSeconds: number; seed: string } };
export type PlaybookItem = { id: string; kind: "preset" | "recipe"; name: string; description: string; payload: { version: 1; config: { kind: "image" | "video"; prompt: string; model: string; aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive"; durationSeconds: number; seed: string }; settings?: ProjectSettingSnapshot; assetRefs?: AssetVersionReference[]; source?: { jobId: string; artifactId: string; provider: string; model: string; shotId: string; shotNumber: string; shotTitle: string; createdAt: string } }; sourceJobId: string | null; sourceArtifactId: string | null; createdAt: string; updatedAt: string };
export type PlaybookSettingsState = { project: { revision: number; values: ProjectSettings; updatedAt: string | null }; shot: { shotId: string; revision: number; values: ProjectSettings; updatedAt: string | null } | null; effective: { values: ProjectSettings; sources: Record<keyof ProjectSettings, "project" | "shot" | "unset"> }; templates: PlaybookTemplate[] };
export type PlaybookCheck = { item: PlaybookItem; target: LocalShot; config: PlaybookItem["payload"]["config"]; provider?: GenerationProviderInfo; issues: { severity: "error" | "warning"; code: string; title: string; detail: string }[]; canApply: boolean };
export type GenerationProviderInfo = {
  videoCapabilities?: import('../../shared/video-services.cjs').VideoCapabilities;
  connectionId?: string; models?: string[];
  id: string; displayName: string; model: string; sourceType: "demo" | "generated";
  executionLocation: "local" | "remote"; realGeneration: boolean; sendsAssets: boolean;
  kinds: GenerationKind[];
  cost: GenerationCost;
  resolution?: '480p' | '720p' | '768p' | '1080p' | '2k' | '4k';
};
export type LocalJob = {
  nodeId: string | null; workflowRunId: string | null; agentRunId: string | null; configId: string | null; configRevision: number | null;
  id: string; kind: GenerationKind; shot: string; shotId: string | null; demo: boolean; realGeneration: boolean;
  status: "queued" | "running" | "reconciling" | "succeeded" | "failed" | "cancelled";
  attempts: number; error: string | null; createdAt: string; updatedAt: string;
  scope: "shot" | "project"; name: string; prompt: string; aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive"; durationSeconds: number; seed: number | null; selected: boolean;
  provider: string; model: string; sourceType: "demo" | "generated"; executionLocation: "local" | "remote";
  parentJobId: string | null; changeNote: string;
  providerJobId: string | null; providerStatus: string | null; progress: number; submittedAt: string | null; completedAt: string | null;
  errorCode: "auth" | "quota" | "rate_limit" | "input" | "network" | "service" | "cancelled" | "storage" | "unknown" | null;
  canRecover?: boolean; recovering?: boolean; lastFailure?: { code: string; message: string; details: { providerStatus?: string; systemCode?: string; supplierCode?: string; requestId?: string; httpStatus?: number; stage?: string; causes?: { layer?: string; systemCode?: string; supplierCode?: string; requestId?: string; httpStatus?: number; stage?: string }[] }; at: string; attempt: number } | null;
  retryable: boolean; artifactCount: number; artifactId: string | null; artifactPreviewUrl: string | null; result: Record<string, unknown> | null;
  assetRefs: AssetVersionReference[]; candidateIndex?: number; voice?: VoiceProfile; videoReference?: VideoReference | null; additionalVideoReferences?: VideoReference[]; audioReference?: AudioReference; additionalAudioReferences?: AudioReference[];
  costEstimate?: GenerationCost | null;
};

export type JobListResponse = { jobs: LocalJob[]; provider: GenerationProviderInfo; error: string | null };
export type QueueSettings = { concurrency: number; outstandingBudget: number | null; cumulativeBudget: number | null; currency: 'CNY' | 'USD' };
export type QueueSettingsState = QueueSettings & { reserved: { jobs: number; unknownCount: number; amounts: { currency: string; amount: number }[] };
  cumulativeBudgetStartedAt: string | null;
  cumulative: { startedAt: string | null; currency: string; charged: number; reserved: number; total: number;
    remaining: number | null; unknownCount: number; mismatchedCount: number; exceeded: boolean };
  providers: { id: string; name: string; concurrency: number; pausedUntil: string | null }[] };
// Context Snapshot recorded when a turn or card is created: fingerprints and counts only, never source text or media.
export type AgentContextSnapshot = {
  projectId: string; threadId?: string; workspaceRevision: number;
  // Turns: what the Agent was shown.
  shotCount?: number; scriptCharacters?: number; scriptInline?: boolean; settingsRevision?: number;
  memoryStatus?: "ok" | "unavailable"; memoryCount?: number; memoryRefs?: AgentMemoryRef[];
  preferenceStatus?: "ok" | "unavailable"; preferenceCount?: number; preferenceRefs?: AgentMemoryRef[];
  conversationStatus?: "ok" | "unavailable"; conversationCount?: number; conversationSummarized?: boolean;
  objectReferences?: (AgentObjectReference & { previous: boolean; unavailable: boolean; omittedNodes: number; omittedEdges: number; omittedImages: number; truncatedContent?: boolean })[];
  attachmentRefs?: (Pick<AgentAttachment, 'kind' | 'size' | 'characters' | 'includedCharacters' | 'truncated'> & { previous: boolean })[];
  // The shots the turn was about: named in the message, or else the one the user had open.
  focusShots?: { ref: string; id: string; reason: "message" | "active"; scriptRange?: { start: number; end: number } }[];
  operationTarget?: { type: 'shot'; id: string; jobId?: string } | { type: 'script'; start: number; end: number };
  // Characters each section took in the prompt, and what was left out for lack of room.
  budget?: AgentContextBudget;
  // Confirmation cards: which shot config the job was built from.
  target?: { type: "shot"; id: string }; configId?: string; configRevision?: number; parentJobId?: string | null; inputFingerprint?: string;
};
type AgentContextSection = "conversation" | "overview" | "focus" | "preferences" | "settings" | "memory" | "script" | "plan" | "message";
export type AgentContextBudget = Record<AgentContextSection, number> & {
  objects?: number; attachments?: number; dropped: { conversation: number; preferences: number; memory: number; script: number }; total: number;
};
// Short-term memory: the thread's last 10 rounds and a summary of what came before, with what it covers.
export type AgentConversation = {
  summary: { text: string; messageCount: number; fromAt: string | null; throughAt: string | null; updatedAt: string } | null;
  messages: { id: number; role: "user" | "agent"; text: string; createdAt: string }[];
};
// relevant: the item is about a shot this turn was about, or shares words with the message.
export type AgentMemoryRef = { ref: string; id: string; relevant?: boolean };
// A project memory item. Entities stay the source of truth; the item records where it came from and when.
export type MemoryItem = {
  id: string; type: "fact" | "decision" | "experience"; status: "active" | "superseded"; key: string; text: string;
  data: Record<string, unknown>; source: { type: "agent_run" | "adoption" | "job_failure"; id: string | null };
  confidence: number; supersedesId: string | null; expiresAt: string | null; createdAt: string; updatedAt: string;
  links: { entityType: string; entityId: string; relation: string }[];
};
// One of the user's own preferences, kept at application level and followed in every project.
export type UserMemoryItem = {
  id: string; key: string; text: string; status: "active" | "superseded"; via: "remember" | "learned";
  source: { projectId: string | null; runId: string | null }; supersedesId: string | null; createdAt: string; updatedAt: string;
};
export type MemoryScope = "user" | "project";
// Long-term memory written automatically in this turn; the user can undo it. existing: it was already remembered.
// via: 'remember' when the user asked for it, 'learned' when the Agent inferred it from a request.
export type AgentRemembered = { scope: MemoryScope; id: string; text: string; via: "remember" | "learned"; existing?: boolean };
// One conversation with the Agent in this project, like a chat thread.
export type AgentDelivery = 'queue' | 'steer';
export type AgentMessageInput = { replaceRunId?: string; steeringId?: string; threadId: string | null; text: string; mode?: AgentMode; collaboration?: AgentCollaboration; target?: AgentTarget | null; planRunId?: string; attachments?: string[]; delivery?: AgentDelivery; attachmentRefs?: AgentAttachment[]; references?: AgentObjectReference[] };
export type AgentInbox = { id: string; threadId: string; input: AgentMessageInput; status: 'queued' | 'dispatching' | 'paused'; error: string | null; createdAt: string };
export type AgentThread = { id: string; title: string; createdAt: string; updatedAt: string; turns: number; running: boolean; forked: boolean };
export type AgentAttachment = { relativePath: string; name: string; kind: 'image' | 'text' | 'video'; mimeType: string; size: number; artifactId?: string; duration?: number; width?: number; height?: number;
  characters?: number; includedCharacters?: number; truncated?: boolean };
// One tool call in a turn, as the user sees it.
export type AgentActivity = { callId?: string; tool: string; label: string; status: "running" | "completed" | "waiting" | "failed"; nodeIds?: string[] };
type AgentShotFields = { title: string; description: string; prompt: string; aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "adaptive"; durationSeconds: number };
type ScriptRange = { start: number; end: number };
// What a turn wrote to the shots and the script; undoing the turn reverts all of it. scriptRange: the passage the
// shot was linked to by quoting it.
export type AgentShotChange =
  | { type: "created"; shotId: string; shotNumber: string; configId: string; after: AgentShotFields & { scriptRange?: ScriptRange } }
  | { type: "updated"; shotId: string; shotNumber: string; configId: string | null; createdConfig: boolean;
      before: Partial<Record<keyof AgentShotFields, string | number | null>> & { scriptRange?: ScriptRange | null };
      after: Partial<AgentShotFields> & { scriptRange?: ScriptRange } };
// One place in the script: start in the script before the change, the text replaced and the new text, and a few
// characters around it in the new script.
export type AgentScriptEdit = { start: number; before: string; after: string; lead: string; trail: string };
export type AgentScriptChange = { type: "script"; edits: AgentScriptEdit[]; lengthBefore: number; lengthAfter: number; scriptHash: string;
  ranges: Record<string, { before: ScriptRange; after: ScriptRange | null }> };
export type AgentCanvasChange = { type: "canvas"; before: LocalWorkflow; after: LocalWorkflow; summary: string[] };
export type ScriptEntity = { id: string; type: 'character' | 'scene' | 'prop'; name: string; description: string; sourceQuote: string;
  shotIds: string[]; reference: { assetId: string; versionId: string } | null;
  referenceImages?: { assetId: string; versionId: string; view: AssetView }[] };
export type AgentProductionChange = { type: 'production'; summary: string[];
  entries: { field: 'configs' | 'configSelections' | 'scriptEntities' | 'currentCut' | 'shotOrder'; key: string; before: unknown; after: unknown }[];
  references: { shotId: string; before: unknown[]; after: unknown[] }[]; createdAssets: string[] };
export type AgentChange = AgentShotChange | AgentScriptChange | AgentCanvasChange | AgentProductionChange;
export type AgentTarget = { type: 'shot'; id: string; jobId?: string } | { type: 'script'; start: number; end: number; quote: string };
// 'auto': writes directly, every turn can be undone. 'ask': proposes the writes and applies them on the user's click.
// 'plan': only looks and answers with a plan. Paid generation always waits for the user's confirmation, in every mode.
export type AgentMode = "auto" | "ask" | "plan";
export type AgentCollaboration = "single" | "specialists";
export type AgentModelUsage = { requests: number; inputTokens: number; outputTokens: number; totalTokens: number; cachedInputTokens?: number };
export type AgentSpecialistProposal = {
  summary: string; issues: string[];
  edits?: { find: string; replace: string }[];
  shots?: (AgentShotFields & { scriptQuote: string | null })[];
};
export type AgentSpecialistTask = {
  id: string; role: "screenwriter" | "storyboard"; task: string; status: "running" | "completed" | "failed" | "stopped";
  model: string | null; error: string | null; proposal: AgentSpecialistProposal | null;
  elapsedMs: number | null; usage: AgentModelUsage | null;
  context: { workspaceRevision: number; scriptHash: string; scriptRange: ScriptRange; scriptCharacters: number; shots: string[]; images: number };
};
// One write an ask turn proposed: what it would change, as worked out against the project when proposed.
export type AgentPendingChange = { tool: "storyboard_create" | "shot_update" | "script_edit" | "canvas_edit" | 'production_edit'; changes: AgentChange[] };
// A local plugin version as the plugin store describes it: metadata and test results only, never code.
export type PluginStatus = "draft" | "tested" | "test_failed" | "installed" | "rejected";
export type PluginPermission = "project.read" | "canvas.read" | "canvas.propose";
export type PluginCommandInfo = { id: string; pluginId: string; pluginName: string; version: string; name: string; title: string; description: string };
export type PluginCommandProposal = {
  proposalId: string; commandId: string; pluginId: string; pluginName: string; version: string; title: string;
  summary: string[]; note: string | null; before: LocalWorkflow; after: LocalWorkflow;
};
export type PluginVersionInfo = {
  id: string; version: string; status: PluginStatus; createdAt: string; installedAt: string | null; previous: string | null; enabled: boolean;
  test: { passed: number; total: number; results: { tool: string; passed: boolean; error: string | null }[]; at: string } | null;
  missing: boolean; name: string; description: string;
  tools: { name: string; title: string; permissions: PluginPermission[] }[];
  commands: { name: string; title: string; permissions: PluginPermission[] }[];
  views: import('../../shared/plugin-contract.cjs').PluginView[];
  dependencies: Record<string,string>;
  localTasks: {name:string;title:string;purpose:string;interpreter:string}[];
  nodes: Omit<import('../../shared/workflow-definitions.cjs').PluginNodeSnapshot, 'pluginId' | 'version'>[];
  agents: import('../../shared/plugin-contract.cjs').PluginAgent[];
  drivers: import('../../shared/plugin-contract.cjs').PluginDriver[];
  workspaces: import('../../shared/plugin-contract.cjs').PluginWorkspace[];
};
export type PluginViewEntry = { id: string; handle: string; pluginId: string; title: string };
export type PluginWorkspaceEntry = PluginViewEntry & { definition: import('../../shared/plugin-contract.cjs').PluginWorkspace };
export type PluginLayout = { workspaceId: string | null; width: number };
export type PluginCatalog = { documents: { viewId: string; documentId: string }[]; views: PluginViewEntry[]; workspaces: PluginWorkspaceEntry[]; layout: PluginLayout; errors: { pluginId: string; title: string; message: string }[] };
export type OpenPluginView = { id: string; html: string; documentId: string; title: string; state: unknown; dirty: boolean };
export type PluginInfo = { activationError?: string | null; id: string; name: string; description: string; enabledVersion: string | null; versions: PluginVersionInfo[] };
// A kind of request the Agent noted, counted on this machine; repeated once it came up three times.
export type RequestPattern = { category: string; count: number; firstAt: string; lastAt: string; repeated: boolean };
export type AgentTurnOutput = {
  reply: string; activity: AgentActivity[]; changes: AgentChange[]; remembered: AgentRemembered[]; pending: AgentPendingChange[];
  // Plugin versions this turn drafted; only the user's click installs one.
  pluginDrafts: { id: string; version: string }[];
  modelUsage?: AgentModelUsage;
  specialists?: AgentSpecialistTask[];
  completion?: { status: "unavailable" } | {
    replyConsistent: boolean;
    requirements: { requirement: string; kind: "operation" | "information" | "constraint";
      status: "completed" | "pending" | "blocked" | "missing"; evidence: string[]; detail: string }[];
  };
  undone?: boolean; applied?: boolean; discarded?: boolean;
};
// A confirmation card: one paid generation the Agent prepared. Only the user's click submits it.
export type AgentCardInput = {
  context?: AgentContextSnapshot; scope: string; shot: { id: string; number: string; title: string }; jobInput: JobInput;
  parameterRevision: number; preparedJobInput?: JobInput; parameterChanges?: import('../../shared/generation-confirmation.cjs').GenerationParameterChanges;
  provider: Pick<GenerationProviderInfo, "id" | "displayName" | "model" | "executionLocation" | "sendsAssets" | "cost" | "videoCapabilities">;
};
// Live progress of a running turn, held in memory by the main process. reply is the text streamed so far.
export type AgentTurnProgress = {
  stage: "thinking" | "tool" | "replying" | "retrying"; tool: string | null; reply: string; model: string | null; startedAt: string; activity: AgentActivity[];
  retry?: { attempt: number; limit: number; kind: 'service' | 'network' | 'broken_stream' } | null;
};
export type AgentProgressUpdate = { projectId: string; runId: string; progress: AgentTurnProgress | null; status?: AgentTurn["status"] | null };
type AgentRunBase = {
  id: string; threadId: string | null; parentRunId: string | null; goal: string; model: string | null; baseWorkspaceRevision: number;
  linkedJobId: string | null; errorCode: string | null; error: string | null; createdAt: string; updatedAt: string; completedAt: string | null;
  events: { id: number; type: string; payload: Record<string, unknown>; createdAt: string }[];
};
export type AgentTurn = AgentRunBase & {
  kind: "turn"; status: "running" | "completed" | "failed" | "stopped" | "interrupted";
  input: { references?: AgentObjectReference[]; originalReferences?: AgentObjectReference[]; originalAttachments?: AgentAttachment[]; inheritedFrom?: string; appliedRunId?: string; steering?: { id: string; text: string; attachments: AgentAttachment[]; references?: AgentObjectReference[]; createdAt: string }[]; context?: AgentContextSnapshot; mode?: AgentMode; collaboration?: AgentCollaboration; target?: AgentTarget | null; planRunId?: string; attachments?: AgentAttachment[] }; output: AgentTurnOutput | null;
  // Running turns only; null once the turn ended or after a restart.
  progress: AgentTurnProgress | null;
};
export type AgentCard = AgentRunBase & {
  kind: "generate" | "revise"; status: "awaiting_confirmation" | "submitted" | "waiting" | "succeeded" | "failed" | "cancelled" | "stopped";
  input: AgentCardInput; output: null; progress: null;
};
export type AgentWorkflowCard = AgentRunBase & {
  kind: 'workflow'; status: AgentCard['status']; output: null; progress: null;
  input: { scope: string; workflow: { scope: 'all' | 'shot' | 'node'; shotId: string | null; nodeId?: string; fingerprint: string; generations: number;
    jobs: { nodeId: string; videoTaskType?: CreationOptions['videoTaskType']; generateAudio?: boolean; negativePrompt?: string; shotMode?: CreationOptions['shotMode']; multiShots?: CreationOptions['multiShots']; kind: GenerationKind; shot: string; model: string; prompt: string; aspectRatio: string; durationSeconds: number; candidateCount?: number; voice?: VoiceProfile | null; audioOffsetSeconds?: number; videoReference?: VideoReference | null; additionalVideoReferences?: VideoReference[]; audioReference?: AudioReference | null; additionalAudioReferences?: AudioReference[];
      references: { assetId: string; versionId: string; version: number; name: string; usage: string }[]; provider: GenerationProviderInfo }[];
    nodes: { id: string; kind: WorkflowNodeKind; label: string; shotId: string | null }[];
    edges: { source: string; target: string; dataType: WorkflowDataType; mediaKind: GenerationKind | null }[] } };
};
export type AgentExportCard = AgentRunBase & {
  kind: 'export'; status: AgentCard['status']; input: { preview: VideoExportPreview };
  output: { export: VideoExportStatus } | null; progress: null;
};
export type AgentConfirmationCard = AgentCard | AgentWorkflowCard | AgentExportCard;
export type AgentRun = AgentTurn | AgentConfirmationCard;

export type DesktopBridge = {
  openOfficialDownload: () => Promise<void>;
  getOfficialWorkbench: () => Promise<import('../../shared/official-workbench.cjs').OfficialWorkbench>;
  restoreOfficialComposition: () => Promise<boolean>;
  getCompositionStatus:()=>Promise<{canRestore:boolean;pendingRestart:boolean;conflict?:boolean}>;
  restorePreviousComposition:()=>Promise<boolean>;
  restartApplication:()=>Promise<boolean>;
  exportCurrentComposition:()=>Promise<boolean>;
  writeClipboardText: (text: string) => Promise<void>;
  chooseWorkflowCandidate: (sessionId: string, runId: string, nodeId: string, jobId: string) => Promise<WorkflowRun>;
  editProduction: (sessionId: string, input: { action: 'entities'; entities: Omit<ScriptEntity, 'reference' | 'referenceImages'>[] } | { action: 'entity_reference'; entityId: string; assetId: string; versionId: string; view?: AssetView }) => Promise<WorkspaceState>;
  readWorkspaceAsync: (sessionId: string) => Promise<WorkspaceState>;
  readWorkspace: (sessionId: string) => WorkspaceState;
  writeWorkflow: (sessionId: string, workflow: LocalWorkflow, base?: LocalWorkflow | null) => LocalWorkflow;
  // base is the state the window last synced; edits made from it are merged onto newer saves (e.g. an Agent turn).
  writeWorkspace: (sessionId: string, workspace: WorkspaceState, base: WorkspaceState | null, canvas?: { workflow: LocalWorkflow; base: LocalWorkflow | null }) => { workspace: WorkspaceState; merged: boolean; conflicts: number; workflow: LocalWorkflow };
  renameShot: (sessionId: string, shotId: string, title: string) => Promise<LocalShot>;
  listMedia: (sessionId: string) => Promise<{ items: LocalMedia[]; error: string | null }>;
  importMedia: (sessionId: string) => Promise<string | null>;
  registerVideoArtifact: (sessionId: string, shotId: string) => Promise<LocalArtifact | null>;
  exportShotDelivery: (sessionId: string, shotId: string) => Promise<{ manifestPath: string; files: string[]; artifactCount: number } | null>;
  prepareVideoExport: (sessionId: string, input: VideoExportInput) => Promise<VideoExportPreview>;
  exportProjectVideo: (sessionId: string, input: VideoExportInput & { fingerprint: string }) => Promise<VideoExportResult | null>;
  getVideoExportStatus: (sessionId: string) => Promise<VideoExportStatus>;
  cancelVideoExport: (sessionId: string, id: string) => Promise<void>;
  revealVideoExport: (sessionId: string, cardId?: string) => Promise<void>;
  retryMedia: (sessionId: string, id: string) => Promise<void>;
  selectArtifact: (sessionId: string, id: string) => Promise<void>;
  listJobs: (sessionId: string, input?: JobInput) => Promise<JobListResponse>;
  listJobVersions: (sessionId: string, context: Pick<JobInput, "kind" | "shot">) => Promise<JobListResponse>;
  enqueueJob: (sessionId: string, input: JobInput) => Promise<string>;
  getQueueSettings: (sessionId: string) => Promise<QueueSettingsState>;
  saveQueueSettings: (sessionId: string, input: QueueSettings) => Promise<QueueSettingsState>;
  releaseUnknownJob: (sessionId: string, input: { id: string; acceptDuplicateCharge: true }) => Promise<{ released: boolean }>;
  cancelJob: (sessionId: string, id: string) => Promise<{ status: string; providerStatus: string | null; message: string } | undefined>;
  recoverJob: (sessionId: string, id: string) => Promise<void>;
  retryJob: (sessionId: string, id: string) => Promise<void>;
  selectJobVersion: (sessionId: string, id: string) => Promise<void>;
  readDraft: (sessionId: string) => unknown;
  writeDraft: (sessionId: string, draft: unknown) => unknown;
  getRuntimeInfo: () => Promise<DesktopRuntimeInfo>;
  setUiLanguage: (language: 'zh-CN' | 'en') => Promise<void>;
  copyFeedbackGroup: () => Promise<void>;
  openProviderResource: (providerId: string, resource: 'website' | 'keyGuide' | 'regions') => Promise<void>;
  getWindowFullscreen(): Promise<boolean>;
  setWindowFullscreen(value: boolean): Promise<void>;
  onWindowFullscreenChanged(listener: (value: boolean) => void): () => void;
  getAppUpdateStatus: () => Promise<AppUpdateStatus>;
  checkAppUpdates: () => Promise<AppUpdateStatus>;
  downloadAppUpdate: () => Promise<AppUpdateStatus>;
  cancelAppUpdateDownload: () => Promise<AppUpdateStatus>;
  installAppUpdate: () => Promise<AppUpdateStatus>;
  onAppUpdateChanged: (listener: (status: AppUpdateStatus) => void) => () => void;
  getProviderSettings: () => Promise<ProviderSettings>;
  listAgentModels: (input?: { providerId: string; baseUrl: string; apiKey: string; profileId?: string; kind?: 'agent' | 'image' | 'video' | 'audio'; protocol?: string }) => Promise<string[]>;
  setAgentModel: (model: string, profileId?: string) => Promise<ProviderSettings>;
  saveProviderSettings: (input: { agent: ProviderChannelInput; image: ProviderChannelInput; video: ProviderChannelInput; audio?: ProviderChannelInput; defaultVideoProviderId?: VideoProviderId; defaultVideoProfileId?: string; profile?: ProviderProfileInput; profileCapabilities?: Array<"agent" | "image" | "video" | "audio"> }) => Promise<ProviderSettings>;
  setProviderProfileEnabled: (profileId: string, enabled: boolean) => Promise<ProviderSettings>;
  listAudioReferences: (sessionId: string) => Promise<(AudioReference & { previewUrl: string })[]>;
  importAudioReference: (sessionId: string) => Promise<AudioReference | null>;
  listVoices: (sessionId: string) => Promise<VoiceProfile[]>;
  saveVoice: (sessionId: string, input: Omit<VoiceProfile, 'id' | 'revision'> & { id?: string; revision?: number }) => Promise<VoiceProfile>;
  quoteGeneration: (sessionId: string, input: JobInput) => Promise<GenerationProviderInfo>;
  removeProviderApiKey: (kind: "agent" | "image" | "video" | 'audio', providerId?: VideoProviderId, profileId?: string) => Promise<ProviderSettings>;
  getActiveProject: () => Promise<LocalProject | null>;
  listShots: (sessionId: string) => Promise<LocalShot[]>;
  createShot: (sessionId: string, input: { title: string }) => Promise<LocalShot>;
  updateShotStatus: (sessionId: string, shotId: string, status: "draft" | "review" | "approved" | "changes_requested") => Promise<LocalShot>;
  getWorkflow: (sessionId: string) => Promise<LocalWorkflow>;
  previewCanvasLayout: (sessionId: string, input: { base: LocalWorkflow; nodeIds: string[] | null; sizes: Record<string, { width: number; height: number }> }) => Promise<{ nodes: LocalWorkflow['nodes']; positions: { id: string; x: number; y: number }[]; shotOrder: string[]; engine: 'elk' }>;
  reportCanvasMeasurements: (sessionId: string, sizes: Record<string, { width: number; height: number }>) => Promise<void>;
  listWorkflowRuns: (sessionId: string) => Promise<WorkflowRun[]>;
  getProductionState: (sessionId: string) => Promise<ProductionState>;
  quoteWorkflowRun: (sessionId: string, input: { scope: "all" | "shot" | "node"; shotId?: string | null; nodeId?: string }) => Promise<WorkflowQuote>;
  createWorkflowRun: (sessionId: string, input: { scope: "all" | "shot" | "node"; shotId?: string | null; nodeId?: string; confirmedGenerations: number; fingerprint?: string }) => Promise<WorkflowRun>;
  cancelWorkflowRun: (sessionId: string, id: string) => Promise<void>;
  retryWorkflowRun: (sessionId: string, id: string) => Promise<void>;
  reviewWorkflowRun: (sessionId: string, id: string, nodeId: string, input: { decision: "approved" | "changes_requested"; note: string }) => Promise<WorkflowRun>;
  // Without a thread the first message starts one. A turn still running is interrupted by the new message.
  sendAgentMessage: (sessionId: string, input: AgentMessageInput) => Promise<{ threadId: string; run: AgentTurn | null }>;
  attachAgentFiles: (sessionId: string, sources?: string[]) => Promise<{ attachments: AgentAttachment[]; failures: { name: string; error: string }[] } | null>;
  attachAgentProjectFiles: (sessionId: string, relativePaths: string[]) => Promise<{ attachments: AgentAttachment[]; failures: { name: string; error: string }[] }>;
  getPathForFile: (file: File) => string;
  listAgentInbox: (sessionId: string, threadId?: string | null) => Promise<AgentInbox[]>;
  steerAgentInbox: (sessionId: string, id: string) => Promise<{ threadId: string; run: AgentTurn }>;
  resumeAgentInbox: (sessionId: string, id: string) => Promise<void>;
  takeAgentInbox: (sessionId: string, id: string) => Promise<AgentMessageInput>;
  forkAgentThread: (sessionId: string, id: string) => Promise<{ threadId: string }>;
  renameAgentThread: (sessionId: string, threadId: string, title: string) => Promise<void>;
  deleteAgentThread: (sessionId: string, threadId: string) => Promise<void>;
  listAgentThreads: (sessionId: string) => Promise<AgentThread[]>;
  undoAgentTurn: (sessionId: string, id: string) => Promise<{ run: AgentTurn; workspace: WorkspaceState }>;
  // An ask turn's proposal: applied whole against the project as it is now, or set aside.
  applyAgentTurn: (sessionId: string, id: string) => Promise<{ run: AgentTurn; workspace: WorkspaceState }>;
  continueAppliedAgentTurn: (sessionId: string, id: string) => Promise<{ threadId: string; run: AgentTurn | null }>;
  discardAgentTurn: (sessionId: string, id: string) => Promise<AgentTurn>;
  listAgentRuns: (sessionId: string, threadId?: string | null) => Promise<AgentRun[]>;
  updateAgentGenerationParameters: (sessionId: string, id: string, expectedRevision: number, changes: import('../../shared/generation-confirmation.cjs').GenerationParameterChanges) => Promise<AgentCard>;
  confirmAgentRun: (sessionId: string, id: string, expectedRevision?: number) => Promise<AgentRun>;
  processAgentBatch: (sessionId: string, operation: 'confirm' | 'void', requests: { id: string; expectedRevision?: number }[]) => Promise<{ processed: string[]; failures: { id: string; error: string }[] }>;
  stopAgentRun: (sessionId: string, id: string) => Promise<AgentRun>;
  getConversation: (sessionId: string, threadId: string) => Promise<AgentConversation>;
  clearConversation: (sessionId: string, threadId: string) => Promise<void>;
  listMemories: (sessionId: string) => Promise<MemoryItem[]>;
  clearDonoMemory: (sessionId: string | null) => Promise<void>;
  deleteMemory: (sessionId: string, id: string) => Promise<void>;
  undoMemory: (sessionId: string, scope: MemoryScope, id: string) => Promise<void>;
  listUserMemories: () => Promise<UserMemoryItem[]>;
  deleteUserMemory: (id: string) => Promise<void>;
  selectPluginBundle:(sessionId:string)=>Promise<{token:string;root?:{id:string;version:string};composition:{id:string;title:string;mode:string;restartRequired:boolean}|null;packages:{id:string;version:string;name:string;dependencies:Record<string,string>;permissions:string[];localTasks:{title:string;interpreter:string}[];sha256:string}[]}|null>;
  cancelPluginBundle:(sessionId:string,token:string)=>Promise<boolean>;
  importPluginBundle:(sessionId:string,token:string)=>Promise<{restartRequired:boolean}>;
  exportPluginBundle:(id:string,version:string)=>Promise<boolean>;
  forkPlugin:(id:string,version:string,newId:string,name:string)=>Promise<{plugin:PluginVersionInfo}>;
  pluginLocalTasks:(sessionId:string)=>Promise<{handle:string;title:string;purpose:'run'|'build';interpreter:string;entry:string;args:string[];outputs:string[];timeoutSeconds:number;binding:string|null}[]>;
  pluginLocalRuns:(sessionId:string)=>Promise<{id:string;title:string;status:string;purpose:string;error:string|null;cwd:string;outputs:{file:string;size:number;sha256:string;preview:string|null}[];stdout?:string;stderr?:string}[]>;
  bindPluginLocal:(sessionId:string,handle:string)=>Promise<unknown>;
  unbindPluginLocal:(sessionId:string,handle:string)=>Promise<unknown>;
  startPluginLocal:(sessionId:string,handle:string,input:unknown)=>Promise<{id:string}>;
  stopPluginLocal:(sessionId:string,id:string)=>Promise<unknown>;
  revealPluginLocal:(sessionId:string,id:string)=>Promise<unknown>;
  pluginTriggers: (sessionId:string)=>Promise<{id:string;title:string;limit:number;enabled:boolean;receipts:unknown[]}[]>;
  enablePluginTrigger: (sessionId:string,id:string,enabled:boolean)=>Promise<unknown>;
  pluginNodes: (sessionId: string) => Promise<{ id: string; extension: import('../../shared/workflow-definitions.cjs').PluginNodeSnapshot }[]>;
  pluginContents: (sessionId: string) => Promise<{ id: string; pluginId: string; typeId: string; typeVersion: number; title: string; preview: string; updatedAt: string }[]>;
  readPluginContent: (sessionId: string, id: string) => Promise<{ payload: unknown } | null>;
  pluginAgents: (sessionId: string) => Promise<{ handle: string; title: string; kind: 'agent' | 'driver'; definition: { permissions: string[]; budget: Record<string, number> } }[]>;
  pluginAgentRuns: (sessionId: string) => Promise<(AgentTurn & { parentRunId: string | null; output: AgentTurn['output'] & { result?: unknown; children?: string[] } })[]>;
  startPluginAgent: (sessionId: string, handle: string, input: unknown) => Promise<{ id: string }>;
  stopPluginAgent: (sessionId: string, id: string) => Promise<unknown>;
  undoPluginAgent: (sessionId: string, id: string) => Promise<unknown>;
  readPluginSource: (id: string, version: string) => Promise<{ manifest: import('../../shared/plugin-contract.cjs').PluginManifest; files: Record<string, string>; test: PluginVersionInfo['test']; preview: { at: string; error: string } | null; changes: { file: string; type: string; before: string | null; after: string | null }[] }>;
  exportPluginSource: (id: string, version: string) => Promise<boolean>;
  startPluginPreview: (sessionId: string, id: string, version: string) => Promise<{ sessionId: string; fixture: string; catalog: PluginCatalog }>;
  closePluginPreview: (sessionId: string) => Promise<void>;
  installStudioComposition:(sessionId:string)=>Promise<unknown>;
  installStudioPlugin: (sessionId: string) => Promise<PluginVersionInfo>;
  pluginCatalog: (sessionId: string) => Promise<PluginCatalog>;
  savePluginLayout: (sessionId: string, value: PluginLayout) => Promise<PluginLayout>;
  openPluginView: (sessionId: string, handle: string, documentId?: string) => Promise<OpenPluginView>;
  requestPluginView: (sessionId: string, id: string, method: string, args?: unknown) => Promise<unknown>;
  closePluginView: (sessionId: string, id: string, release?: boolean) => Promise<boolean>;
  errorPluginView: (sessionId: string, id: string, message: string) => Promise<void>;
  listPlugins: (sessionId: string | null) => Promise<PluginInfo[]>;
  installPlugin: (sessionId: string | null, id: string, version: string) => Promise<PluginVersionInfo>;
  rejectPlugin: (sessionId: string | null, id: string, version: string) => Promise<PluginVersionInfo>;
  enablePlugin: (sessionId: string | null, id: string, version: string) => Promise<PluginVersionInfo>;
  disablePlugin: (sessionId: string | null, id: string) => Promise<PluginInfo>;
  rollbackPlugin: (sessionId: string | null, id: string) => Promise<PluginVersionInfo>;
  removePlugin: (sessionId: string | null, id: string) => Promise<void>;
  listPluginCommands: (sessionId: string) => Promise<PluginCommandInfo[]>;
  previewPluginCommand: (sessionId: string, commandId: string, input: unknown) => Promise<PluginCommandProposal>;
  applyPluginCommand: (sessionId: string, proposalId: string) => Promise<{ proposalId: string; summary: string[]; workflow: LocalWorkflow }>;
  undoPluginCommand: (sessionId: string, proposalId: string) => Promise<{ proposalId: string; workflow: LocalWorkflow }>;
  listRequestPatterns: () => Promise<RequestPattern[]>;
  clearRequestPatterns: () => Promise<void>;
  saveWorkflow: (sessionId: string, workflow: LocalWorkflow) => Promise<LocalWorkflow>;
  getContinuityState: (sessionId: string, shotId: string, mode: "assets" | "image" | "video" | "review") => Promise<ContinuityState>;
  createContinuityAsset: (sessionId: string, shotId: string | null, input: { type: AssetType; name: string; continuityNote: string }) => Promise<LocalContinuityAsset>;
  getAssetDetail: (sessionId: string, assetId: string) => Promise<LocalAssetDetail>;
  clearShotAdoption: (sessionId: string, shotId: string) => Promise<void>;
  listProjectAssets: (sessionId: string) => Promise<LocalContinuityAsset[]>;
  createContinuityVersion: (sessionId: string, shotId: string | null, assetId: string, input: { continuityNote: string }) => Promise<LocalContinuityAsset["latestVersion"]>;
  importAssetReference: (sessionId: string, shotId: string | null, assetId: string) => Promise<LocalContinuityAsset["latestVersion"] | null>;
  importAssets: (sessionId: string, input: { type: AssetType; name?: string; continuityNote?: string }) => Promise<AssetImportResult | null>;
  selectReferenceImages: (sessionId: string, shotId: string, relative?: string) => Promise<AssetImportResult | null>;
  listProjectFiles: (sessionId: string, relative?: string) => Promise<ProjectFile[]>;
  importCanvasImage: (sessionId: string, relative: string) => Promise<{ name: string; versionId: string }>;
  importCanvasFiles: (sessionId: string, sources: string[]) => Promise<CanvasFileImport>;
  importCanvasProjectMedia: (sessionId: string, relative: string) => Promise<CanvasFileImport>;
  importProjectFiles: (sessionId: string, relative: string, kind: "files" | "folder") => Promise<FileImportResult | null>;
  revealProjectFile: (sessionId: string, relative?: string) => Promise<void>;
  setAssetVersionLocked: (sessionId: string, versionId: string, locked: boolean) => Promise<{ versionId: string; locked: boolean }>;
  setShotAssetReference: (sessionId: string, shotId: string, assetId: string, versionId: string | null, usage?: AssetVersionReference["usage"]) => Promise<AssetVersionReference[]>;
  getPlaybookSettings: (sessionId: string, shotId?: string | null) => Promise<PlaybookSettingsState>;
  savePlaybookSettings: (sessionId: string, input: { scope: "project" | "shot"; shotId?: string; expectedRevision: number; values: ProjectSettings }) => Promise<Omit<PlaybookSettingsState, "templates">>;
  listPlaybookItems: (sessionId: string) => Promise<PlaybookItem[]>;
  savePromptPreset: (sessionId: string, input: { name: string; description?: string; shotId: string; configId: string; workspaceRevision: number }) => Promise<PlaybookItem>;
  saveSuccessRecipe: (sessionId: string, input: { name: string; description?: string; jobId: string }) => Promise<PlaybookItem>;
  inspectPlaybookItem: (sessionId: string, itemId: string, shotId: string) => Promise<PlaybookCheck>;
  applyPlaybookItem: (sessionId: string, input: { itemId: string; targetShotId: string; configId: string; workspaceRevision: number; configRevision: number }) => Promise<{ item: PlaybookItem; check: PlaybookCheck; workspace: WorkspaceState; settings: Omit<PlaybookSettingsState, "templates"> }>;
  applyPlaybookTemplate: (sessionId: string, input: { templateId: string; targetShotId: string; configId: string; workspaceRevision: number; configRevision: number; settingsRevision: number }) => Promise<{ template: PlaybookTemplate; workspace: WorkspaceState; settings: Omit<PlaybookSettingsState, "templates"> }>;
  listRecentProjects: () => Promise<RecentProject[]>;
  openRecentProject: (id: string) => Promise<LocalProject>;
  removeRecentProject: (id: string) => Promise<void>;
  revealRecentProject: (id: string) => Promise<void>;
  renameProject: (sessionId: string, name: string) => Promise<LocalProject>;
  backupProject: (sessionId: string) => Promise<{ rootPath: string; createdAt: string } | null>;
  restoreProject: () => Promise<LocalProject | null>;
  createProject: () => Promise<LocalProject | null>;
  openProject: () => Promise<LocalProject | null>;
  onProjectChanged: (listener: (project: LocalProject | null) => void) => () => void;
  onWorkspaceChanged: (listener: (change: { projectId?: string; settings?: boolean; files?: boolean }) => void) => () => void;
  onAgentProgress: (listener: (update: AgentProgressUpdate) => void) => () => void;
};

export type LocalMedia = {
  artifact_shot_id: string | null;
  id: string; name: string; width: number; height: number; duration: number; size_bytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  error: string | null; previewUrl: string | null; artifact_id: string | null;
  artifact_source_type: "imported" | "generated" | null; artifact_job_id: string | null; artifact_sha256: string | null;
  artifact_selected_at: string | null;
};

export type GenerationConfig = CreationOptions & {
  id: string; shotId: string; name: string; kind: GenerationKind; prompt: string;
  model: string; aspectRatio: '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | 'adaptive'; durationSeconds: number; seed: string;
  parentJobId: string | null; changeNote: string; revision: number;
  playbookSource?: { itemId: string; kind: "preset" | "recipe"; sourceJobId: string | null } | null;
};
export type WorkspaceState = {
  version: 1; revision: number; script: string; fileName: string; scriptRanges: Record<string, { start: number; end: number }>; scriptEntities: Record<string, ScriptEntity>;
  descriptions: Record<string, string>; reviewNotes: Record<string, string>; configs: Record<string, GenerationConfig>;
  activeShotId: string; activeConfigId: string; module: 'production' | 'review' | 'delivery';
  view: 'shot' | 'canvas'; resourceTab: 'shots' | 'assets' | 'script'; search: string;
  shotFilter: string; previews: Record<string, string>; comparisons: Record<string, string>;
  playheads: Record<string, number>; selectedNodeId: string; scope: 'all' | 'shot';
  viewports: Record<string, { x: number; y: number; zoom: number }>;
  focus: boolean; resourcesOpen: boolean; inspectorOpen: boolean; versionsOpen: boolean;
  configSelections: Record<string, string>;
  panelSizes: { resources: number; inspector: number; versions: number };
  shotOrder: string[];
  currentCut: string[] | null;
  storyboardNotes: Record<string, import('./storyboard').StoryboardNotes>;
  cutAudio: Record<string, import('../../shared/audio-placement.cjs').AudioPlacement>;
  cutTrims: Record<string, import('../../shared/clip-range.cjs').ClipTrim>;
  cutChecks: Record<string, { leftShotId: string; rightShotId: string; fingerprint: string; status: 'pending' | 'checked' | 'needs_changes'; note: string }>;
};

export type LocalArtifact = {
  id: string; projectId: string; shotId: string | null; jobId: string | null; kind: "video";
  sourceType: "imported" | "generated"; relativePath: string; mimeType: string;
  width: number; height: number; duration: number; sizeBytes: number; sha256: string; createdAt: string;
};

declare global {
  interface Window {
    donocraftDesktop?: DesktopBridge;
  }
}

export type AppUpdateStatus = {
  status: 'idle' | 'unconfigured' | 'unpublished' | 'current' | 'available' | 'unsupported' | 'error' |
    'downloading' | 'verifying' | 'download-error' | 'ready' | 'installing';
  message: string;
  currentVersion: string;
  latestVersion: string | null;
  notes: string[];
  checkedAt: string | null;
  progress: number;
  downloadedBytes: number;
  installationError: string | null;
  artifact: { platform: string; format: string; fileName: string; sizeBytes: number; sha256: string; url: string } | null;
};

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined" || !window.donocraftDesktop) return null;
  return window.donocraftDesktop;
}
