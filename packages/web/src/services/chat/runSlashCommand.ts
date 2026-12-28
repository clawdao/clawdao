/**
 * services/chat/runSlashCommand.ts — v1.0.27 v7
 *
 * Single thunk that the CEO Chat and SessionPanel both call when the
 * user picks a `/` command. Wraps the sidecar routes from plan 19
 * stage 3a into Redux-aware operations.
 *
 *   /new        → dispatch `createSession()`
 *   /resume     → open the resume picker (parent owns the UI)
 *   /name X     → dispatch `renameSession({ id, title: X })`
 *   /goal X     → create/update session's active goal（getGoal 权威判断）+ 返回
 *                 pursueGoal sideEffect，host 把 objective 发给 LLM 真正执行
 *   /goal clear → dispatch `setSessionGoalId({ sessionId, goalId: null })`
 *   /model X    → POST /api/sessions/:key/model
 *   /fork       → POST /api/sessions/:key/fork
 *   /clone      → POST /api/sessions/:key/clone
 *   /compact    → POST /api/sessions/:key/compact
 *   /export     → GET /api/sessions/:key/export
 *   /approve    → dispatch `setSessionAlwaysApprove({ sessionId, always: !current })`
 *   /status     → host shows "当前 session 状态" toast（goal + 用量 + session meta）
 *   /share      → placeholder per plan 19 D3
 *
 * The thunk resolves to `{ ok: true, sideEffect: SideEffect }` so the
 * caller knows which UI surface to open (e.g. TreeView, resume picker).
 * Errors come back as `{ ok: false, error: string }` and the caller
 * surfaces them as toast notifications.
 *
 * ponytail: side effects are split — the sidecar writes the JSONL,
 * Redux only mirrors the result. No state mutation happens before
 * the sidecar round-trip succeeds.
 */
import type { AppDispatch } from '../../store';
import { store } from '../../store';
import {
  createSession,
  renameSession,
  setActiveSession,
  setCeoAlwaysApprove as setCeoAlwaysApproveAction,
} from '../../store/slices/ceoChat.slice';
import {
  createSession as createEmployeeSession,
  updateSessionTitle,
  setSessionGoalId,
  setSessionAlwaysApprove,
} from '../../store/sessionSlice';
// ⭐ v1.0.33 — 「始终授权」实时同步：sessionKey 归一 + 同步给 sidecar。
import { alwaysApproveSessionKey } from '../session/sessionIdentity';
import { syncAlwaysApprove } from '../security/alwaysApproveSync';
import { setActiveSession as setActiveEmployeeSession } from '../../store/sessionSlice';
import { goalService } from '../goal/GoalService';
import type { SessionGoal } from '../goal/types';
import { isWebMode } from '../tauri';
import {
  forkSessionAt,
  cloneSessionViaGateway,
  compactNowViaGateway,
  recordModelChangeViaGateway,
  exportSessionViaGateway,
} from '../http/gatewayService';
import { toCeoSessionKey } from '../pi/ceoSessionKey';

/**
 * v1.0.32 — CEO 会话「文件命令」的 BE key。
 *
 * FE session id 是裸的（`ceo-<ts>-<n>`），v1.0.30+ per-session 文件挂在
 * `clawdao:ceo:<id>` → `sessions/ceo/<id>.jsonl`（见 pi-runtime.ts:
 * getSessionFile / token-count.ts:resolveSessionFile）。裸 id 会解析到
 * 不存在的 `sessions/<id>.jsonl` → /compact 报「没有可压缩的条目」
 * （2026-09-07 用户反馈）。只有文件命令（compact/export/model）需要补
 * 前缀；goal/approve/status/name 走 FE 侧行 / goal 镜像，保持原样。
 *
 * v1.0.30 — delegated to `toCeoSessionKey`, which is idempotent and
 * keeps the `ceo-` prefix: FE id `ceo-<ts>-<n>` → `clawdao:ceo:ceo-<ts>-<n>`
 * → `sessions/ceo/ceo-<ts>-<n>.jsonl`. (Stripping the prefix would
 * resolve to `sessions/ceo/<ts>-<n>.jsonl`, which does not exist.)
 * Goal stays on the FE mirror, unchanged.
 */
const toBeFileKey = (flavor: 'ceo' | 'employee', key: string): string =>
  flavor === 'ceo' ? toCeoSessionKey(key) : key;

