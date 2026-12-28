/**
 * Agent Adapter Core Types
 * Defines the contract between ClawDao Runtime and individual Agent implementations
 */

export type AgentStatus =
  | 'installed'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error'
  | 'not_installed';

export interface AgentConfig {
  id: string;
  name: string;
  displayName: string;
  description: string;
  icon?: string;
  version: string;
  author: string;
  tags: string[];
  /** Optional runtime spec (v1.0.6 — passed through from manifest.spec) */
  spec?: AgentSpec;
}

export interface AgentSpec {
  type: string;
  detect?: {
    commands?: string[];
    paths?: string[];
    envVars?: string[];
  };
  install?: {
    macos?: string;
    linux?: string;
    windows?: string;
  };
  runtime?: {
    startCommand?: string;
    healthCheck?: {
      http?: string;
      interval?: string;
    };
    env?: Array<{ name: string; value?: string; valueFrom?: string }>;
  };
  /** Adapter class name or registered adapter id */
  adapter?: string;
}

export interface AgentInstance {
  id: string;
  agentType: string;
  status: AgentStatus;
  pid?: number;
  port?: number;
  startedAt?: string;
  config: Record<string, unknown>;
}

export interface TaskPayload {
  content?: string;
  message?: string;
  priority?: string;
  history?: Array<{ role: string; content: string; agentName?: string }>;
  [key: string]: unknown;
}

export interface Task {
  id: string;
  type: string;
  payload: TaskPayload;
  sessionId?: string;
}

