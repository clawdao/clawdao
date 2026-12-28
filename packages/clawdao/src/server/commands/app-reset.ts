/**
 * `reset_app_state` + `start_service` 的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust
 *
 * | 命令 | Rust | 形状 |
 * |---|---|---|
 * | `reset_app_state` | `core/reset.rs` | `ResetStateResult`（**snake_case**） |
 * | `start_service` | `commands/services.rs` | `ServiceStartResult`（camelCase） |
 *
 * ⭐ `ResetStateResult` **没有** `rename_all` ⇒ 字段是 **snake_case**
 *   （`reset_at` / `cleared_keys` / `cleared_db_tables` / `cleared_paths` /
 *   `retained_paths` / `tombstoned_paths`）。
 * ⭐ 命令参数：`reset_app_state` 的 `level`（u32，1/2/3）、`start_service` 的 `name`。
 */

import { existsSync, readFileSync, rmSync } from 'fs';
import { join, resolve as resolvePath, sep } from 'path';

import { getClawdaoConfigHome, getClawdaoHome } from '../paths';
import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** Rust `ResetStateResult`（snake_case）。 */
export interface ResetStateResult {
  level: number;
  reset_at: string;
  cleared_keys: string[];
  /** 被清空的表（行被 DELETE）。 */
  cleared_db_tables: string[];
  cleared_paths: string[];
  retained_paths: string[];
  tombstoned_paths: string[];
}

/** 前端用的 `ServiceStartResult` 形状（`ServicesTab.tsx:107`）。 */
export interface ServiceStartResult {
  success: boolean;
  info?: Record<string, unknown> | null;
  error?: string | null;
}

/* ------------------------------------------------- reset 的常量（照搬 Rust） */

/** Rust `L1_STORE_KEYS` —— settings.json 里清掉的瞬态键。 */
export const L1_STORE_KEYS: readonly string[] = [
  'workspaceRoot',
  'projectCwd',
  'projectRecents',
  'sessionProjects',
  'sessionPins',
  'sessionEmployeeBindings',
];

/** Rust `L1_DB_TABLES`。 */
export const L1_DB_TABLES: readonly string[] = ['logs', 'telemetry', 'memories', 'instances'];

/** Rust `MEMV2_DB_TABLES`。 */
export const MEMV2_DB_TABLES: readonly string[] = [
  'memories_v2',
  'episodes_v2',
  'scratchpad_v2',
  'memory_kb_links',
  'extraction_queue',
];

/** Rust `L2_USER_DATA_SUBDIRS` —— `clawdao_home()` 下**只删这些**（用户项目目录不动）。 */
export const L2_USER_DATA_SUBDIRS: readonly string[] = [
  'sessions',
  'memories',
  'knowledge',
  'review',
  'images',
  'voices',
  'videos',
  'agents',
  'scratch',
  'archived',
  'final',
];

/* ------------------------------------------------------------ 命令实现 */

/**
 * `reset_app_state` —— 按级别重置应用状态。
 *
 * | level | 做什么（照搬 Rust `core/reset.rs`） |
 * |---|---|
 * | 1 | 只清 L1（settings 瞬态键 + DB 的 L1 表 + memory v2 表） |
 * | 2 | L1 + 删 `clawdao_home()` 下的 L2 子目录 + 旧 `~/.clawdao/sessions/` |
 * | 3 | 同 L2 |
 *
 * ⚠️ **安全网**（照搬 Rust）：删目录前先 canonicalize 并确认目标
 *   仍在 `clawdao_home()` 之内 ⇒ symlink 逃逸被拒（记入 `retained_paths`）。
 */
export function resetAppState(args: Record<string, unknown>): ResetStateResult {
  const level = Number(args.level);
  if (!Number.isInteger(level) || level < 1 || level > 3) {
    throw new Error(`Unsupported reset level: ${String(args.level)}; expected 1, 2, or 3`);
  }

  const base = getClawdaoHome();
  const clearedPaths: string[] = [];
  const retainedPaths: string[] = [];
  const tombstonedPaths: string[] = [];

  // ① L2/L3：删 `clawdao_home()` 下的子目录
  if (level >= 2) {
    for (const name of L2_USER_DATA_SUBDIRS) {
      const target = join(base, name);
      if (!existsSync(target)) continue;
      // ⭐ 安全网：目标必须在 base 之内（防 symlink 逃逸）
      // ⚠️ 分隔符必须用 `sep`（Windows 上是反斜杠）—— 写死 '/' 时
      //   `startsWith` 恒为 false ⇒ **每一个** L2 子目录都被判成「越界」
      //   ⇒ 全部进 retainedPaths ⇒ **L2 清理在 Windows 上永远不发生**
      //   （方向是安全的：不误删，但也永远不清）。
      const resolvedTarget = resolvePath(target);
      const resolvedBase = resolvePath(base);
      if (!resolvedTarget.startsWith(resolvedBase + sep) && resolvedTarget !== resolvedBase) {
        retainedPaths.push(target);
        continue;
      }
      try {
        rmSync(target, { recursive: true, force: true });
        clearedPaths.push(target);
      } catch {
        retainedPaths.push(target);
      }
    }
    // ⭐ 旧 `~/.clawdao/sessions/` 也清（否则 sidecar 的一次性迁移会把它复活）
    const legacy = join(getClawdaoConfigHome(), 'sessions');
    if (existsSync(legacy)) {
      try {
        rmSync(legacy, { recursive: true, force: true });
        clearedPaths.push(legacy);
      } catch {
        retainedPaths.push(legacy);
      }
    }
  }

  // ② L1：清 DB 表（所有级别都清）
  const clearedDbTables = clearL1DbTables();

  return {
    level,
    reset_at: nowRfc3339(),
    cleared_keys: [...L1_STORE_KEYS],
    cleared_db_tables: clearedDbTables,
    cleared_paths: clearedPaths,
    retained_paths: retainedPaths,
    tombstoned_paths: tombstonedPaths,
  };
}

