/**
 * apps/project/services/projectWorkspaceApi.ts —— 平台项目工作区数据层（plan 200 W2/W4）
 *
 * 消费 ddn-hub v1.8.19 plan 060 的接口：
 * - 工作区聚合：`GET /api/v1/project/projects/:uuid/workspace`
 * - 计划：`GET/POST /api/v1/project/projects/:uuid/plans`、`POST /api/v1/project/plans/:uuid/complete`、`DELETE /api/v1/project/plans/:uuid`
 * - 资产：`GET/POST /api/v1/project/projects/:uuid/assets`、`DELETE /api/v1/project/assets/:uuid`
 * - 成员：`POST /api/v1/project/projects/:uuid/members`、`PUT /api/v1/project/members/:uuid/duty`
 * - 执行配置：`GET/PUT /api/v1/project/projects/:uuid/execution-config`（冻结键 instruction/connectors/employees）
 * - 删除申请：`POST/GET /api/v1/project/projects/:uuid/delete-requests`
 * - 平台项目：`POST /api/v1/project/projects`、`DELETE /api/v1/project/projects/:uuid`
 *
 * 传输唯一出口：`accountFetch`（sidecar 代理）；凭证唯一入口：`getDdnHubAuthHeaders`。
 * 错误透传服务端 `msg` 与 HTTP 状态码（403 `PROJECT_DELETE_ADMIN_ONLY` 等由上层展示原文）。
 */

import { getDdnHubAuthHeaders } from '../../../services/accountBridge';
import { getAccountBaseUrl } from '../../../services/ddnHubConfig';
import { accountFetch } from '../../../services/http/accountFetch';

export interface ProjectApiEnvelope<T> {
  status?: number;
  success?: boolean;
  msg?: string;
  message?: string;
  error?: string;
  data?: T | null;
}

export class ProjectApiError extends Error {
  status?: number;
  code?: string | null;

  constructor(message: string, status?: number, code?: string | null) {
    super(message);
    this.name = 'ProjectApiError';
    this.status = status;
    this.code = code ?? null;
  }
}

export function isAdminOnlyDeleteError(error: unknown): boolean {
  if (!error) return false;
  const record = error as { code?: unknown; message?: unknown };
  if (String(record.code ?? '') === 'PROJECT_DELETE_ADMIN_ONLY') return true;
  return /仅平台管理员可删除/.test(String(record.message ?? ''));
}

export function errorMessage(error: unknown, fallback = '操作失败'): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface RequestOptions {
  method?: HttpMethod;
  body?: Record<string, unknown>;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const auth = await getDdnHubAuthHeaders();
  if (!auth.Authorization) {
    throw new ProjectApiError('需要登录 ddn-hub 账号后才能操作平台项目', 401, 'AUTH_REQUIRED');
  }
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { ...auth };
  if (options.body) headers['Content-Type'] = 'application/json';

  const result = await accountFetch({
    url: `${getAccountBaseUrl()}${path}`,
    method,
    headers,
    body: options.body,
  });

  const payload = (result.json as ProjectApiEnvelope<T> | null) ?? null;
  if (result.status === 401) {
    throw new ProjectApiError(payload?.msg || '登录已失效，请重新登录', 401, 'AUTH_REQUIRED');
  }
  const okEnvelope = Boolean(payload) && (payload?.status === 0 || payload?.success === true);
  if (!result.ok || !okEnvelope) {
    const dataRecord = (payload?.data ?? null) as Record<string, unknown> | null;
    const code =
      typeof dataRecord?.code === 'string'
        ? dataRecord.code
        : typeof (payload as Record<string, unknown> | null)?.code === 'string'
          ? String((payload as Record<string, unknown>).code)
          : null;
    throw new ProjectApiError(
      payload?.msg || payload?.message || payload?.error || result.error || `HTTP ${result.status}`,
      result.status,
      code,
    );
  }
  return (payload?.data ?? null) as T;
}

