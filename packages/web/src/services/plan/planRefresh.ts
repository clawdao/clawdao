/**
 * services/plan/planRefresh.ts — v1.0.34 / plan 110
 *
 * **从会话快照重建计划快照**（重载 / 切回会话 / 派工会话被拉入）。
 *
 * ## 为什么需要（plan 107 §0 R2 → plan 110 §2 RC-C 修正）
 *
 * `planSlice` 只活在内存里（TDL-2），全仓**唯一**写入路径是实时镜像
 * `planBridge.emitPlanUpdated` ⇒ 重启 / 切走再回来 `current[sessionId]` 就空了
 * ⇒ 输入框上方的「计划胶囊」消失，而消息流里的计划卡还在（两个面不一致）。
 *
 * ⭐⭐ **plan 110 的取证修正**：plan 107 定的重建源是「会话消息里的
 * `role:'tool'` + `toolCall.name==='update_plan'`」——
 * 但真机磁盘上**根本没有这种消息**：
 *
 * ```jsonc
 * // ~/ClawDao/sessions/employee:<id>:<sid>.jsonl（真机，2026-11-12）
 * {"type":"message","message":{"role":"assistant","content":[
 *    {"type":"toolCall","name":"update_plan","arguments":{"plan":[…11 项…]}}]}}
 * {"type":"message","message":{"role":"toolResult","toolCallId":"call_…",
 *    "toolName":"update_plan","content":[{"type":"text","text":"{\"ok\":true,\"args\":{…}}"}]}}
 * ```
 *
 * 而 `hydrateFromSidecar.bucketEntries` 把 toolResult **排除出 messages**
 * （plan 077 根因 B）⇒ **消息流里永远扫不到 `update_plan`** ⇒ plan 107 的重建
 * 规则**从来没生效过**。
 *
 * ## ⭐ 真正的真相源：**执行步骤**（`chatSession.meta.execSteps`）
 *
 * `bucketEntries` 为每个 `toolCall` block 建了一个 ExecStep：
 * - `argsPreview` = `JSON.stringify(arguments)`（= 计划**原始 args**）
 * - `output`      = 回执文本（`{"ok":true,"args":{…}}`）
 *
 * ⇒ 实时与重载**都能**拿到 ⇒ 消息流里的计划卡（执行步骤渲染的）与胶囊
 *   （本模块重建的）**天然同源**。
 *
 * ## 唯一实现 / 两个入口
 *
 * | 入口 | 何时 |
 * |---|---|
 * | `SessionPanel` 的 `activeSessionId` effect | 切会话 / 重载后进面板 |
 * | `sessionSlice.ensureSessionLoaded` | 派工 / 定时任务建出来的会话被拉进前端时 |
 *
 * ⚠️ 两处都走**本模块** ⇒ 规则只有一份（本仓反复踩过「两份镜像实现迟早漂移」）。
 *
 * ## 纪律：**只在空槽位写**
 *
 * `restorePlan` reducer 自带幂等闸门（实时快照优先）⇒ 这里永远可以安全重跑，
 * 不会把实时进度倒退成磁盘上较早的快照。
 *
 * @module services/plan/planRefresh
 */

// ⚠️ 只能**动态** import store：`store/index.ts` → `sessionSlice` →
//   （动态）`ensureSessionLoaded` → 本模块 ⇒ 静态 import 会构成模块环。
//   同类先例：`ceo-chat-service.ts:1005` 也是 `await import('../../store')`。
import type { Store } from '@reduxjs/toolkit';
import { restorePlan, selectCurrentPlan } from '../../store/slices/planSlice';
import { extractPlanSnapshot } from './planEcho';
import type { UpdatePlanArgs } from '@clawdao/shared-types';

/** `update_plan` 的工具名（**唯一**判据 —— execStep.command 就是工具名）。 */
export const UPDATE_PLAN_TOOL = 'update_plan';

