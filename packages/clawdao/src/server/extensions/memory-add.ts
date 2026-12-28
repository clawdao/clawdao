/**
 * src/extensions/memory-add.ts — v1.0.33 / plan 075 W6：`memory_add` 工具
 *
 * ## 为什么要有这个工具
 *
 * CEO 的 system prompt 里有一条「🧠 记忆任务 — 强制使用 memory_add 工具」的
 * 指令（1,755 字符），但 **`memory_add` 工具在 sidecar 会话里根本不存在**：
 *
 * · `memory_add` 是**桌面端**的 Pi `ToolDefinition`（`services/adapters/memoryTools.ts`）；
 * · sidecar **丢弃**桌面传来的 customTools（JSON 序列化会丢 `execute()`，
 *   见 `pi-runtime.ts:1213` 的注释）。
 *
 * ⇒ 实测：真实 CEO 会话里 `memory_add` **0 次调用** ⇒ 那条指令**从未生效**，
 * 用户在 CEO chat 里说「记住这个」**存不进去**。
 *
 * ## 为什么走 bus 往返（而不是别的）
 *
 * 记忆存储（memories_v2）只能经 **Tauri 命令** `memv2_upsert` 访问
 * ⇒ 只有**桌面端**能写 ⇒ sidecar 只能请桌面办。
 * 这与 `create_employee`（plan 052）、`install_app`（fix-09）同构，
 * 复用 `requestDesktopCommand`（`extensions/desktop-command.ts`）。
 *
 * ⚠️ **教训留档**（fix-09 的）：sidecar **不能**直接 POST
 * `127.0.0.1:5292/tauri/<cmd>` —— 5292 是 toolbox 端口，Rust 侧没有
 * `/tauri/` 路由 ⇒ 那种做法会永远连接失败。
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { requestDesktopCommand } from './desktop-command';
import { resolveAskPublishTopic } from './ask-user-question';

export const MEMORY_ADD_TOOL_NAME = 'memory_add';

/** 与桌面端 `memv2_upsert` 往返的超时（写一条记忆很快，30s 足够）。 */
const MEMORY_TIMEOUT_MS = 30_000;

/** 允许的记忆类型（与桌面端 `NEW_MEMORY_TYPES` 一致）。 */
const MEMORY_TYPES = [
  'fact', 'preference', 'skill', 'context', 'rule',
  'error', 'experience', 'persona', 'org', 'session_meta',
] as const;

/** 允许的 scope（与桌面端 `SCOPES` 一致）。 */
const MEMORY_SCOPES = ['global', 'agent', 'session'] as const;

/** 允许的优先级（与桌面端 `PRIORITIES` 一致）。 */
const MEMORY_PRIORITIES = ['short_term', 'long_term', 'core'] as const;

function toolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    details: { error: isError },
    isError,
  };
}

/**
 * 取本轮的 bus topic。
 * ⚠️ 必须与 ask_user_question / install_app 用**同一套**解析，
 * 否则事件会发到没人订阅的 topic 上（表现就是「桌面永远收不到」）。
 *
 * ⭐⭐ v1.0.34 / plan 093 —— **优先用本扩展实例自己的 sessionKey**。
 *
 * ⛔ 旧写法只有 `getApprovalContext()`（**无参**）⇒ 那是「**最近活跃
 *   会话**」⇒ 并发场景下它可能指向**别的**会话 ⇒ 记忆请求发到别人的
 *   topic ⇒ 桌面端永远收不到（真机 2026-11-06 的同族事故）。
 *
 * ⇒ 现在 sessionKey 由 pi-runtime **建会话时**传进来（闭包捕获）
 *   ⇒ 物理上不会认错；`ownSessionKey` 缺失时才回退到旧口径。
 */
function sessionKeyOf(ctx: unknown, ownSessionKey?: string): string {
  return resolveAskPublishTopic(
    ownSessionKey,
    (ctx as { sessionKey?: string } | undefined)?.sessionKey,
  );
}

/**
 * ⭐ 测试注入点：把 `requestDesktopCommand` 换成 spy。
 * （与 `install-app.ts` 的 `__setInstallAppImpl` 同款。）
 */
type DesktopCommandImpl = typeof requestDesktopCommand;
let commandImpl: DesktopCommandImpl = requestDesktopCommand;
export function __setMemoryAddImpl(fn: DesktopCommandImpl): void {
  commandImpl = fn;
}
export function __resetMemoryAddImpl(): void {
  commandImpl = requestDesktopCommand;
}