// ============================================================
// 类型
// ============================================================

export interface ProjectPlanItem {
  uuid: string;
  projectUuid?: string;
  title: string;
  status: 'todo' | 'done';
  sortOrder?: number;
  doneBy?: string | null;
  doneAt?: string | null;
}

export interface ProjectAsset {
  uuid: string;
  projectUuid?: string;
  name: string;
  type: string;
  source?: string;
  url?: string;
  metadata?: Record<string, unknown>;
  createdAt?: string | null;
}

export interface ProjectMember {
  uuid?: string;
  userUuid?: string;
  userId?: number | string;
  name?: string;
  nickname?: string;
  username?: string;
  role?: string;
  metadata?: { duty?: string; [key: string]: unknown } | null;
  user?: { name?: string; nickname?: string; username?: string; email?: string } | null;
  [key: string]: unknown;
}

export interface ProjectWorkspaceTask {
  uuid?: string;
  id?: number | string;
  name?: string;
  title?: string;
  description?: string | null;
  status?: number | string;
  assigneeUuid?: string | null;
  category?: string | null;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ProjectExecutionEmployee {
  id: string;
  name: string;
}

export interface ProjectExecutionConfig {
  instruction: string;
  connectors: string[];
  employees: ProjectExecutionEmployee[];
}

export interface ProjectDeleteRequestRecord {
  uuid?: string;
  projectUuid?: string;
  status?: string | number;
  reason?: string | null;
  createdAt?: string;
  [key: string]: unknown;
}

export interface ProjectWorkspaceData {
  project: Record<string, unknown>;
  executionConfig: ProjectExecutionConfig;
  tasks: ProjectWorkspaceTask[];
  planItems: ProjectPlanItem[];
  assets: ProjectAsset[];
  members: ProjectMember[];
  app: Record<string, unknown> | null;
  timeline: Array<Record<string, unknown>>;
}

export interface ProjectOnlineInfo {
  online: boolean;
  url?: string;
  slug?: string;
}

// ============================================================
// 归一化（字段缺失 / 脏数据安全）
// ============================================================

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function normalizeExecutionConfig(raw: unknown): ProjectExecutionConfig {
  const record = asRecord(raw);
  const connectors: string[] = [];
  for (const item of asArray(record.connectors)) {
    if (typeof item === 'string' && item.trim().length > 0) connectors.push(item);
  }
  return {
    instruction: typeof record.instruction === 'string' ? record.instruction : '',
    connectors,
    employees: asArray(record.employees)
      .map((item) => asRecord(item))
      .filter((item) => typeof item.id === 'string' && item.id.trim().length > 0)
      .map((item) => ({
        id: String(item.id).trim(),
        name: typeof item.name === 'string' ? item.name : '',
      })),
  };
}

function normalizePlanItem(raw: unknown): ProjectPlanItem {
  const record = asRecord(raw);
  return {
    uuid: typeof record.uuid === 'string' ? record.uuid : '',
    projectUuid: typeof record.projectUuid === 'string' ? record.projectUuid : undefined,
    title: typeof record.title === 'string' ? record.title : '',
    status: record.status === 'done' ? 'done' : 'todo',
    sortOrder: typeof record.sortOrder === 'number' ? record.sortOrder : 0,
    doneBy: typeof record.doneBy === 'string' ? record.doneBy : null,
    doneAt: typeof record.doneAt === 'string' ? record.doneAt : null,
  };
}

function normalizeAsset(raw: unknown): ProjectAsset {
  const record = asRecord(raw);
  return {
    uuid: typeof record.uuid === 'string' ? record.uuid : '',
    projectUuid: typeof record.projectUuid === 'string' ? record.projectUuid : undefined,
    name: typeof record.name === 'string' ? record.name : '',
    type: typeof record.type === 'string' ? record.type : 'doc',
    source: typeof record.source === 'string' ? record.source : undefined,
    url: typeof record.url === 'string' ? record.url : undefined,
    metadata: record.metadata && typeof record.metadata === 'object'
      ? (record.metadata as Record<string, unknown>)
      : undefined,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : null,
  };
}

export function normalizeWorkspace(raw: unknown): ProjectWorkspaceData {
  const record = asRecord(raw);
  const membersRaw = asArray(record.members);
  return {
    project: asRecord(record.project),
    executionConfig: normalizeExecutionConfig(record.executionConfig),
    tasks: asArray(record.tasks).map((item) => asRecord(item) as ProjectWorkspaceTask),
    planItems: asArray(record.planItems).map(normalizePlanItem),
    assets: asArray(record.assets).map(normalizeAsset),
    members: membersRaw.map((item) => asRecord(item) as ProjectMember),
    app: record.app && typeof record.app === 'object' ? asRecord(record.app) : null,
    timeline: asArray(record.timeline).map((item) => asRecord(item)),
  };
}

/** 成员显示名（服务端不同来源字段不一，按优先级回落）。 */
export function memberDisplayName(member: ProjectMember): string {
  const user = asRecord(member.user);
  const candidates = [
    member.name,
    member.nickname,
    member.username,
    user.name,
    user.nickname,
    user.username,
    member.userUuid,
    member.uuid,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '未命名成员';
}

/** 从工作区 `app` 推导在线状态 / 在线地址（AppInstance：status + pages[{stage,slug,url}]）。 */
export function onlineInfoFromWorkspace(
  workspace: Pick<ProjectWorkspaceData, 'app'> | null | undefined,
): ProjectOnlineInfo {
  const app = workspace?.app;
  if (!app) return { online: false };
  const status = app.status;
  const online =
    status === 'active' || status === 'online' || app.online === true || app.isOnline === true;
  const pages = asArray(app.pages).map((page) => asRecord(page));
  const pageWithUrl = pages.find((page) => typeof page.url === 'string' && page.url);
  const page = pageWithUrl ?? pages[0] ?? {};
  let url = '';
  for (const candidate of [page.url, app.url, app.publicUrl, app.onlineUrl]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      url = candidate;
      break;
    }
  }
  let slug: string | undefined;
  if (typeof page.slug === 'string' && page.slug) slug = page.slug;
  else if (typeof app.slug === 'string' && app.slug) slug = app.slug;
  return {
    online,
    ...(url ? { url } : {}),
    ...(slug ? { slug } : {}),
  };
}

// ============================================================
// 工作区
// ============================================================

export async function fetchProjectWorkspace(projectUuid: string): Promise<ProjectWorkspaceData> {
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/workspace`,
  );
  return normalizeWorkspace(data);
}

// ============================================================
// 计划事项
// ============================================================

export async function createPlanItem(
  projectUuid: string,
  title: string,
): Promise<ProjectPlanItem> {
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/plans`,
    { method: 'POST', body: { title } },
  );
  return normalizePlanItem(data);
}