export interface TaskResult {
  taskId: string;
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

export type EventCallback = (event: AgentEvent) => void;
export type Unsubscribe = () => void;

export interface AgentEvent {
  type: 'stdout' | 'stderr' | 'status_change' | 'task_output' | 'error' | 'tool_event';
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface AgentAdapter {
  readonly type: string;
  readonly config: AgentConfig;

  detect(): Promise<boolean>;
  install(): Promise<{ success: boolean; output: string }>;
  start(config: Record<string, unknown>): Promise<AgentInstance>;
  stop(instanceId: string): Promise<void>;
  execute(instanceId: string, task: Task): Promise<TaskResult>;
  subscribe(instanceId: string, callback: EventCallback): Unsubscribe;
  /** Returns the running instance for the given ID, or undefined if not running. */
  getInstance?(instanceId: string): AgentInstance | undefined;
}

export interface AgentManifest {
  apiVersion: string;
  kind: 'Agent';
  metadata: {
    name: string;
    displayName: string;
    description: string;
    icon?: string;
    version: string;
    author: string;
    tags: string[];
  };
  spec: {
    type: string;
    detect: {
      commands?: string[];
      paths?: string[];
      envVars?: string[];
    };
    install?: {
      macos?: string;
      linux?: string;
      windows?: string;
    };
    runtime: {
      startCommand: string;
      healthCheck?: {
        http?: string;
        interval?: string;
      };
      env?: Array<{
        name: string;
        value?: string;
        valueFrom?: string;
      }>;
    };
    /** Workspace environment variable declarations for agent output directory redirection */
    workspace?: {
      env?: Array<{
        name: string;
        target: string;
      }>;
    };
  };
}

/**
 * Plan 051 §1.1 — Employee ↔ AgentManifest bridge (W1.1).
 *
 * An Employee template is an AgentManifest with one extra tag field so
 * loaders can detect "this YAML is a persona, not a runtime agent" without
 * sniffing metadata. Decision 051-D1: type alias, no field duplication.
 */
export type EmployeeTemplateManifest = AgentManifest & {
  employee_template_kind: 'employee_v2';
};

// Adapter Contract — explicit adapter interface with behavioral contracts
export type {
  AdapterContract,
  AdapterCapabilities,
} from './adapter-contract.js';

export type ServerRuntimeStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface ServerRuntimeInfo {
  status: ServerRuntimeStatus;
  port: number;
  hostname: string;
  pid?: number;
  startedAt?: string;
  error?: string;
}

// Module Bus Types

export interface ModuleBusState {
  connected: boolean;
  announced: boolean;
  url: string;
  moduleName: string;
  error?: string;
  reconnecting?: boolean;
  reconnectAttempts?: number;
  lastHeartbeatAt?: string;
}

export interface ModuleBusHealth {
  connected: boolean;
  announced: boolean;
  reconnecting: boolean;
  reconnectAttempts: number;
  lastHeartbeatAt?: string;
  moduleName: string;
  error?: string;
}

// Pipeline Types

export interface PipelineStage {
  id: string;
  agentId: string;
  inputEvent: string;
  outputEvent: string;
  condition?: string;
}

export interface PipelineConfig {
  id: string;
  name: string;
  stages: PipelineStage[];
  enabled: boolean;
}

export type PipelineState = 'idle' | 'queued' | 'working' | 'done' | 'failed';

export interface PipelineRun {
  id: string;
  pipelineId: string;
  state: PipelineState;
  currentStageIndex: number;
  stages: Array<{
    stageId: string;
    agentId: string;
    state: PipelineState;
    input?: string;
    output?: string;
    error?: string;
    startedAt?: string;
    completedAt?: string;
  }>;
  startedAt: string;
  completedAt?: string;
  error?: string;
}

// Telemetry Types

export interface TelemetryRecord {
  id: string;
  eventType: string;
  entityId: string;
  entityType: string;
  success: boolean;
  durationMs?: number;
  error?: string;
  metadataJson: string;
  createdAt: string;
}

export interface ModuleBusEvent {
  type: string;
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  route?: Record<string, unknown>;
}

// Knowledge Base Types — v1.0.3 知识库 RAG
export * from './knowledgeBase.js';

// DdnHub Types — v1.0.0 觉知岛对接
export * from './ddn-hub/index.js';

// v2 Types — 数字员工 + 舞台 + 调度
export * from './v2/index.js';

export interface DdnHubAccountContext {
  displayName: string;
  email?: string;
  daoName?: string;
  daoId?: string;
  roleLabel?: string;
}

export type DdnHubPublishConnectionAuthMode = 'bearer' | 'cookie' | 'header';

export interface DdnHubPublishConnection {
  baseUrl: string;
  authMode: DdnHubPublishConnectionAuthMode;
  authToken?: string;
  cookie?: string;
  headerName?: string;
  headerValue?: string;
}

export interface DdnPublishPackage {
  id: string;
  actionKey: import('./ddn-hub/projection.js').DdnHubHandoffEntryKey;
  actionName: string;
  summary: string;
  launchUrl: string;
  fileName: string;
  content: string;
  checklist: string[];
  warnings: string[];
  generatedAt: string;
}

export interface DdnPublishPrepareRequest {
  actionKey: import('./ddn-hub/projection.js').DdnHubHandoffEntryKey;
  accountSession?: DdnHubAccountContext | null;
  locale?: string;
}

export interface DdnPublishPrepareResponse {
  success: boolean;
  package: DdnPublishPackage;
}

export type DdnPublishDraftKind = 'cms-post' | 'site-page';

export interface DdnPublishDraftRecord {
  kind: DdnPublishDraftKind;
  actionKey: import('./ddn-hub/projection.js').DdnHubHandoffEntryKey;
  draftId: string;
  title: string;
  status: 'draft';
  manageUrl: string;
  previewUrl?: string;
}

export interface DdnPublishDraftRequest {
  actionKey: import('./ddn-hub/projection.js').DdnHubHandoffEntryKey;
  accountSession?: DdnHubAccountContext | null;
  connection: DdnHubPublishConnection;
  locale?: string;
}

export interface DdnPublishDraftResponse {
  success: boolean;
  package: DdnPublishPackage;
  draft?: DdnPublishDraftRecord;
}

// ---------------------------------------------------------------------------
// Pi-coding-agent compatible types
//
// Mirrors of types from `@earendil-works/pi-coding-agent` that need to be
// referenced in browser-compatible code (renderer process) without pulling in
// the Node.js-only SDK. Extracted from `packages/web/src/services/pi-types.ts`
// so that production code can import them without depending on the deprecated
// in-memory AuthStorage/ModelRegistry stubs in that file.
// ---------------------------------------------------------------------------

/** Pi tool definition - mirrors pi-coding-agent's ToolDefinition */
export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Pi agent session event */
export interface AgentSessionEvent {
  type: string;
  text?: string;
  content?: string;
  message?: string;
  data?: unknown;
  [key: string]: unknown;
}

/** Session entry for conversation persistence */
export interface PiSessionEntry {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

// v1.0.26 — Todo List（任务清单）类型（plan 30 §4）
export type { StepStatus, PlanItem, UpdatePlanArgs } from './plan';

// v1.0.26 — 数字员工编排类型（plan 31 §4.2）
export type {
  OrchestrationMode,
  StrategyStatus,
  SubStrategyStatus,
  RetryPolicy,
  OrchestrationStrategy,
  OrchestrationSubStrategy,
  PipelineContext,
  PipelineArtifact,
  PipelineError,
} from './orchestration';

// v1.0.26 — 安全管控类型（plan 32 §4.1）
export type {
  SecurityMode,
  RuleDecision,
  RuleTarget,
  SecurityRule,
  PolicyVerdict,
  FilePolicyConfig,
  FileWriteCheck,
  ApprovalSeverity,
  ApprovalRequest,
  CommandApproval,
  FileWriteApproval,
  FileReadApproval,
  NetworkApproval,
  ApprovalDecision,
  ApprovalResult,
  AuditEventType,
  AuditEvent,
  SecurityConfig,
} from './security';
