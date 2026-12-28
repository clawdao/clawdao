/**
 * 委派链族 + 任务队列族的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 8 条命令：
 * `delegation_chain_list/create/update/delete/start/stop` ·
 * `task_queue_list/create`
 *
 * ## ⭐ 这条族此前**从未工作过**（两种形态都坏）
 *
 * Rust 侧**没有** `delegation_chain_*` / `task_queue_*` 命令
 * ⇒ 桌面端 `invoke()` 同样找不到实现
 * ⇒ 前端 `features/role-settings/components/RuntimeMonitor.tsx` 里
 * 那个「委派链」面板**一直是空的**。
 *
 * ## 契约（前端 `features/delegation-chain/types.ts`）
 *
 * ⚠️ 字段是 **camelCase**（`triggerConfig` / `delegationChainId` /
 *   `currentNodeId` / `createdAt` / `updatedAt`）。
 *
 * ## start / stop 的语义
 *
 * 前端只有 `RuntimeMonitor` 一个消费方，它把链的 `status` 显示成
 * 「运行中 / 已暂停 / 未启动」。
 *
 * - `start` ⇒ `status = 'running'`、`progress = 0`
 * - `stop`  ⇒ `status = 'paused'`（**不是** `idle` —— `idle` 表示「从未启动过」）
 *
 * ⭐ 真正**执行**一条委派链需要编排引擎（Rust 侧也没有）
 * ⇒ 这里只做**状态机**，不假装在跑（`progress` 不会自己涨）。
 */

import { randomUUID } from 'crypto';
import { join } from 'path';

import { readJsonArray, writeJsonArray } from '../json-store';
import { getClawdaoConfigHome } from '../paths';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

export type DelegationNodeAction = 'process' | 'approve' | 'review' | 'forward';

export interface DelegationNode {
  id: string;
  agentId: string;
  role: string;
  action: DelegationNodeAction;
  condition?: string;
  timeout?: number;
}

export type DelegationEdgeType = 'sequential' | 'parallel' | 'conditional';

export interface DelegationEdge {
  id: string;
  from: string;
  to: string;
  type: DelegationEdgeType;
  condition?: string;
}

export type DelegationTrigger = 'manual' | 'event' | 'schedule';

export type DelegationStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed';

export interface DelegationChain {
  id: string;
  name: string;
  description?: string;
  trigger: DelegationTrigger;
  triggerConfig?: Record<string, unknown>;
  nodes: DelegationNode[];
  edges: DelegationEdge[];
  status: DelegationStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
}

export type TaskPriority = 'low' | 'medium' | 'high';

export type TaskStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface QueuedTask {
  id: string;
  title: string;
  description?: string;
  type: string;
  priority: TaskPriority;
  status: TaskStatus;
  assignee?: string;
  delegationChainId?: string;
  currentNodeId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDelegationChainInput {
  name: string;
  description?: string;
  trigger: DelegationTrigger;
  triggerConfig?: Record<string, unknown>;
  nodes: Omit<DelegationNode, 'id'>[];
  edges: Omit<DelegationEdge, 'id'>[];
}

export type UpdateDelegationChainFields = Partial<Omit<DelegationChain, 'id' | 'createdAt'>>;

export interface CreateQueuedTaskInput {
  title: string;
  description?: string;
  type: string;
  priority: TaskPriority;
  assignee?: string;
  delegationChainId?: string;
  metadata?: Record<string, unknown>;
}

/* -------------------------------------------------------------- 存储路径 */

let chainsOverride: string | null = null;
let tasksOverride: string | null = null;

function chainsPath(): string {
  return chainsOverride ?? join(getClawdaoConfigHome(), 'delegation-chains.json');
}

function tasksPath(): string {
  return tasksOverride ?? join(getClawdaoConfigHome(), 'queued-tasks.json');
}

/** 测试用：换存储位置。 */
export function __setDelegationStorePathsForTests(
  chains: string | null,
  tasks: string | null,
): void {
  chainsOverride = chains;
  tasksOverride = tasks;
}

/* ------------------------------------------------------------ 命令实现 */

/** `delegation_chain_list` —— 列出全部委派链。 */
export function delegationChainList(): DelegationChain[] {
  return readJsonArray<DelegationChain>(chainsPath());
}

/** `delegation_chain_create` —— 新建一条委派链。 */
export function delegationChainCreate(args: Record<string, unknown>): DelegationChain {
  const input = (args.input ?? {}) as CreateDelegationChainInput;
  const name = String(input.name ?? '').trim();
  if (name.length === 0) {
    throw new Error('委派链名不能为空');
  }
  const now = nowRfc3339();
  const chain: DelegationChain = {
    id: randomUUID(),
    name,
    description: input.description,
    trigger: input.trigger ?? 'manual',
    triggerConfig: input.triggerConfig,
    // ⭐ 节点/边自己拿 id（前端传的是 Omit<…, 'id'>）
    nodes: (input.nodes ?? []).map((n) => ({ ...n, id: randomUUID() })),
    edges: (input.edges ?? []).map((e) => ({ ...e, id: randomUUID() })),
    status: 'idle',
    progress: 0,
    createdAt: now,
    updatedAt: now,
  };
  const all = readJsonArray<DelegationChain>(chainsPath());
  all.push(chain);
  writeJsonArray(chainsPath(), all);
  return chain;
}

/** `delegation_chain_update` —— 更新一条委派链。 */
export function delegationChainUpdate(args: Record<string, unknown>): DelegationChain {
  const id = String(args.id ?? '');
  const updates = (args.updates ?? {}) as UpdateDelegationChainFields;
  const all = readJsonArray<DelegationChain>(chainsPath());
  const idx = all.findIndex((c) => c.id === id);
  if (idx === -1) {
    throw new Error(`委派链不存在：${id}`);
  }
  const prev = all[idx];
  const next: DelegationChain = {
    ...prev,
    ...updates,
    id: prev.id,
    createdAt: prev.createdAt,
    updatedAt: nowRfc3339(),
  };
  all[idx] = next;
  writeJsonArray(chainsPath(), all);
  return next;
}

/** `delegation_chain_delete` —— 删一条委派链（幂等）。 */
export function delegationChainDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const all = readJsonArray<DelegationChain>(chainsPath());
  const idx = all.findIndex((c) => c.id === id);
  if (idx === -1) return;
  all.splice(idx, 1);
  writeJsonArray(chainsPath(), all);
}

