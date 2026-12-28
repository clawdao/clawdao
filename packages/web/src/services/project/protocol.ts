/**
 * Project Protocol Service
 *
 * 管理与项目的协议通信：
 *   - 读取项目 manifest 中的 protocol 声明
 *   - 通过 HTTP 调用项目 API 端点
 *   - 提交和查询跨项目任务
 *
 * 协议文档：docs/architecture/protocol.md
 */

import { invoke } from '@/services/tauri';
import { readProjectMeta } from '../../apps/project/services/projectMeta';
import type {
  ProjectMeta,
  ProjectProtocol,
  ProtocolAction,
  ProtocolTaskRecord,
  ProtocolHealthResult,
} from '../../apps/project/types';
import { withLocalEndpoint } from '../http/localEndpoint';

// ============================================================
// Manifest 读取
// ============================================================

/** 读取项目根目录下的 protocol 声明 */
export async function readProjectProtocol(
  rootPath: string,
): Promise<ProjectProtocol | null> {
  const result = await readProjectMeta(rootPath);
  if (result.status !== 'ok') return null;
  return (result.meta.protocol as ProjectProtocol) ?? null;
}

/** 读取项目的 actions 列表 */
export async function getProjectActions(
  rootPath: string,
): Promise<Record<string, ProtocolAction>> {
  const protocol = await readProjectProtocol(rootPath);
  return protocol?.actions ?? {};
}

/** 读取项目的 configKeys */
export async function getProjectConfigKeys(
  rootPath: string,
): Promise<string[]> {
  const protocol = await readProjectProtocol(rootPath);
  return protocol?.configKeys ?? [];
}

/** 读取项目的 lifecycle 配置 */
export async function getProjectLifecycle(
  rootPath: string,
): Promise<ProjectProtocol['lifecycle'] | null> {
  const protocol = await readProjectProtocol(rootPath);
  return protocol?.lifecycle ?? null;
}

// ============================================================
// HTTP 调用（§8：一律经 Tauri proxy_http_request，禁止浏览器 fetch）
// ============================================================

interface ProxyHttpResponse {
  status: number;
  body: string;
}

/** 从 manifest 解析项目 API 基地址：ports.web > 第一个端口；无端口返回 null。 */
async function buildBaseUrl(rootPath: string): Promise<string | null> {
  const result = await readProjectMeta(rootPath);
  if (result.status !== 'ok') return null;
  const ports = result.meta.ports;
  const port = ports?.web ?? ports?.frontend ?? (ports ? Object.values(ports)[0] : undefined);
  return typeof port === 'number' && port > 0 ? `http://127.0.0.1:${port}` : null;
}

/** 调用项目 HTTP API（经 Rust HTTP proxy，CORS-safe） */
export async function callProjectApi<T = unknown>(
  rootPath: string,
  path: string,
  method: 'GET' | 'POST' | 'PUT' = 'GET',
  body?: Record<string, unknown>,
): Promise<{ ok: boolean; data?: T; error?: string }> {
  const baseUrl = await buildBaseUrl(rootPath);
  if (!baseUrl) {
    return { ok: false, error: '项目未声明 HTTP 端口（.clawdao/project.json ports）' };
  }
  const url = `${baseUrl}${path}`;

  try {
    const result = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: withLocalEndpoint({
        url,
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body && method !== 'GET' ? { bodyJson: body } : {}),
      }),
    });
    let data: any = null;
    try {
      data = JSON.parse(result.body);
    } catch {
      data = null;
    }
    if (result.status < 200 || result.status >= 300) {
      return { ok: false, error: data?.error || `HTTP ${result.status}` };
    }
    return { ok: true, data: data as T };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

// ============================================================
// 健康检查
// ============================================================

/** 检查项目 HTTP 服务是否健康（healthEndpoint 由 manifest lifecycle 声明，默认 /api/health） */
export async function checkProjectHealth(
  rootPath: string,
): Promise<ProtocolHealthResult | null> {
  const protocol = await readProjectProtocol(rootPath);
  const endpoint = protocol?.lifecycle?.healthEndpoint || '/api/health';
  const { ok, data } = await callProjectApi<ProtocolHealthResult>(
    rootPath, endpoint, 'GET',
  );
  return ok ? data ?? null : null;
}

// ============================================================
// 配置共享
// ============================================================

/** 读取项目当前配置 */
export async function getProjectConfig(
  rootPath: string,
): Promise<Record<string, string> | null> {
  const { ok, data } = await callProjectApi<Record<string, string>>(
    rootPath, '/api/v1/config', 'GET',
  );
  return ok ? data ?? null : null;
}

/** 向项目推送配置变更 */
export async function setProjectConfig(
  rootPath: string,
  config: Record<string, string>,
): Promise<boolean> {
  const { ok } = await callProjectApi(
    rootPath, '/api/v1/config', 'PUT', config,
  );
  return ok;
}

// ============================================================
// 任务管理
// ============================================================

/** 提交任务到项目 */
export async function submitProjectTask(
  rootPath: string,
  taskType: string,
  params: Record<string, unknown> = {},
): Promise<{ taskId?: string; error?: string }> {
  const { ok, data, error } = await callProjectApi<{ taskId: string; status: string }>(
    rootPath,
    '/api/v1/tasks',
    'POST',
    { type: taskType, params },
  );
  if (!ok) return { error };
  return { taskId: data?.taskId };
}

/** 查询项目任务列表 */
export async function listProjectTasks(
  rootPath: string,
  filter?: { type?: string; status?: string },
): Promise<ProtocolTaskRecord[]> {
  const params = new URLSearchParams();
  if (filter?.type) params.set('type', filter.type);
  if (filter?.status) params.set('status', filter.status);
  const qs = params.toString();

  const { ok, data } = await callProjectApi<{ tasks: ProtocolTaskRecord[] }>(
    rootPath, `/api/v1/tasks${qs ? `?${qs}` : ''}`, 'GET',
  );
  return ok ? data?.tasks ?? [] : [];
}

/** 查询项目能力列表（兼容旧版，调用 capabilities 端点） */
export async function fetchProjectCapabilities(
  rootPath: string,
): Promise<{ actions: Record<string, ProtocolAction> } | null> {
  const { ok, data } = await callProjectApi<{ actions: Record<string, ProtocolAction> }>(
    rootPath, '/api/v1/capabilities', 'GET',
  );
  return ok ? data ?? null : null;
}
