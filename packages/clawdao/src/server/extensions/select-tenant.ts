/**
 * select-tenant.ts — `select_tenant({ hint? })` 工具（plan 159）
 *
 * ── 它做什么 ──────────────────────────────────────────────────────────────
 * user-scope 令牌不绑 DAO，租户必须由「每次工具调用」显式给出。
 * 本工具让 AI 在对话里确定目标组织：
 *   · 用户提示词已指明组织 ⇒ AI 传 `hint`（组织名），web 侧唯一匹配则直返 daoId（不弹窗）
 *   · 未指明 / 歧义 ⇒ web 弹可搜索组织列表让用户选，回传 daoId
 *   · 超时 / 取消 / 无订阅者 ⇒ fail-closed，绝不猜一个组织
 *
 * ── 为什么 sidecar 自己不调 ddn-hub ────────────────────────────────────────
 * sidecar 侧**没有**用户的 ddn-hub 凭证（用户 JWT / lims_ 令牌只在 web 的 store.bin）。
 * ⇒ 组织列表由 **web 侧**用它的凭证从服务端 `GET /api/v1/user/daos` 取
 *   （选项仍然只来自服务端，符合「防 AI 编造」的约束）。
 *   sidecar 只负责：发 bus 事件 → 阻塞等答案 → 把 daoId 回给 AI。
 *
 * ── 与 ask-user-question 的关系 ────────────────────────────────────────────
 * 复用同一套 pending Map + resolver + timeout + abort + bus 范式，
 * 但因为选项可能 >4 个（ask_user_question 硬限 2~4），用独立的 `ask:select-org`
 * 事件 + 专用可搜索弹窗。事件名走 desktop-command-kinds 单一真值源。
 */

// ⭐ v1.0.37 / plan 163 —— 修正两处**残留的第三方包名**：
//   ① `@mariozechner/pi-coding-agent` → `@earendil-works/pi-coding-agent`
//      （仓内其余 42 处都用 earendil 那份 ⇒ 这行是漏网的旧包名，
//        违反 global-dev-rules §7「严禁残留第三方项目命名空间」；
//        而且因为包名对不上，`pi.registerTool` 的回调参数拿不到上下文类型
//        ⇒ 本文件 5 处 `TS7006`（隐式 any）全部由这一行引发）。
//   ② `@sinclair/typebox` → `typebox`
//      （typebox v1 = @sinclair/typebox 的改名；SDK `@earendil-works/pi-coding-agent`
//        依赖的正是 `typebox@1.3.27` ⇒ 用旧包名会多出一份运行时实例）。
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

import { SELECT_ORG_REQUEST_KIND } from '../../shared/desktop-command-kinds.js';

export const SELECT_TENANT_TOOL_NAME = 'select_tenant';
const DEFAULT_TIMEOUT_MS = 60 * 1000;

export interface SelectTenantArgs {
  hint?: string;
  timeoutMs?: number;
}

/** 用户选择组织后的答案（web 回传） */
export type SelectTenantAnswer =
  | { kind: 'selected'; daoId: string; daoName: string }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }
  | { kind: 'undeliverable' };

interface PendingSelection {
  resolve: (value: SelectTenantAnswer) => void;
  timer?: ReturnType<typeof setTimeout>;
  sessionKey: string;
  hint?: string;
  createdAt: number;
}

const pending: Map<string, PendingSelection> = new Map();

type BusPublisher = (sessionKey: string, event: unknown) => void;

function getBus(): BusPublisher | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../ws-bus');
    return typeof mod?.busPublish === 'function' ? mod.busPublish : undefined;
  } catch {
    return undefined;
  }
}

function getSubscriberCount(topic: string): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../ws-bus');
    const n = typeof mod?.busGetSubscriberCount === 'function'
      ? mod.busGetSubscriberCount(topic)
      : -1;
    return typeof n === 'number' ? n : -1;
  } catch {
    return -1;
  }
}