export async function completePlanItem(
  itemUuid: string,
  done: boolean,
): Promise<ProjectPlanItem> {
  const data = await request<unknown>(
    `/api/v1/project/plans/${encodeURIComponent(itemUuid)}/complete`,
    { method: 'POST', body: { done } },
  );
  return normalizePlanItem(data);
}

export async function deletePlanItem(itemUuid: string): Promise<void> {
  await request<unknown>(`/api/v1/project/plans/${encodeURIComponent(itemUuid)}`, {
    method: 'DELETE',
  });
}

// ============================================================
// 资产
// ============================================================

export async function createAsset(
  projectUuid: string,
  input: { name: string; type?: string; source?: string; url?: string },
): Promise<ProjectAsset> {
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/assets`,
    { method: 'POST', body: { ...input } },
  );
  return normalizeAsset(data);
}

export async function deleteAsset(assetUuid: string): Promise<void> {
  await request<unknown>(`/api/v1/project/assets/${encodeURIComponent(assetUuid)}`, {
    method: 'DELETE',
  });
}

// ============================================================
// 成员
// ============================================================

export async function addWorkspaceMembers(
  projectUuid: string,
  input: { userUuids: string[]; role?: 'admin' | 'member' | 'viewer'; duty?: string },
): Promise<unknown> {
  return request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/members`,
    { method: 'POST', body: { ...input } },
  );
}