/** `delegation_chain_start` —— 启动一条委派链（状态机）。 */
export function delegationChainStart(args: Record<string, unknown>): DelegationChain {
  return setChainStatus(args, 'running', 0);
}

/** `delegation_chain_stop` —— 暂停一条委派链（状态机）。 */
export function delegationChainStop(args: Record<string, unknown>): DelegationChain {
  const id = String(args.id ?? '');
  const all = readJsonArray<DelegationChain>(chainsPath());
  const idx = all.findIndex((c) => c.id === id);
  if (idx === -1) {
    throw new Error(`委派链不存在：${id}`);
  }
  const prev = all[idx];
  const next: DelegationChain = {
    ...prev,
    // ⭐ 暂停**保留进度**（继续跑时还要用）
    status: 'paused',
    updatedAt: nowRfc3339(),
  };
  all[idx] = next;
  writeJsonArray(chainsPath(), all);
  return next;
}

function setChainStatus(
  args: Record<string, unknown>,
  status: DelegationStatus,
  progress: number,
): DelegationChain {
  const id = String(args.id ?? '');
  const all = readJsonArray<DelegationChain>(chainsPath());
  const idx = all.findIndex((c) => c.id === id);
  if (idx === -1) {
    throw new Error(`委派链不存在：${id}`);
  }
  const prev = all[idx];
  const next: DelegationChain = {
    ...prev,
    status,
    progress,
    updatedAt: nowRfc3339(),
  };
  all[idx] = next;
  writeJsonArray(chainsPath(), all);
  return next;
}

/** `task_queue_list` —— 列出任务队列。 */
export function taskQueueList(): QueuedTask[] {
  return readJsonArray<QueuedTask>(tasksPath());
}

/** `task_queue_create` —— 新建一个排队任务。 */
export function taskQueueCreate(args: Record<string, unknown>): QueuedTask {
  const input = (args.input ?? {}) as CreateQueuedTaskInput;
  const title = String(input.title ?? '').trim();
  if (title.length === 0) {
    throw new Error('任务标题不能为空');
  }
  const now = nowRfc3339();
  const task: QueuedTask = {
    id: randomUUID(),
    title,
    description: input.description,
    type: input.type ?? 'generic',
    priority: input.priority ?? 'medium',
    status: 'pending',
    assignee: input.assignee,
    delegationChainId: input.delegationChainId,
    metadata: input.metadata,
    createdAt: now,
    updatedAt: now,
  };
  const all = readJsonArray<QueuedTask>(tasksPath());
  all.push(task);
  writeJsonArray(tasksPath(), all);
  return task;
}