export type SlashSideEffect =
  | { kind: 'none' }
  | { kind: 'showTree'; sessionKey: string }
  | { kind: 'showResume' }
  | { kind: 'showStatus'; sessionKey: string; goalId: string | null }
  | { kind: 'pursueGoal'; sessionKey: string; objective: string }
  | { kind: 'error'; message: string };

export interface SlashResult {
  ok: boolean;
  sideEffect: SlashSideEffect;
}

/** Strip leading `[/command, arg...]` from raw text — e.g. "/model sonnet-4" → "sonnet-4". */
function extractArg(text: string): string {
  const m = text.match(/^\/[\w-]+\s+(.+)$/);
  return m ? m[1].trim() : '';
}

/** Trigger a browser download for the exported JSON. */
function downloadJson(key: string, payload: unknown): void {
  try {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.warn('[runSlashCommand] download failed:', err);
  }
}

export async function runSlashCommand(
  command: string,
  rawText: string,
  context: {
    /** Active session key (e.g. `clawdao:ceo`, `clawdao:employee:alex`). */
    sessionKey?: string | null;
    /** Which Redux slice owns the session. */
    flavor: 'ceo' | 'employee';
  },
  dispatch: AppDispatch = store.dispatch,
): Promise<SlashResult> {
  const arg = extractArg(rawText);
  switch (command) {
    case 'new': {
      if (context.flavor === 'ceo') {
        dispatch(createSession(undefined));
      } else {
        dispatch(createEmployeeSession({
          title: '新会话',
          agentIds: [],
          characterId: null,
          avatarType: null,
          avatarModelUrl: null,
        }));
      }
      return { ok: true, sideEffect: { kind: 'none' } };
    }
    case 'resume':
      // ponytail: host owns the resume UI (typically a modal). The
      // thunk just signals "open it" via sideEffect.
      return { ok: true, sideEffect: { kind: 'showResume' } };
    case 'name': {
      if (!arg) return { ok: false, sideEffect: { kind: 'error', message: '用法：/name <新标题>' } };
      const id = context.sessionKey;
      if (!id) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      if (context.flavor === 'ceo') {
        dispatch(renameSession({ id, title: arg }));
      } else {
        // v1.0.27 — employee flavor rename（之前 ponytail 注释"hosts should resolve locally"）
        // 现在用 sessionSlice.updateSessionTitle，sessionId = sessionKey
        dispatch(updateSessionTitle({ sessionId: id, title: arg }));
      }
      return { ok: true, sideEffect: { kind: 'none' } };
    }
    case 'tree': {
      // v1.0.27 v7 — 删 /tree 命令（不在 codex 也不在主流 chat 工具；
      // "任务"小图标 + 侧边栏已承担查看 / 分支能力）
      return {
        ok: false,
        sideEffect: { kind: 'error', message: '/tree 已在 v1.0.27 移除 — 用「任务」小图标查看本 session 工具调用' },
      };
    }
    case 'goal': {
      // v1.0.27 v7.5 — /goal 命令走 goalService（写 goalSlice.bySession，codex 风格 6 态状态机）
      //   'create' / 'update' / 'clear'（'clear' 走 clearGoal）
      //   web 沙箱 fallback：sidecar 不可达时直接本地 dispatch goalUpserted
      // v1.0.28 修复 — 判断 update/create 不再读 Redux 镜像（重启后镜像为空但
      //   Rust DB 可能有残留 active goal → createGoal 报 "session already has an
      //   unfinished goal"），改为 getGoal（Rust 权威）决定：已有 → updateObjective。
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      if (!arg) return { ok: false, sideEffect: { kind: 'error', message: '用法：/goal <目标> 或 /goal clear' } };
      const isClear = arg.trim().toLowerCase() === 'clear';
      const objective = isClear ? '' : arg.trim();
      try {
        if (isClear) {
          // clear: 调 goalService.clearGoal（Tauri 走 Rust，web 走 sidecar）
          if (isWebMode()) {
            try {
              await goalService.clearGoal(key);
            } catch {
              // web fallback：清空本地（dispatch null）
              const { goalUpserted } = await import('../../store/slices/goalSlice');
              dispatch(goalUpserted({ sessionId: key, goal: null }));
            }
          } else {
            await goalService.clearGoal(key);
          }
          // 同时清 sessionSlice.goalId（L4 override 一致性）
          dispatch(setSessionGoalId({ sessionId: key, goalId: null }));
          if (context.flavor === 'ceo') {
            const { setCeoGoalId } = await import('../../store/slices/ceoChat.slice');
            dispatch(setCeoGoalId({ sessionId: key, goalId: null }));
          }
          return { ok: true, sideEffect: { kind: 'none' } };
        }
        // 已有 goal → updateObjective；没有 → createGoal
        let goal: SessionGoal;
        try {
          const current = await goalService.getGoal(key);
          goal = current
            ? await goalService.updateObjective(key, objective)
            : await goalService.createGoal(key, objective);
        } catch (err) {
          // Bug fix (v1.0.29 multi-session review) — /goal 一直报错的根因之一。
          // Rust 端 create_goal 看到已有 active goal 会抛 AlreadyExists；
          // 竞态下 getGoal 返回 null 后另路并发写入即触发。
          // 兜底：重新 getGoal，命中已有就改走 updateObjective；仍然失败再交给上层。
          if (!isWebMode()) {
            const retry = await goalService.getGoal(key).catch(() => null);
            if (retry) {
              goal = await goalService.updateObjective(key, objective);
              dispatch(setSessionGoalId({ sessionId: key, goalId: goal.goalId }));
              return {
                ok: true,
                sideEffect: { kind: 'pursueGoal', sessionKey: key, objective },
              };
            }
            throw err;
          }
          // web 沙箱 / sidecar 不可达：本地 fallback，避免 /goal 在浏览器模式完全不可用
          const { goalUpserted } = await import('../../store/slices/goalSlice');
          goal = {
            sessionId: key,
            goalId: `web-goal-${Date.now()}`,
            objective,
            status: 'active' as const,
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          dispatch(goalUpserted({ sessionId: key, goal }));
        }
        // 同步 sessionSlice.goalId（L4 override）—— 存真实 goalId，而非 objective
        dispatch(setSessionGoalId({ sessionId: key, goalId: goal.goalId }));
        if (context.flavor === 'ceo') {
          const { setCeoGoalId } = await import('../../store/slices/ceoChat.slice');
          dispatch(setCeoGoalId({ sessionId: key, goalId: goal.goalId }));
        }
        return {
          ok: true,
          // v1.0.27 v7.8 — /goal 完成后 pursueGoal 触发 LLM 真正执行
          // (之前只返回 showStatus，host 弹 toast 但 LLM 不知道有目标 → 不执行)
          sideEffect: { kind: 'pursueGoal', sessionKey: key, objective },
        };
      } catch (err) {
        return {
          ok: false,
          sideEffect: {
            kind: 'error',
            message: `目标执行失败：${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
    }
    case 'approve': {
      // v1.0.27 v7 — 切换始终授权（codex: /approve 风格）
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      if (context.flavor === 'ceo') {
        const cur = (store.getState() as any).ceoChat?.sessions?.find((s: any) => s.id === key);
        const next = !(cur?.alwaysApprove ?? false);
        dispatch(setCeoAlwaysApproveAction({ sessionId: key, always: next }));
        // ⭐ v1.0.33 — 实时同步给 sidecar（否则**当前回合**不生效）。
        void syncAlwaysApprove(alwaysApproveSessionKey(key), next);
      } else {
        const cur = (store.getState() as any).session?.sessions?.find((s: any) => s.id === key);
        const next = !(cur?.alwaysApprove ?? false);
        dispatch(setSessionAlwaysApprove({ sessionId: key, always: next }));
        // ⭐ v1.0.33 — 实时同步给 sidecar（否则**当前回合**不生效）。
        void syncAlwaysApprove(alwaysApproveSessionKey(key), next);
      }
      return { ok: true, sideEffect: { kind: 'none' } };
    }
    case 'status': {
      // v1.0.27 v7 — 显示当前 session / goal / 用量状态
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      let goalId: string | null = null;
      if (context.flavor === 'ceo') {
        const cur = (store.getState() as any).ceoChat?.sessions?.find((s: any) => s.id === key);
        goalId = cur?.goalId ?? null;
      } else {
        const cur = (store.getState() as any).session?.sessions?.find((s: any) => s.id === key);
        goalId = cur?.goalId ?? null;
      }
      return { ok: true, sideEffect: { kind: 'showStatus', sessionKey: key, goalId } };
    }
    case 'fork': {
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      try {
        // ponytail: `fork` requires a `leafId` from the SDK. We don't
        // surface that here — use the latest entry via `getEntries`.
        // For now, fork at the most recent message (last `type === 'message'`).
        // Hosts can wire a more sophisticated picker in a follow-up.
        const { entries } = await import('../http/gatewayService').then((m) =>
          m.getSessionEntries(key),
        );
        const lastMessage = [...(entries as Array<{ type?: string; id?: string }>)]
          .reverse()
          .find((e) => e?.type === 'message' && e.id);
        if (!lastMessage?.id) {
          return { ok: false, sideEffect: { kind: 'error', message: '没有可分叉的消息' } };
        }
        const { newSessionKey } = await forkSessionAt(key, lastMessage.id);
        if (context.flavor === 'ceo') {
          dispatch(setActiveSession(newSessionKey));
        } else {
          dispatch(setActiveEmployeeSession(newSessionKey));
        }
        return { ok: true, sideEffect: { kind: 'none' } };
      } catch (err) {
        return {
          ok: false,
          sideEffect: { kind: 'error', message: `分叉失败：${err instanceof Error ? err.message : String(err)}` },
        };
      }
    }
    case 'clone': {
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      try {
        const { newSessionKey } = await cloneSessionViaGateway(key);
        if (context.flavor === 'ceo') {
          dispatch(setActiveSession(newSessionKey));
        } else {
          dispatch(setActiveEmployeeSession(newSessionKey));
        }
        return { ok: true, sideEffect: { kind: 'none' } };
      } catch (err) {
        return {
          ok: false,
          sideEffect: { kind: 'error', message: `克隆失败：${err instanceof Error ? err.message : String(err)}` },
        };
      }
    }
    case 'compact': {
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      // v1.0.32 — CEO 文件命令必须用 per-session BE key（裸 FE id → 文件不存在）
      const fileKey = toBeFileKey(context.flavor, key);
      try {
        // v1.0.33 / plan 075 W2 —— 改走**真压缩**（与自动压缩、药丸手动压缩
        // 同一条路径：侧写 `compactSessionWithSummary` → SDK `session.compact()`
        // ⇒ LLM 生成真摘要）。
        //
        // ⚠️ 老实现（`compactSessionViaGateway`）是**占位压缩**：摘要写死成
        // 「对话已压缩」、切点由调用方手挑 ⇒ 与自动压缩语义不一致（第三套压缩语义）。
        //
        // ⭐ 不传 contextWindow ⇒ 侧写按「会话当前绑定的模型」自己解析窗口
        // （折叠路径的预算要用真实窗口，否则折完几乎没压）。
        await compactNowViaGateway(fileKey);
        return { ok: true, sideEffect: { kind: 'none' } };
      } catch (err) {
        return {
          ok: false,
          sideEffect: { kind: 'error', message: `压缩失败：${err instanceof Error ? err.message : String(err)}` },
        };
      }
    }
    case 'model': {
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      if (!arg) {
        return { ok: false, sideEffect: { kind: 'error', message: '用法：/model <provider/modelId>' } };
      }
      // ponytail: arg shape is "provider/modelId" — first slash splits.
      const slashIdx = arg.indexOf('/');
      if (slashIdx < 0) {
        return { ok: false, sideEffect: { kind: 'error', message: '用法：/model <provider/modelId>' } };
      }
      const provider = arg.slice(0, slashIdx);
      const modelId = arg.slice(slashIdx + 1);
      try {
        // v1.0.32 — CEO per-session BE key（同 compact）
        await recordModelChangeViaGateway(toBeFileKey(context.flavor, key), provider, modelId);
        return { ok: true, sideEffect: { kind: 'none' } };
      } catch (err) {
        return {
          ok: false,
          sideEffect: { kind: 'error', message: `切换模型失败：${err instanceof Error ? err.message : String(err)}` },
        };
      }
    }
    case 'export': {
      const key = context.sessionKey;
      if (!key) return { ok: false, sideEffect: { kind: 'error', message: '没有活动会话' } };
      try {
        // v1.0.32 — CEO per-session BE key（同 compact）
        const payload = await exportSessionViaGateway(toBeFileKey(context.flavor, key));
        downloadJson(key, payload);
        return { ok: true, sideEffect: { kind: 'none' } };
      } catch (err) {
        return {
          ok: false,
          sideEffect: { kind: 'error', message: `导出失败：${err instanceof Error ? err.message : String(err)}` },
        };
      }
    }
    case 'share':
      // ponytail: plan 19 D3 — placeholder. Real GitHub OAuth ships
      // in a follow-up Plan.
      return {
        ok: false,
        sideEffect: { kind: 'error', message: '/share 暂未上线 — 需要先配置 GITHUB_TOKEN（见 plan 19 D3）' },
      };
    default:
      return { ok: false, sideEffect: { kind: 'error', message: `未知命令：/${command}` } };
  }
}
