/**
 * memoryTools — Phase 4 M4.1–M4.4
 *
 * Pi `ToolDefinition`s for the new memory system. Adds 6 storage-level
 * tools (memory_add / memory_search / memory_list / memory_get /
 * memory_delete / memory_stats) that operate on the v2 SQLite store via
 * `memoryManager`. The legacy file-based memory_write / memory_read /
 * memory_search_file tools remain for the workspace file flow (SOUL.md
 * / USER.md / MEMORY.md), and the original `memory_search` keeps its
 * name pointing at the new store so LLMs that have learned the old name
 * keep working — the same name, better backend.
 *
 * ## Boundaries
 *
 *   - This file: ToolDefinition factories + parameter schemas.
 *   - Not in this file: actual store CRUD (delegated to memoryManager).
 *
 * ## Error handling
 *
 *   `execute()` MUST never throw — failures are encoded as text content
 *   with `details.error: true`. Matches the kbSearch / kbAdd contract.
 */
// file-length-exempt: memoryTools.ts: 8 个 ToolDefinition 工厂函数紧密耦合（共享 TypeBox schema + 默认 employee_id 解析），v1.0.3 计划拆为 memoryTools/{search,write,fallback}.ts；先做 schema 抽象再拆

import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import { ensureEmployeeWorkspace, getWorkspaceFile } from '../memory/workspace';
import { memoryManager, type NewMemoryInput } from '../memory/manager';
import { memoryStorage } from '../memory/storage';
import type { MemoryType, MemoryPriority, MemoryScope } from '../memory/types';
import { getConfigRoot } from '../storage';
import {
  MEMORY_TYPE_LABELS,
  MEMORY_TYPES,
  MEMORY_PRIORITIES,
  MEMORY_SCOPES,
} from '../memory/types';
import { invoke } from '../tauri';

// ── shared helpers ──────────────────────────────────────────────────────────

const WRITE_TYPES = ['fact', 'preference', 'decision', 'note'] as const;
const READ_FILES = ['MEMORY.md', 'SOUL.md', 'USER.md'] as const;

// Aliases of the single-source MemoryType / MemoryPriority / MemoryScope
// arrays from types.ts. Kept as locally-named bindings so the existing
// validation idiom (`if NEW_MEMORY_TYPES.includes(...)`) reads the same.
const NEW_MEMORY_TYPES: readonly MemoryType[] = MEMORY_TYPES;
const PRIORITIES: readonly MemoryPriority[] = MEMORY_PRIORITIES;
const SCOPES: readonly MemoryScope[] = MEMORY_SCOPES;

// Module-level default employee ID (kept for legacy file-tool compatibility)
let _defaultEmployeeId: string | undefined;

/** Configure the default employee ID used by legacy file-based memory tools. */
export function setDefaultEmployeeId(id: string): void {
  _defaultEmployeeId = id;
}
export function getDefaultEmployeeId(): string | undefined {
  return _defaultEmployeeId;
}

function resolveEmployeeId(configured: string | undefined): string | undefined {
  return configured || _defaultEmployeeId;
}

async function getClawdaoRoot(): Promise<string> {
  // ponytail: 2026-07-22 — route through the centralised config-root
  // resolver instead of the hardcoded '~/.clawdao' literal so the
  // dot-folder convention lives in exactly one place. Also keeps
  // `ensure_user_skills_dir` as a generic "expand + mkdir" helper
  // (the Tauri command's job) without baking the path here.
  return await getConfigRoot();
}

function encodeError(code: string, message: string): {
  content: Array<{ type: 'text'; text: string }>;
  details: { error: true; code: string };
} {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ error: code, message }) }],
    details: { error: true, code },
  };
}

function ok<T>(payload: T, details: Record<string, unknown>): {
  content: Array<{ type: 'text'; text: string }>;
  details: Record<string, unknown>;
} {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    details,
  };
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatMemoryEntry(type: string, content: string): string {
  return `## ${todayDate()}: ${type}\n\n${content}\n\n`;
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(v)));
}

// ── M4.1: memory_add — write to storage ─────────────────────────────────────