function contentBlocks(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

/**
 * 提交用户选择（web → sidecar 的 HTTP 回传调用）。
 * 命中 pending 返回 true；callId 未知/已超时返回 false（幂等）。
 */
export function submitAnswer(callId: string, answer: SelectTenantAnswer): boolean {
  const entry = pending.get(callId);
  if (!entry) return false;
  pending.delete(callId);
  if (entry.timer) clearTimeout(entry.timer);
  entry.resolve(answer);
  return true;
}

/** 待选择清单（供前端 pending 兜底，plan 147 范式）。 */
export function listPendingQuestions() {
  return Array.from(pending.entries()).map(([callId, e]) => ({
    callId,
    sessionKey: e.sessionKey,
    hint: e.hint || null,
    createdAt: e.createdAt,
  }));
}

/** 测试用：清空 pending。 */
export function _resetPending() {
  pending.clear();
}

/** 测试用：构造一个已等待的选择。 */
export async function _seedPendingForTest(callId: string, sessionKey = 'test-session'): Promise<SelectTenantAnswer> {
  return new Promise<SelectTenantAnswer>((resolve) => {
    pending.set(callId, { resolve, sessionKey, createdAt: Date.now() });
  });
}

/**
 * 发起一次组织选择，阻塞到用户选完 / 取消 / 超时。
 * 与工具 execute() 共用同一套 pending / bus / timeout。
 */
export async function selectTenant(
  args: SelectTenantArgs,
  opts: { toolCallId: string; sessionKey: string; signal?: AbortSignal },
): Promise<SelectTenantAnswer> {
  const { toolCallId, sessionKey, signal } = opts;
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hint = typeof args.hint === 'string' && args.hint.trim() ? args.hint.trim() : undefined;

  const bus = getBus();
  if (bus) {
    try {
      bus(sessionKey, {
        kind: SELECT_ORG_REQUEST_KIND,
        payload: {
          callId: toolCallId,
          sessionKey,
          hint,
          timeoutMs,
          publishedAt: Date.now(),
        },
      });
    } catch (err) {
      console.warn(`[select-tenant] bus emit failed:`, err);
    }
  }

  const delivered = getSubscriberCount(sessionKey) !== 0;
  if (!delivered && timeoutMs === 0) return { kind: 'undeliverable' };

  return await new Promise<SelectTenantAnswer>((resolve) => {
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (pending.has(toolCallId)) {
            pending.delete(toolCallId);
            const stillDelivered = getSubscriberCount(sessionKey) !== 0;
            resolve({ kind: stillDelivered ? 'timeout' : 'undeliverable' });
          }
        }, timeoutMs)
      : undefined;

    if (signal) {
      const onAbort = () => {
        if (pending.has(toolCallId)) {
          pending.delete(toolCallId);
          if (timer) clearTimeout(timer);
          resolve({ kind: 'cancelled' });
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    pending.set(toolCallId, {
      resolve,
      timer,
      sessionKey,
      hint,
      createdAt: Date.now(),
    });
  });
}

function formatAnswer(answer: SelectTenantAnswer) {
  if (answer.kind === 'selected') {
    return {
      ...contentBlocks(JSON.stringify({
        ok: true,
        daoId: answer.daoId,
        daoName: answer.daoName,
        message: `已选定组织「${answer.daoName}」。请把 daoId=${answer.daoId} 显式传入后续所有亿检链工具。`,
      })),
      details: { daoId: answer.daoId, daoName: answer.daoName },
    };
  }
  // fail-closed：不给任何 daoId，让 AI 明确停下来告诉用户，绝不猜。
  const reason = answer.kind === 'cancelled' ? '用户取消了组织选择'
    : answer.kind === 'undeliverable' ? '弹窗未送达用户（当前会话无人订阅），无法确认组织'
      : '用户未在时限内选择组织';
  return {
    ...contentBlocks(JSON.stringify({
      ok: false,
      code: answer.kind,
      error: `${reason}。不要猜测 daoId，也不要用默认组织继续；请让用户重新发起并明确目标组织。`,
    })),
    details: { error: true, code: answer.kind },
  };
}

export function createSelectTenantExtension(ownSessionKey: string) {
  return function selectTenantExtension(pi: ExtensionAPI) {
    pi.registerTool({
      name: SELECT_TENANT_TOOL_NAME,
      label: 'Select Tenant Org',
      description:
        '确定本次操作的目标亿检链组织（租户），返回 daoId。\n' +
        '任何涉及具体组织的亿检链 MCP 工具（文章 / 分类 / 站点 / DAO 档案等）都必须先调用本工具拿到 daoId，' +
        '并在那些工具的 daoId 参数里显式传入。禁止猜测 daoId、禁止使用默认组织。\n' +
        '若用户已在提示词里指明组织名（如「发到 XX 组织」），把该名字放进 hint——' +
        '服务端唯一匹配时直接返回 daoId、不打扰用户；匹配不到或有歧义才弹窗让用户选。\n' +
        '本工具会阻塞到用户选完 / 取消 / 超时；取消或超时代表「没有合法目标组织」，必须停止后续写操作。',
      promptSnippet: 'select_tenant · 确定目标组织 daoId（提示词 hint 或弹窗选择）',
      parameters: Type.Object({
        hint: Type.Optional(Type.String({ description: '用户提示词里指明的组织名称（可选）' })),
        timeoutMs: Type.Optional(Type.Number({
          minimum: 0,
          description: '等待用户选择的毫秒数，默认 60000。写操作建议传 0（一直等，绝不超时猜组织）。',
        })),
      }),
      async execute(toolCallId, params, signal, _onUpdate, _ctx) {
        const validated = validateSelectTenantArgs(params);
        if (!validated.ok) {
          return {
            ...contentBlocks(JSON.stringify({ ok: false, code: validated.code, error: validated.error })),
            details: { error: true, code: validated.code },
          };
        }
        const answer = await selectTenant(validated.args, {
          toolCallId,
          sessionKey: ownSessionKey,
          signal,
        });
        return formatAnswer(answer);
      },
    });
  };
}

function validateSelectTenantArgs(raw: unknown): { ok: true; args: SelectTenantArgs } | { ok: false; code: string; error: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const hint = typeof r.hint === 'string' && r.hint.trim().length > 0 ? r.hint.trim() : undefined;
  const timeoutMs = typeof r.timeoutMs === 'number' && r.timeoutMs >= 0 ? r.timeoutMs : undefined;
  return { ok: true, args: { ...(hint ? { hint } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) } };
}

export default createSelectTenantExtension;
