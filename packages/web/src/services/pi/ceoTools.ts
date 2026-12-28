/**
 * ceoTools — Sub-Plan D (U2)
 *
 * Two CEO-only Pi tools:
 *
 *   - `dispatch_to_employee(employeeId, task)` — forward a task to a
 *     specific Employee's running Pi session. Cross-session calls
 *     happen in-process (Sub-Plan D scope). All calls go through
 *     `toolPolicy.checkDispatchTarget` for authorization and through
 *     `detectDispatchLoop` to break CEO → A → CEO chains. A 30s
 *     timeout is enforced via `AbortSignal.timeout`.
 *
 *   - `write_skill(name, description, body, force?)` — append a
 *     SKILL.md to `~/.clawdao/skills/<name>.md`. The path is checked
 *     by `toolPolicy.checkWriteSkillPath`. A 5-minute per-name
 *     cooldown prevents the CEO from accidentally rewriting the
 *     same skill in a tight loop (Sub-Plan D risk table).
 *
 * Both tools' I/O is fully injectable (`dispatcher`, `fsWriter`) so
 * the toolset can be unit-tested without a real session manager or
 * filesystem.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import {
  checkDispatchTarget,
  checkWriteSkillPath,
  detectDispatchLoop,
  resolveSkillsDir,
  type EmployeeRegistryLike,
} from './toolPolicy';
import { CEO_SESSION_KEY } from './ceoSessionKey';
import { ConcurrencyLimitError } from './concurrencyLimiter';

// ── Concurrency gate ───────────────────────────────────────────────
//
// Plan 053 §3.4 — gates `dispatch_to_employee` on each target's
// `EmployeeProfile.maxConcurrentTasks`. The CEO's `dispatch` tool and
// the orchestrator's parallel subs share this limiter so neither
// path can blow past the cap silently.
//
// YAGNI ceiling: if the limiter is omitted the dispatch path runs
// unbounded — tests skip it, production wires the default singleton.

export interface ConcurrencyLimiterLike {
  acquire(employeeId: string): Promise<void>;
  release(employeeId: string): void;
}

// ── Dispatch transport ──────────────────────────────────────────────

export interface EmployeeDispatchResult {
  /** Free-form text reply from the employee. */
  reply: string;
  /** How long the dispatch took (ms). */
  durationMs: number;
  /** Whether the employee reported an internal error. */
  errored?: boolean;
}

export interface EmployeeDispatcherLike {
  /**
   * Forward a task to the Employee's running session and await a
   * reply. Implementations must honor `signal` (cancel + cleanup
   * session state on abort) and must never throw — encode errors in
   * the returned `EmployeeDispatchResult.errored` instead.
   */
  dispatch(
    employeeId: string,
    task: string,
    signal: AbortSignal,
  ): Promise<EmployeeDispatchResult>;
}

// ── Filesystem transport ────────────────────────────────────────────