const addParameters: TSchema = Type.Object({
  content: Type.String({ description: '记忆内容（必填）' }),
  type: Type.Optional(Type.String({
    description:
      '记忆类型：fact/preference/skill/context/rule/error/experience/persona/org/session_meta。默认 fact。',
  })),
  scope: Type.Optional(Type.String({
    description: '可见范围：global（所有人）/agent（仅当前员工）/session（仅当前会话）。默认 global。',
  })),
  scopeOwner: Type.Optional(Type.String({
    description: '当 scope=agent 时传 employeeId；scope=session 时传 sessionId。global 时忽略。',
  })),
  subject: Type.Optional(Type.String({ description: '实体（如"用户"/"项目"/"Alice"），用于去重' })),
  predicate: Type.Optional(Type.String({ description: '属性（如"likes"/"role"/"uses-tool"），用于去重' })),
  tags: Type.Optional(Type.Array(Type.String(), { description: '标签数组（可选）' })),
  priority: Type.Optional(Type.String({ description: 'transient/short_term/long_term/permanent。默认 short_term。' })),
  importance: Type.Optional(Type.Number({ description: '重要性 0-1（可选）' })),
  confidence: Type.Optional(Type.Number({ description: '置信度 0-1（可选）' })),
  kbId: Type.Optional(Type.String({
    description: '引用的知识库 ID。与 docId 同时提供时创建一条 KB 链接（relationship=reference）。',
  })),
  docId: Type.Optional(Type.String({
    description: '引用的 KB 文档 ID（来源标识）。需与 kbId 同时使用。',
  })),
  kbSourceIds: Type.Optional(Type.Array(Type.String(), {
    description: '直接写入记忆的 KB 来源 ID 列表（无 docId 时只做镜像标记，不创建链接）。',
  })),
});

export interface MemoryAddOptions {
  /** Default agentId used when scope=agent and the LLM didn't pass scopeOwner. */
  agentId?: string;
  /** Default sessionId used when scope=session and the LLM didn't pass scopeOwner. */
  sessionId?: string;
}

