/**
 * `services/cron/previousRunContext.ts` —— **定时任务「上期结果」注入**
 * （v1.0.35 / plan 134）。
 *
 * ## 为什么要有这个模块
 *
 * plan 133 让「同一定时任务的多次执行**共用**一个会话」，为的是让
 * 「每日日报第 2 期能看到第 1 期的上下文」。但用户 2026-11-19 拍板改成
 * **「每次执行一个会话」**（理由：执行历史点第 N 期必须看到**那一次**的内容）。
 *
 * ⇒ 「参考上期」这个真实需求不能跟着一起丢掉 ⇒ 改由**上期产物**满足：
 *   上一次的 `result` 已经落在 `task_executions.result` 里 ⇒ 取出来注进本次指令。
 *
 * ⭐ **为什么这比共享会话好**：
 * | | 共享会话 | 上期结果注入 |
 * |---|---|---|
 * | 上下文来源 | 整个历史对话（越滚越大） | **上期产物**（一份结果） |
 * | token 成本 | 随期数**线性增长** | 恒定（截断到固定上限） |
 * | 跨期污染 | 模型对着「第 1 期」写「第 2 期」 | 明确分段的上下文 |
 * | 执行历史可寻址 | ❌ 点第 N 期看到 1..N | ✅ 点第 N 期就是第 N 期 |
 *
 * ## 失败容错
 *
 * 取上期结果**失败不许让本次执行失败** ⇒ 全部 catch 掉，退化成「没有上期」。
 * （查历史是**锦上添花**，不是执行的前置条件。）
 *
 * @module services/cron/previousRunContext
 */

import { invoke } from '../tauri';

/** 上期结果的最小形状（只取用得到的字段，避免和 sidecar 类型耦合）。 */
export interface PreviousRun {
  /** 上期的执行结果正文。 */
  text: string;
  /** 上期完成时刻（RFC3339），用于标注。 */
  finishedAt?: string | null;
  /** 上期执行记录的 id（调试用）。 */
  execId?: string | null;
}

/**
 * ⭐ 上期结果注入的**长度上限**（字符）。
 *
 * 为什么必须有上限：上期结果可能是整篇报告（几千字）⇒ 不截断的话
 * 每次执行的 prompt 都会膨胀 ⇒ token 成本失控。
 * 4000 字符 ≈ 一篇完整日报的体量，够用又不至于爆炸。
 */
export const PREVIOUS_RUN_MAX_CHARS = 4000;

/** 查执行历史时取最近几条（找第一条「成功且有结果」的即可）。 */
const EXECUTION_HISTORY_LIMIT = 5;

/**
 * 取该定时任务**最近一次成功**的执行结果。
 *
 * ⚠️ **失败一律降级为 `null`**（不让查历史拖垮本次执行）。
 *
 * @param scheduledTaskId 定时任务 id
 * @returns 上期结果；没有 / 查失败 ⇒ `null`
 */
export async function loadPreviousRunResult(
  scheduledTaskId: string,
): Promise<PreviousRun | null> {
  try {
    const rows = await invoke<
      Array<{ id?: string; status?: string; result?: string | null; finishedAt?: string | null }>
    >('scheduled_task_list_executions', {
      taskId: scheduledTaskId,
      limit: EXECUTION_HISTORY_LIMIT,
    });
    const hit = (rows || []).find(
      (r) => r?.status === 'completed' && typeof r.result === 'string' && r.result.trim().length > 0,
    );
    if (!hit) return null;
    return {
      text: hit.result as string,
      finishedAt: hit.finishedAt ?? null,
      execId: hit.id ?? null,
    };
  } catch (err) {
    // ⚠️ 查历史失败**不许**让本次执行失败 ⇒ 静默降级。
    console.warn('[previousRunContext] 取上期结果失败（降级为「无上期」）:', err);
    return null;
  }
}

/**
 * 把「本次指令」与「上期结果」拼成给 LLM 的正文。
 *
 * ⚠️ **只影响发给 LLM 的正文** —— 任务卡片上显示的仍然是用户写的那段
 *   （`displayText` 取自 `TaskItem.content`，不是这里拼出来的）。
 *
 * @param content 本次指令原文
 * @param previous 上期结果
 * @returns 拼好的正文
 */
export function composeWithPreviousRun(content: string, previous: PreviousRun): string {
  const text = previous.text.length > PREVIOUS_RUN_MAX_CHARS
    ? `${previous.text.slice(0, PREVIOUS_RUN_MAX_CHARS)}\n…（上期结果已截断）`
    : previous.text;
  const when = previous.finishedAt
    ? previous.finishedAt.replace('T', ' ').slice(0, 16)
    : '';
  return [
    '【上一次执行结果（仅供本次参考；可在其基础上继续推进，不要重复照抄）】',
    when ? `（完成于 ${when}）` : '',
    text,
    '',
    '【本次任务】',
    content,
  ]
    .filter((line) => line !== '')
    .join('\n');
}