export async function updateMemberDuty(memberUuid: string, duty: string): Promise<unknown> {
  return request<unknown>(
    `/api/v1/project/members/${encodeURIComponent(memberUuid)}/duty`,
    { method: 'PUT', body: { duty } },
  );
}

// ============================================================
// 执行配置（冻结键 instruction / connectors / employees）
// ============================================================

export async function fetchExecutionConfig(projectUuid: string): Promise<ProjectExecutionConfig> {
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/execution-config`,
  );
  return normalizeExecutionConfig(data);
}

export async function updateExecutionConfig(
  projectUuid: string,
  input: Partial<ProjectExecutionConfig>,
): Promise<ProjectExecutionConfig> {
  const body: Record<string, unknown> = {};
  if (input.instruction !== undefined) body.instruction = input.instruction;
  if (input.connectors !== undefined) body.connectors = input.connectors;
  if (input.employees !== undefined) body.employees = input.employees;
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/execution-config`,
    { method: 'PUT', body },
  );
  return normalizeExecutionConfig(data);
}

// ============================================================
// 平台项目创建 / 删除 / 删除申请
// ============================================================

export async function createRemoteProject(input: {
  name: string;
  description?: string;
  tags?: string[];
  code?: string;
}): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { name: input.name };
  if (input.description) body.description = input.description;
  if (input.tags?.length) body.tags = input.tags;
  if (input.code) body.code = input.code;
  const data = await request<unknown>('/api/v1/project/projects', { method: 'POST', body });
  return asRecord(data);
}

/** 从创建响应里取项目 uuid（服务端可能返回 `{ uuid }` 或 `{ project: { uuid } }`）。 */
export function readProjectUuid(payload: unknown): string | null {
  const record = asRecord(payload);
  const direct = record.uuid;
  if (typeof direct === 'string' && direct) return direct;
  const nested = asRecord(record.project).uuid;
  return typeof nested === 'string' && nested ? nested : null;
}

export async function deleteRemoteProject(projectUuid: string): Promise<void> {
  await request<unknown>(`/api/v1/project/projects/${encodeURIComponent(projectUuid)}`, {
    method: 'DELETE',
  });
}

export async function submitDeleteRequest(
  projectUuid: string,
  reason?: string,
): Promise<ProjectDeleteRequestRecord | null> {
  const body: Record<string, unknown> = {};
  if (reason && reason.trim()) body.reason = reason.trim();
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/delete-requests`,
    { method: 'POST', body: Object.keys(body).length ? body : undefined },
  );
  return data && typeof data === 'object' ? asRecord(data) : null;
}

export async function listDeleteRequests(
  projectUuid: string,
): Promise<ProjectDeleteRequestRecord[]> {
  const data = await request<unknown>(
    `/api/v1/project/projects/${encodeURIComponent(projectUuid)}/delete-requests`,
  );
  const list = Array.isArray(data) ? data : asArray(asRecord(data).items);
  return list.map((item) => asRecord(item) as ProjectDeleteRequestRecord);
}

/** 删除申请里是否存在待处理（pending）记录（兼容 status 字符串 / 数字枚举）。 */
export function hasPendingDeleteRequest(records: readonly ProjectDeleteRequestRecord[]): boolean {
  return records.some((item) => {
    const status = item.status;
    if (typeof status === 'string') return status.toLowerCase() === 'pending';
    return status === 0;
  });
}