export function createMemoryAddTool(options: MemoryAddOptions = {}): ToolDefinition {
  return {
    name: 'memory_add',
    label: 'Memory Add',
    description:
      '将一条结构化记忆写入语义记忆库（SQLite，跨会话持久）。' +
      '支持 10 种类型（fact/preference/skill/context/rule/error/experience/persona/org/session_meta）' +
      '与 3 种 scope（global/agent/session）。同 subject+predicate 自动 dedup。',
    parameters: addParameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (typeof p.content !== 'string' || p.content.trim().length === 0) {
        return encodeError('INVALID_PARAMS', '`content` must be a non-empty string');
      }

      const type = (NEW_MEMORY_TYPES as readonly string[]).includes(p.type as string)
        ? (p.type as MemoryType)
        : 'fact';

      const scope = (SCOPES as readonly string[]).includes(p.scope as string)
        ? (p.scope as MemoryScope)
        : 'global';

      // ── scopeOwner derivation (review fix #8) ─────────────────────────
      // The LLM cannot be allowed to choose `scopeOwner` for agent/session
      // scopes — a prompt-injected employee could otherwise write into another
      // agent's scope or into global. When tool options provide a bound
      // identity, the LLM-supplied value is ignored. Only when no identity
      // is bound do we fall back to the caller's hint (and surface that in
      // the response so audit logs notice).
      let scopeOwner: string | null = null;
      let scopeOwnerSource: 'options' | 'llm' | 'none' = 'none';
      if (scope === 'agent') {
        if (options.agentId) {
          scopeOwner = options.agentId;
          scopeOwnerSource = 'options';
        } else if (typeof p.scopeOwner === 'string' && p.scopeOwner) {
          scopeOwner = p.scopeOwner;
          scopeOwnerSource = 'llm';
        }
      } else if (scope === 'session') {
        if (options.sessionId) {
          scopeOwner = options.sessionId;
          scopeOwnerSource = 'options';
        } else if (typeof p.scopeOwner === 'string' && p.scopeOwner) {
          scopeOwner = p.scopeOwner;
          scopeOwnerSource = 'llm';
        }
      }
      if (scope !== 'global' && !scopeOwner) {
        return encodeError(
          'INVALID_PARAMS',
          `scope=${scope} requires scopeOwner (${scope === 'agent' ? 'employeeId' : 'sessionId'}). ` +
          'Pass it explicitly or bind a default via tool options.',
        );
      }
      if (scopeOwnerSource === 'llm') {
        // Soft warning — the tool was invoked without a bound identity, so we
        // honored the LLM-supplied owner. Surfaces in adapter logs so this can
        // be tightened later (e.g. require a bound identity in production).
        console.warn(
          '[memory_add] scopeOwner sourced from LLM input — no bound identity in tool options. ' +
          'Bind options.agentId/sessionId at session start to avoid cross-scope writes.',
        );
      }

      const priority = (PRIORITIES as readonly string[]).includes(p.priority as string)
        ? (p.priority as MemoryPriority)
        : 'short_term';

      const kbId = typeof p.kbId === 'string' && p.kbId.trim() ? p.kbId.trim() : undefined;
      const docId = typeof p.docId === 'string' && p.docId.trim() ? p.docId.trim() : undefined;
      const extraKbSourceIds = Array.isArray(p.kbSourceIds)
        ? (p.kbSourceIds as string[]).filter((s) => typeof s === 'string' && s.trim())
        : [];

      const input: NewMemoryInput = {
        type,
        content: (p.content as string).trim(),
        scope,
        scopeOwner,
        subject: typeof p.subject === 'string' ? p.subject : undefined,
        predicate: typeof p.predicate === 'string' ? p.predicate : undefined,
        tags: Array.isArray(p.tags) ? (p.tags as string[]).filter((t) => typeof t === 'string') : undefined,
        source: 'tool_write',
        priority,
        confidence: typeof p.confidence === 'number' ? p.confidence : undefined,
        importanceScore: typeof p.importance === 'number' ? p.importance : undefined,
        // Mirror IDs onto the memory so retrieval can show "see KB" hints.
        kbSourceIds: Array.from(new Set([...extraKbSourceIds, ...(kbId ? [kbId] : [])])),
      };

      try {
        const memory = await memoryManager.add(input);
        let kbLinkCreated = false;
        if (kbId && docId) {
          try {
            await memoryStorage.upsertKbLink({
              memoryId: memory.id,
              kbId,
              docId,
              chunkIds: [],
              relationship: 'reference',
              summary: memory.content.slice(0, 200),
              lastVerifiedAt: new Date().toISOString(),
            });
            kbLinkCreated = true;
          } catch (err) {
            // KB insert succeeded — a failed link write must not roll it back.
            console.warn('[memory_add] kb link write failed (non-fatal):', err);
          }
        }
        return ok(
          {
            id: memory.id, type, scope, scopeOwner, content: memory.content,
            supersededFrom: memory.supersededBy, kbLinkCreated,
          },
          { id: memory.id, type, scope, scopeOwner, kbLinkCreated },
        );
      } catch (err) {
        return encodeError('STORE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

// ── M4.2: memory_search — FTS over storage ──────────────────────────────────

const searchParameters: TSchema = Type.Object({
  query: Type.String({ description: '搜索关键词（必填）' }),
  limit: Type.Optional(Type.Integer({ description: '最大结果数（默认 10，最多 50）', minimum: 1, maximum: 50 })),
  type: Type.Optional(Type.String({ description: '只返回指定类型的记忆（可选）' })),
  scope: Type.Optional(Type.String({ description: '只返回指定 scope 的记忆（global/agent/session）' })),
});

export function createMemorySearchTool(options: MemoryAddOptions = {}): ToolDefinition {
  return {
    name: 'memory_search',
    label: 'Memory Search',
    description:
      '在语义记忆库中按关键词全文搜索。返回内容、类型、scope、置信度。' +
      '可选按 type / scope 过滤。FTS5 索引，毫秒级返回。',
    parameters: searchParameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (typeof p.query !== 'string' || p.query.trim().length === 0) {
        return encodeError('INVALID_QUERY', '`query` must be a non-empty string');
      }
      const limit = clampInt(p.limit, 1, 50, 10);
      const typeFilter = (NEW_MEMORY_TYPES as readonly string[]).includes(p.type as string)
        ? (p.type as MemoryType)
        : null;
      const scopeFilter = (SCOPES as readonly string[]).includes(p.scope as string)
        ? (p.scope as MemoryScope)
        : null;

      try {
        const all = await memoryStorage.ftsSearch(p.query.trim(), Math.max(limit * 2, 20));
        const filtered = all.filter((m) => {
          if (typeFilter && m.type !== typeFilter) return false;
          if (scopeFilter && m.scope !== scopeFilter) return false;
          return true;
        }).slice(0, limit);

        const items = filtered.map((m) => ({
          id: m.id,
          type: m.type,
          scope: m.scope,
          scopeOwner: m.scopeOwner,
          subject: m.subject,
          predicate: m.predicate,
          content: m.content,
          confidence: m.confidence,
          importance: m.importanceScore,
          tags: m.tags,
          createdAt: m.createdAt,
        }));
        return ok({ results: items, query: p.query, totalReturned: items.length }, { hits: items.length });
      } catch (err) {
        return encodeError('SEARCH_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

// ── M4.3: memory_stats — aggregated counts ──────────────────────────────────

export function createMemoryStatsTool(): ToolDefinition {
  return {
    name: 'memory_stats',
    label: 'Memory Stats',
    description: '返回语义记忆库的整体统计（总数、按类型/按 priority 计数、最近活跃情节数）。',
    parameters: Type.Object({}),
    execute: async () => {
      try {
        const stats = await memoryManager.stats();
        const labelled = Object.fromEntries(
          Object.entries(stats.byType).map(([k, v]) => [
            `${MEMORY_TYPE_LABELS[k as MemoryType] ?? k}(${k})`,
            v,
          ]),
        );
        return ok(
          { ...stats, byTypeLabelled: labelled },
          { totalMemories: stats.totalMemories, totalEpisodes: stats.totalEpisodes },
        );
      } catch (err) {
        return encodeError('STATS_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

// ── M4.4: memory_delete — by id (with dry-run for safety) ───────────────────

const deleteParameters: TSchema = Type.Object({
  id: Type.String({ description: '要删除的记忆 ID（必填）' }),
  dryRun: Type.Optional(
    Type.Boolean({
      description:
        'true 时只返回预览，不真删除。默认 true。要真正删除，必须显式传 dryRun=false。',
    }),
  ),
});

export interface MemoryDeleteOptions {
  /** Bound agent ID — restricts deletes to memories whose scopeOwner matches. */
  agentId?: string;
  /** Bound session ID — restricts deletes to memories whose scopeOwner matches. */
  sessionId?: string;
}

export function createMemoryDeleteTool(options: MemoryDeleteOptions = {}): ToolDefinition {
  return {
    name: 'memory_delete',
    label: 'Memory Delete',
    description:
      '根据 ID 删除一条记忆，同时移除其所有 KB 链接。' +
      '**默认 dryRun=true** — 要真正删除必须显式传 dryRun=false。' +
      '当工具绑定了 agentId/sessionId 时，只能删除该范围内的记忆；GLOBAL 记忆永远拒绝删除。' +
      '永久操作，不可恢复。',
    parameters: deleteParameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (typeof p.id !== 'string' || p.id.trim().length === 0) {
        return encodeError('INVALID_PARAMS', '`id` must be a non-empty string');
      }
      const id = p.id.trim();
      // Review fix #4: default dryRun=TRUE. Caller must opt-in to destructive
      // mode. A bare {id: "..."} call now previews only — prompt injection
      // can no longer wipe the store without an explicit second call.
      const dryRun = p.dryRun !== false;
      try {
        const existing = await memoryManager.get(id);
        if (!existing) {
          return encodeError('NOT_FOUND', `Memory ${id} does not exist`);
        }

        // Review fix #4: scope-gate deletes. If the tool has a bound identity,
        // it can only delete memories in its own scope. Global memories are
        // never deletable from a scoped tool — they require explicit admin
        // path through the UI.
        if (options.agentId || options.sessionId) {
          if (existing.scope === 'global') {
            return encodeError(
              'FORBIDDEN',
              'Cannot delete GLOBAL memory from a scoped tool. Use the Memory UI for org-wide deletes.',
            );
          }
          const boundOwner =
            existing.scope === 'agent' ? options.agentId : options.sessionId;
          if (!boundOwner || existing.scopeOwner !== boundOwner) {
            return encodeError(
              'FORBIDDEN',
              `Memory ${id} (scope=${existing.scope}, owner=${existing.scopeOwner}) is outside ` +
              `the caller's bound scope. Refusing cross-scope delete.`,
            );
          }
        }

        if (dryRun) {
          return ok(
            {
              wouldDelete: {
                id,
                type: existing.type,
                scope: existing.scope,
                scopeOwner: existing.scopeOwner,
                content: existing.content,
              },
              dryRun: true,
              hint: 'Pass `dryRun: false` to actually delete.',
            },
            { dryRun: true, id },
          );
        }
        await memoryManager.delete(id);
        return ok({ deleted: id, type: existing.type }, { deleted: id });
      } catch (err) {
        return encodeError('DELETE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

// ── Legacy file-based memory_write / memory_read (preserved for U8/U9) ──────
//
// These talk to ~/.clawdao/employees/<id>/MEMORY.md (workspace files).
// Kept verbatim so prior employees / sessions that wrote to MEMORY.md
// continue to read back the same content. New code should prefer the
// storage-backed memory_add / memory_search tools above.

const writeParameters: TSchema = Type.Object({
  content: Type.String({ description: '要写入记忆的文本内容' }),
  type: Type.Optional(
    Type.Union(
      [
        Type.Literal('fact'),
        Type.Literal('preference'),
        Type.Literal('decision'),
        Type.Literal('note'),
      ],
      { description: '记忆类型：fact/preference/decision/note（默认）' },
    ),
  ),
  append: Type.Optional(Type.Boolean({ description: '是否追加到现有 MEMORY.md（默认 true）' })),
});

const readParameters: TSchema = Type.Object({
  file: Type.Optional(
    Type.Union(
      [Type.Literal('MEMORY.md'), Type.Literal('SOUL.md'), Type.Literal('USER.md')],
      { description: '要读取的 workspace 文件（默认 MEMORY.md）' },
    ),
  ),
  lines: Type.Optional(Type.Integer({ description: '返回的行数上限；不传则返回全部', minimum: 1 })),
});

export interface MemoryWriteOptions { employeeId?: string; }
export interface MemoryReadOptions { employeeId?: string; }

export function createMemoryWriteTool(opts: MemoryWriteOptions = {}): ToolDefinition {
  return {
    name: 'memory_write',
    label: 'Memory Write',
    description:
      '将持久化笔记追加到员工的 MEMORY.md 文件（workspace file, 与 SOUL/USER 同处）。' +
      '与 memory_add 互补：前者写文件，后者写数据库。',
    parameters: writeParameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as { content?: unknown; type?: unknown; append?: unknown };
      if (typeof p.content !== 'string' || p.content.trim().length === 0) {
        return encodeError('INVALID_PARAMS', '`content` must be a non-empty string');
      }
      const employeeId = resolveEmployeeId(opts.employeeId);
      if (!employeeId) {
        return encodeError('NOT_CONFIGURED', 'memory_write tool has no employee ID configured');
      }
      const content = p.content.trim();
      const writeType =
        typeof p.type === 'string' && (WRITE_TYPES as readonly string[]).includes(p.type)
          ? p.type : 'note';
      const append = p.append !== false;
      try {
        await ensureEmployeeWorkspace(employeeId);
        const root = await getClawdaoRoot();
        const newEntry = formatMemoryEntry(writeType, content);
        let finalContent: string;
        if (append) {
          const existing = await getWorkspaceFile(employeeId, 'MEMORY.md');
          finalContent = existing
            ? (existing.endsWith('\n') ? `${existing}${newEntry}` : `${existing}\n${newEntry}`)
            : `# Memory\n\n${newEntry}`;
        } else {
          finalContent = `# Memory\n\n${newEntry}`;
        }
        await invoke('write_text_file', {
          root,
          path: `employees/${employeeId}/MEMORY.md`,
          content: finalContent,
        });
        return ok(
          { success: true, type: writeType, length: content.length, appended: append },
          { type: writeType, length: content.length, appended: append },
        );
      } catch (err) {
        return encodeError('WRITE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

export function createMemoryReadTool(opts: MemoryReadOptions = {}): ToolDefinition {
  return {
    name: 'memory_read',
    label: 'Memory Read',
    description:
      '读取员工的 workspace 文件（MEMORY.md / SOUL.md / USER.md）。' +
      '与 memory_search 不同：本工具是文件读取，memory_search 是数据库检索。',
    parameters: readParameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as { file?: unknown; lines?: unknown };
      const employeeId = resolveEmployeeId(opts.employeeId);
      if (!employeeId) {
        return encodeError('NOT_CONFIGURED', 'memory_read tool has no employee ID configured');
      }
      const filename =
        typeof p.file === 'string' && (READ_FILES as readonly string[]).includes(p.file)
          ? p.file : 'MEMORY.md';
      try {
        const content = await getWorkspaceFile(employeeId, filename);
        if (content === null) {
          return encodeError(
            'FILE_NOT_FOUND',
            `Workspace file "${filename}" not found for employee "${employeeId}".`,
          );
        }
        const lines = clampInt(p.lines, 1, Number.MAX_SAFE_INTEGER, 0);
        let result = content;
        if (lines > 0) {
          result = content.split('\n').slice(0, lines).join('\n');
        }
        return ok(
          { file: filename, content: result, truncated: lines > 0 },
          { file: filename, length: result.length, lines: lines > 0 ? lines : undefined },
        );
      } catch (err) {
        return encodeError('READ_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

// ── Pre-bound singletons for global registration ───────────────────────────

export const memoryAddTool = createMemoryAddTool();
export const memorySearchTool = createMemorySearchTool();
export const memoryStatsTool = createMemoryStatsTool();
export const memoryDeleteTool = createMemoryDeleteTool();

// Legacy file-based singletons — kept for backward compatibility with the
// pre-v2 workspace file workflow. Their employeeId comes from
// setDefaultEmployeeId().
export const memoryWriteTool = createMemoryWriteTool();
export const memoryReadTool = createMemoryReadTool();
