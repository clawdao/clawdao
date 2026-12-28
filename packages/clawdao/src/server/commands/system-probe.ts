/**
 * 三条**此前从未工作过**的命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * | 命令 | 前端调用点 | 作用 |
 * |---|---|---|
 * | `db_ping` | `services/health/check.ts:50` | 健康检查：数据库通不通 |
 * | `get_server_runtime_status` | `services/serverRuntime.ts:10` | 服务运行时状态 |
 * | `resolve_canonical_path` | `services/appDock/dockOpener.ts:153` | 路径规范化 + 存在性 |
 *
 * ## ⭐ 它们在**两种形态下都是坏的**
 *
 * Rust 侧**没有**这三条命令 ⇒ 桌面端 `invoke()` 同样找不到实现。
 * ⇒ 这不是「迁移」，是**补齐**。
 */

/* ------------------------------------------------------------------ 类型 */

import { existsSync, statSync } from 'fs';
import { resolve as resolvePath } from 'path';

import { getMainDb } from '../db';
import { getGatewayEndpoint } from '../gateway-endpoint';

/** 前端 `ResolveCanonicalPathResult`（`packages/web/src/services/appDock/dockOpener.ts`）。 */
export interface ResolveCanonicalPathResult {
  exists: boolean;
  isDir: boolean | null;
}

/**
 * 前端 `ServerRuntimeInfo`（`packages/shared-types/src/index.ts`）。
 *
 * ⚠️ `status` 的取值是 `'stopped' | 'starting' | 'running' | 'error'`。
 */
export interface ServerRuntimeInfo {
  status: 'stopped' | 'starting' | 'running' | 'error';
  port: number;
  hostname: string;
  pid?: number;
  startedAt?: string;
  error?: string;
}

/* ------------------------------------------------------------ 命令实现 */

/**
 * `db_ping` —— 数据库健康探针。
 *
 * ⭐ 语义：**通 ⇒ 正常返回；不通 ⇒ 抛错**（前端 `checkDatabase` 靠
 *   catch 把 level 标成 `critical`）⇒ **不能**吞掉异常返回 `false`。
 */
export function dbPing(): void {
  const db = getMainDb();
  // 真打一次查询（只探连通性，不改数据）
  db.prepare('SELECT 1 AS ok').get();
}

/**
 * `get_server_runtime_status` —— 服务运行时状态。
 *
 * ⭐ 在 sidecar 形态下，「服务运行时」**就是 sidecar 自己**
 *   （浏览器形态没有独立的桌面端进程）⇒ 报 gateway 的真实端口与 pid。
 */
export function getServerRuntimeStatus(): ServerRuntimeInfo {
  const gw = getGatewayEndpoint();
  return {
    status: 'running',
    port: gw.port,
    hostname: gw.host,
    pid: gw.pid ?? process.pid,
    startedAt: gw.startedAt ?? undefined,
  };
}

/**
 * `resolve_canonical_path` —— 规范化路径并报告它是否存在。
 *
 * ⭐ 前端只关心两件事：**存不存在**、**是不是目录**
 *   （`dockOpener` 用来决定「打开目录」还是「打开文件」）。
 * ⭐ 路径不存在时 `isDir` 是 **null**（不是 false）—— 前端据此区分
 *   「不存在」与「存在但不是目录」。
 */
export function resolveCanonicalPath(args: Record<string, unknown>): ResolveCanonicalPathResult {
  const raw = String(args.path ?? '');
  if (raw.length === 0) {
    return { exists: false, isDir: null };
  }
  const abs = resolvePath(raw);
  if (!existsSync(abs)) {
    return { exists: false, isDir: null };
  }
  try {
    return { exists: true, isDir: statSync(abs).isDirectory() };
  } catch {
    // 存在但 stat 不了（权限 / 是坏符号链接）⇒ 报存在、类型未知
    return { exists: true, isDir: null };
  }
}