export interface FsWriter {
  writeFile(path: string, contents: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

// ── Tool factory options ────────────────────────────────────────────

export interface CeoToolsOptions {
  /** Authoritative list of dispatchable employees. */
  employeeRegistry: EmployeeRegistryLike;
  /** Cross-session dispatcher (provided by `ceoSession`). */
  dispatcher: EmployeeDispatcherLike;
  /** Filesystem writer. Default: a noop writer (tests inject their own). */
  fsWriter?: FsWriter;
  /** Dispatch timeout in ms. Default: 30 s (Sub-Plan D spec). */
  dispatchTimeoutMs?: number;
  /** Cooldown in ms for repeat write_skill calls on the same name. Default: 5 min. */
  writeSkillCooldownMs?: number;
  /** Path the skills dir is resolved under. Default: `resolveSkillsDir()`. */
  skillsDir?: string;
  /** Wall-clock for tests (default: `Date.now`). */
  now?: () => number;
  /** Override the dispatch chain (default: starts at `[CEO_SESSION_KEY]`). */
  dispatchChainSeed?: string[];
  /**
   * Plan 053 §3.4 — gates dispatch on each target's
   * `maxConcurrentTasks` cap. When the cap is reached and the target
   * has `canRequestScaling=false`, `dispatch_to_employee` errors with
   * `CONCURRENCY_LIMIT_REACHED` instead of waiting. Default: no
   * gating (tests / single-shot scripts).
   */
  concurrencyLimiter?: ConcurrencyLimiterLike;
}

// ── Public API ──────────────────────────────────────────────────────

export interface CeoTools {
  dispatchToEmployee: ToolDefinition;
  writeSkill: ToolDefinition;
  /** Test seam: snapshot the cooldown table. */
  _getCooldownTableForTest(): Map<string, number>;
}

export function createCeoTools(options: CeoToolsOptions): CeoTools {
  const fsWriter = options.fsWriter ?? defaultNoopFsWriter();
  const dispatchTimeoutMs = options.dispatchTimeoutMs ?? 30_000;
  const cooldownMs = options.writeSkillCooldownMs ?? 5 * 60_000;
  const skillsDir = options.skillsDir ?? resolveSkillsDir();
  const now = options.now ?? (() => Date.now());
  const chainSeed = options.dispatchChainSeed ?? [CEO_SESSION_KEY];

  // Per-skill-name last-written timestamp. Cleared on process restart.
  // Sub-Plan D risk: "write_skill 创建的 skill 立即被加载到 skillRegistry
  // 导致 CEO self-bootstrap 循环". 5-minute cooldown is the mitigation.
  const cooldownTable = new Map<string, number>();

  const dispatchToEmployee: ToolDefinition = {
    name: 'dispatch_to_employee',
    label: 'Dispatch To Employee',
    description:
      '把一个任务分发给指定 employee 的 Pi session。返回该 employee 的回复。CEO 不能 dispatch 给自身。',
    parameters: Type.Object({
      employeeId: Type.String({ description: '目标 Employee 的 id' }),
      task: Type.String({ description: '要分发给 Employee 的任务描述' }),
    }) as TSchema,
    execute: async (
      _toolCallId: string,
      params: unknown,
      externalSignal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as { employeeId?: unknown; task?: unknown };
      if (typeof p.employeeId !== 'string') {
        return encodeError('dispatch_to_employee', 'INVALID_EMPLOYEE_ID', 'employeeId 必须是字符串');
      }
      if (typeof p.task !== 'string' || p.task.trim().length === 0) {
        return encodeError('dispatch_to_employee', 'INVALID_TASK', 'task 必须是非空字符串');
      }
      const decision = checkDispatchTarget(p.employeeId, options.employeeRegistry);
      if (decision.allowed === false) {
        return encodeError('dispatch_to_employee', 'POLICY_VIOLATION', decision.reason);
      }
      // Plan 053 §3.4 — source-side `canDelegate` check. If the CEO
      // profile has `canDelegate === false`, refuse to dispatch (e.g.
      // a sandboxed HR-style assistant that has no authority to fan
      // work out). Undefined defaults to allowed for backward compat.
      const sourceProfile = options.employeeRegistry.getById(chainSeed[0] ?? CEO_SESSION_KEY) as
        | { canDelegate?: boolean }
        | undefined;
      if (sourceProfile?.canDelegate === false) {
        return encodeError(
          'dispatch_to_employee',
          'CANNOT_DELEGATE',
          `调度源「${chainSeed[0] ?? CEO_SESSION_KEY}」未开启 canDelegate，无法分发任务`,
        );
      }
      if (detectDispatchLoop(chainSeed, p.employeeId)) {
        return encodeError(
          'dispatch_to_employee',
          'DISPATCH_LOOP',
          `检测到循环调度：${[...chainSeed, p.employeeId].join(' → ')}`,
        );
      }
      // Plan 053 §3.4 — per-target concurrency gate. Acquire before
      // touching the controller / timer so a queued waiter doesn't
      // race with the timeout. If acquire fails (cap reached and the
      // target doesn't accept queueing) return a structured error
      // without starting the timer.
      if (options.concurrencyLimiter) {
        try {
          await options.concurrencyLimiter.acquire(p.employeeId);
        } catch (err) {
          if (err instanceof ConcurrencyLimitError) {
            return encodeError(
              'dispatch_to_employee',
              err.code,
              err.message,
            );
          }
          throw err;
        }
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort('timeout'), dispatchTimeoutMs);
      externalSignal?.addEventListener('abort', () => controller.abort(externalSignal.reason));
      const startedAt = now();
      try {
        const result = await options.dispatcher.dispatch(p.employeeId, p.task, controller.signal);
        const durationMs = now() - startedAt;
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                employeeId: p.employeeId,
                reply: result.reply,
                durationMs,
                errored: result.errored === true,
              }),
            },
          ],
          details: {
            employeeId: p.employeeId,
            durationMs,
            errored: result.errored === true,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return encodeError(
          'dispatch_to_employee',
          controller.signal.aborted ? 'DISPATCH_TIMEOUT' : 'DISPATCH_FAILED',
          message,
        );
      } finally {
        clearTimeout(timer);
        options.concurrencyLimiter?.release(p.employeeId);
      }
    },
  } as unknown as ToolDefinition;

  const writeSkill: ToolDefinition = {
    name: 'write_skill',
    label: 'Write Skill',
    description:
      '在 ~/.clawdao/skills/ 下写一个 SKILL.md，名字形如 `my-skill.md`。\n' +
      'CEO 自我进化机制：当现有工具不够用时，调用此工具扩展能力。\n' +
      '同一 skill 5 分钟内不可重复写（防 self-bootstrap 循环），可用 `force: true` 绕过。',
    parameters: Type.Object({
      name: Type.String({ description: 'skill 文件名（必须以 .md 或 .markdown 结尾）' }),
      description: Type.String({ description: 'skill 的一句话描述，会被注入到 system prompt 中' }),
      body: Type.String({ description: 'SKILL.md 的完整内容（Markdown 格式）' }),
      force: Type.Optional(
        Type.Boolean({ description: '覆盖已存在文件 + 绕过 cooldown（默认 false）' }),
      ),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as {
        name?: unknown;
        description?: unknown;
        body?: unknown;
        force?: unknown;
      };
      if (typeof p.name !== 'string') {
        return encodeError('write_skill', 'INVALID_NAME', 'name 必须是字符串');
      }
      if (p.name.length === 0) {
        return encodeError('write_skill', 'INVALID_NAME', 'name 必须是字符串');
      }
      if (typeof p.description !== 'string') {
        return encodeError('write_skill', 'INVALID_DESCRIPTION', 'description 必须是字符串');
      }
      if (typeof p.body !== 'string') {
        return encodeError('write_skill', 'INVALID_BODY', 'body 必须是字符串');
      }
      const decision = checkWriteSkillPath(p.name, skillsDir);
      if (decision.allowed === false) {
        return encodeError('write_skill', 'POLICY_VIOLATION', decision.reason);
      }
      const force = p.force === true;
      // Cooldown check (unless force).
      if (!force) {
        const last = cooldownTable.get(p.name);
        if (last !== undefined && now() - last < cooldownMs) {
          const remaining = Math.ceil((cooldownMs - (now() - last)) / 1000);
          return encodeError(
            'write_skill',
            'COOLDOWN_ACTIVE',
            `skill "${p.name}" 在过去 5 分钟内已被写过一次。` +
              `剩余 ${remaining} 秒。如需覆盖请设 force=true。`,
          );
        }
      }
      // Existence check (unless force).
      if (!force) {
        const existing = await fsWriter.exists(decision.resolvedPath);
        if (existing) {
          return encodeError(
            'write_skill',
            'FILE_EXISTS',
            `skill 文件 ${decision.resolvedPath} 已存在。请使用 force=true 覆盖。`,
          );
        }
      }
      // Build the SKILL.md body. We embed `description` in a frontmatter-ish
      // preamble so the skill can be parsed by Sub-Plan F's loader without
      // re-parsing the whole document.
      const content = renderSkillMarkdown(p.name, p.description, p.body);
      try {
        await fsWriter.writeFile(decision.resolvedPath, content);
      } catch (err) {
        return encodeError(
          'write_skill',
          'WRITE_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
      cooldownTable.set(p.name, now());
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              name: p.name,
              path: decision.resolvedPath,
              description: p.description,
              bytes: content.length,
            }),
          },
        ],
        details: { path: decision.resolvedPath, bytes: content.length },
      };
    },
  } as unknown as ToolDefinition;

  return {
    dispatchToEmployee,
    writeSkill,
    _getCooldownTableForTest: () => new Map(cooldownTable),
  };
}

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

function renderSkillMarkdown(name: string, description: string, body: string): string {
  // Sub-Plan F will introduce a stricter SKILL.md parser; the current
  // frontmatter shape mirrors `services/skills/types.ts` so existing
  // loaders can pick it up.
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'system: false',
    '---',
    '',
    body,
  ].join('\n');
}

function defaultNoopFsWriter(): FsWriter {
  return {
    async writeFile() {
      throw new Error('No fsWriter provided to ceoTools — production must pass a real writer (Sub-Plan F)');
    },
    async exists() {
      return false;
    },
  };
}