/** 清 L1 的 DB 表（照搬 Rust `clear_l1_db_tables`）。 */
function clearL1DbTables(): string[] {
  const db = getMainDb();
  const tables = [
    ...L1_DB_TABLES,
    ...MEMV2_DB_TABLES,
    // ⭐ v1.0.38 / plan 166 W0-8 —— 空间根的真值在 sidecar（`space_settings`）。
    //   L1 的语义是「清 sidebar 根路径等瞬态」（`L1_STORE_KEYS` 里的 `workspaceRoot`），
    //   ⇒ 这里必须一起清，否则「重置」之后 sidecar 仍指着一个旧根，
    //   而 `restoreWorkspace` 只认 sidecar ⇒ 用户会看到重置没生效。
    //   ⚠️ 不放进 `L1_DB_TABLES`：那个数组是 Rust 侧的**逐字镜像**（有守卫比对），
    //   而这张表是 sidecar 独有的。
    'space_settings',
    // ⭐ v1.0.38 / plan 166 W0-4 —— 垃圾箱记录行同理：重置后 sidecar 不该还记着
    //   一堆「原路径在旧根」的条目（实体可能还在 .trash 里，但记录已对不上）。
    //   ⚠️ 同样不放进 `L1_DB_TABLES`（那是 Rust 侧的逐字镜像，有守卫比对）。
    'trash_entries',
    // ⭐ v1.0.38 / plan 166 W2-1 —— 持久化知识图谱是**纯派生数据**（真值在
    //   `kb_file_index` 与 `memory_kb_links`）。重置会清 `memory_kb_links`，
    //   不清图就会留下一堆指向已删记忆的幽灵节点。
    //   ⚠️ 同样不放进 `L1_DB_TABLES`（那是 Rust 侧的逐字镜像，有守卫比对）。
    'kg_nodes',
    'kg_edges',
    'kg_meta',
    // ⭐ v1.0.38 / plan 166 W2-6 —— L4 整理的运行记录与提案同理：提案里的 `files`
    //   指向索引里的文件，重置清掉索引后它们全是悬空引用；留着只会让用户看到
    //   「接受」之后报「文件已不在索引里」。
    //   ⚠️ 同样不放进 `L1_DB_TABLES`（那是 Rust 侧的逐字镜像，有守卫比对）。
    'kb_ai_runs',
    'kb_ai_proposals',
    'space_ai_settings',
    // ⭐ v1.0.38 / plan 166 W2-3 —— L2 分类缓存与运行记录（重置应用必须一起清）
    'kb_ai_summaries',
    'kb_ai_classify_runs',
  ];
  for (const t of tables) {
    try {
      db.prepare(`DELETE FROM ${t}`).run();
    } catch {
      // 表不存在（老库）⇒ 跳过
    }
  }
  return tables;
}

/**
 * `start_service` —— 启动一个「服务清单」里的服务。
 *
 * ⭐ 照搬 Rust `commands/services.rs::start_service`：
 *   - 清单不存在 ⇒ 报错（`service manifest not found: <path>`）
 *   - `runtime = 'remote'` ⇒ **不 spawn**，直接报「running」
 *   - `runtime = 'bun' | 'node'` ⇒ Rust 会 spawn 一个内嵌 agent-server；
 *     ⭐ 浏览器形态下 **sidecar 自己就是那个 agent-server** ⇒ 不能再 spawn 一个
 *     ⇒ 这里如实返回失败并说明原因（不假装成功）。
 */
export function startService(args: Record<string, unknown>): ServiceStartResult {
  const name = String(args.name ?? '').trim();
  if (name.length === 0) {
    throw new Error('服务名不能为空');
  }
  const dir = join(getClawdaoConfigHome(), 'services');
  const path = join(dir, `${name}.json`);
  if (!existsSync(path)) {
    throw new Error(`service manifest not found: ${path}`);
  }
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `service manifest 解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const runtime = String(manifest.runtime ?? 'bun');
  const manifestName = String(manifest.name ?? name);
  const manifestVersion = String(manifest.version ?? '');
  const manifestPort = typeof manifest.port === 'number' ? manifest.port : null;

  if (runtime === 'remote') {
    // ⭐ 远端服务不 spawn，只报 running（照搬 Rust）
    return {
      success: true,
      info: {
        name: manifestName,
        version: manifestVersion,
        status: 'running',
        port: manifestPort,
        hostname: '127.0.0.1',
        pid: null,
        token: null,
        startedAt: nowRfc3339(),
        error: null,
      },
      error: null,
    };
  }

  // ⭐ 本地服务：浏览器形态下 sidecar **自己就是** agent-server
  //   ⇒ 无法也不该再 spawn 一个 ⇒ 如实返回失败。
  return {
    success: false,
    info: null,
    error: `本地服务 ${manifestName} 由桌面端 agent-server 托管；浏览器形态下请改用 remote 类型的服务清单`,
  };
}