/**
 * 重建所需的**执行步骤**最小形状（`ExecStep` 的结构子集）。
 *
 * ⭐ 真机形状（`bucketEntries` 产出的）：
 * - `command`    = `'update_plan'`
 * - `argsPreview`= `'{"plan":[{"step":"…","status":"…"}]}'`（**原始 args**）
 * - `output`     = `'{"ok":true,"args":{…}}'`（侧写 echo 的文本）
 */
export interface PlanSourceExecStep {
  command?: string;
  kind?: string;
  argsPreview?: string;
  output?: string;
}

/**
 * ⭐⭐ 从**执行步骤**里取**最后一条**能解析的 `update_plan` 快照。
 *
 * - 尾 → 头扫（模型最后一次同步才是当前真相）；
 * - 每一步**先试 `argsPreview`**（原始 args，最稳），再试 `output`（回执文本）；
 * - 解析不了的**跳过继续找**，不提前返回 `null`；
 * - 没有 ⇒ `null`（调用方**不编造**任何计划）。
 *
 * @param steps 执行步骤（`chatSession.meta.execSteps`）。
 */
export function latestPlanFromExecSteps(
  steps: readonly PlanSourceExecStep[] | null | undefined,
): UpdatePlanArgs | null {
  if (!steps?.length) return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step) continue;
    // 判据：工具名（`command` 就是工具名）⇒ 不靠 `kind`（`kind==='plan'`
    // 会把任何名字里带 plan 的工具也算进来）。
    if (step.command !== UPDATE_PLAN_TOOL) continue;
    const fromArgs = extractPlanSnapshot(step.argsPreview);
    if (fromArgs) return fromArgs;
    const fromOutput = extractPlanSnapshot(step.output);
    if (fromOutput) return fromOutput;
  }
  return null;
}

/**
 * 读会话快照 → 补进 `planSlice`（**只在当前快照为空时**）。
 *
 * @param source 快照来源：`{ execSteps }`（⭐ 真机形状）+ `{ messages }`（legacy 形状）。
 * @returns `true` = 这次真的补进去了；`false` = 已有实时快照 / 快照里没有计划。
 */
export function refreshPlanFromSession(
  store: Pick<Store, 'getState' | 'dispatch'>,
  sessionId: string | null | undefined,
  source: {
    execSteps?: readonly PlanSourceExecStep[] | null;
    messages?: readonly unknown[] | null;
  },
): boolean {
  if (!sessionId) return false;
  // 实时快照永远优先：有值就**连扫都不扫**（长会话上万条，白烧主线程）。
  if (selectCurrentPlan(store.getState(), sessionId)) return false;
  const plan =
    latestPlanFromExecSteps(source.execSteps) ??
    latestPlanFromMessages(source.messages as never);
  if (!plan) return false;
  store.dispatch(restorePlan({ sessionId, plan }));
  return true;
}

/**
 * ⭐ legacy 形状的兜底扫描：会话消息里的 `role:'tool'` + `toolCall.name==='update_plan'`。
 *
 * ⚠️ 真机上**没有**这种消息（见文件头）⇒ 它是 **legacy 兼容**，
 *    不是主路径；主路径是 `latestPlanFromExecSteps`。
 */
export function latestPlanFromMessages(
  messages: readonly unknown[] | null | undefined,
): UpdatePlanArgs | null {
  if (!messages?.length) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i] as {
      role?: string;
      toolCall?: { name?: string; parameters?: string };
    };
    if (msg?.role !== 'tool' || msg?.toolCall?.name !== UPDATE_PLAN_TOOL) continue;
    const plan = extractPlanSnapshot(msg.toolCall.parameters);
    if (plan) return plan;
  }
  return null;
}

/**
 * `refreshPlanFromSession` 的**便捷版**（自己取全局 store）。
 *
 * 只给**不在模块加载期**调用它的地方用（组件 effect 里）。
 */
export async function refreshPlanFromSessionGlobal(
  sessionId: string | null | undefined,
  source: {
    execSteps?: readonly PlanSourceExecStep[] | null;
    messages?: readonly unknown[] | null;
  },
): Promise<boolean> {
  const { store } = await import('../../store');
  return refreshPlanFromSession(store, sessionId, source);
}