/**
 * 构造 `memory_add` 的 execute（抽成独立函数便于单测）。
 *
 * @param sessionKeyOfCtx 取当前会话 key 的函数（测试可注入）
 */
export function makeMemoryAddExecute(
  sessionKeyOfCtx: (ctx: unknown) => string = sessionKeyOf,
) {
  return async (toolCallId: string, params: unknown, ctx?: unknown): Promise<unknown> => {
    void toolCallId;
    const p = (params ?? {}) as Record<string, unknown>;
    const content = typeof p.content === 'string' ? p.content.trim() : '';
    if (!content) {
      return toolResult('memory_add 需要参数 content（要记住的内容）。', true);
    }

    const type = (MEMORY_TYPES as readonly string[]).includes(p.type as string)
      ? (p.type as string)
      : 'fact';
    const scope = (MEMORY_SCOPES as readonly string[]).includes(p.scope as string)
      ? (p.scope as string)
      : 'global';
    const priority = (MEMORY_PRIORITIES as readonly string[]).includes(p.priority as string)
      ? (p.priority as string)
      : 'short_term';

    // ⚠️ scopeOwner 由**桌面端**裁决（谁在写、能不能写进某个 scope）。
    // sidecar 不做判断 —— 它不知道当前是谁在说话。
    const payload: Record<string, unknown> = {
      content,
      type,
      scope,
      priority,
      subject: typeof p.subject === 'string' ? p.subject : undefined,
      predicate: typeof p.predicate === 'string' ? p.predicate : undefined,
      tags: Array.isArray(p.tags) ? p.tags.filter((t) => typeof t === 'string') : undefined,
      confidence: typeof p.confidence === 'number' ? p.confidence : undefined,
      importance: typeof p.importance === 'number' ? p.importance : undefined,
    };

    try {
      const res = await commandImpl(
        sessionKeyOfCtx(ctx),
        'memory-add-request',
        payload,
        MEMORY_TIMEOUT_MS,
      );
      if (!res.ok) {
        return toolResult(`记忆写入失败：${res.error ?? '桌面端未确认'}`, true);
      }
      return toolResult(
        `已记住${res.id ? `（id=${res.id}）` : ''}：${content.slice(0, 80)}`,
      );
    } catch (err) {
      return toolResult(
        `记忆写入失败：${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
  };
}

/**
 * ⭐⭐ v1.0.34 / plan 093 —— **本扩展实例所属会话**的 bus topic。
 *
 * 生产路径由 pi-runtime 传进来（`(pi) => memoryAddExtension(pi, sessionKey)`）
 * ⇒ 闭包捕获 ⇒ 不会认错会话。
 */
export default function memoryAddExtension(pi: ExtensionAPI, ownSessionKey?: string) {
  pi.registerTool({
    name: MEMORY_ADD_TOOL_NAME,
    label: 'Memory Add',
    description:
      '把一条结构化记忆写入语义记忆库（SQLite，跨会话持久）。' +
      '当用户说「记住 / 记一下 / 备忘 / 别忘 / remember」时调用。' +
      '参数 content（必填，要记住的内容）、type（fact/preference/skill/context/rule/…）、' +
      'scope（global/agent/session）、priority、subject、predicate、tags。',
    promptSnippet: 'memory_add · 写入长期记忆',
    parameters: Type.Object({
      content: Type.String({ description: '要记住的内容（必填）' }),
      type: Type.Optional(
        Type.String({
          description: '记忆类型：fact/preference/skill/context/rule/error/experience/persona/org/session_meta',
        }),
      ),
      scope: Type.Optional(
        Type.String({ description: '作用域：global（默认）/ agent / session' }),
      ),
      priority: Type.Optional(
        Type.String({ description: '优先级：short_term（默认）/ long_term / core' }),
      ),
      subject: Type.Optional(Type.String({ description: '主语（与 predicate 一起用于去重）' })),
      predicate: Type.Optional(Type.String({ description: '谓语（与 subject 一起用于去重）' })),
      tags: Type.Optional(Type.Array(Type.String(), { description: '标签' })),
    }),
    execute: makeMemoryAddExecute(
      ownSessionKey ? (ctx: unknown) => sessionKeyOf(ctx, ownSessionKey) : undefined,
    ) as never,
  });
}
