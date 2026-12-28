/**
 * space-tidy-submit —— Pi 扩展：注册 `space_tidy_submit` 工具。
 *
 * ⭐⭐⭐ plan 166 §4.29（S2）—— AI 整理改走**派工会话**后，整理员把提案
 * 交回来的**唯一通道**。
 *
 * ## 为什么提案校验不在这里写（单一机制）
 *
 * 提案的白名单 / 成稿只读 / 去重 / 上限 / payload 结构校验，唯一真值是
 * `commands/space-ai-organize.ts` 的 `spaceAiRunFinish`（web 脚本路径与
 * 派工路径都调它）⇒ 本工具只是**搬运工**：把参数原样递进去，把结果/错误
 * 翻译成模型可读的文本。**任何一条校验都不许在这里抄第二份**。
 *
 * ## 为什么「只提案、不动文件」
 *
 * 提案（`kb_ai_proposals`）只是建议；落盘（移动 / 写标签 / 建主题页）
 * 全部发生在用户在整理面板逐条「保留/应用」之后（`space_ai_proposal_apply`）。
 * 整理员拿着 readwrite 工具面也不该自己动手 —— 任务说明里写了铁律，
 * 本工具的存在本身也在收口：**没走 submit 的产出不会进运行记录**。
 *
 * @module server/extensions/space-tidy-submit
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { spaceAiRunFinish } from '../commands/space-ai-organize';

/** 工具名（任务说明与测试都用这个字面量 ⇒ 唯一真值在这里）。 */
export const SPACE_TIDY_SUBMIT_TOOL_NAME = 'space_tidy_submit';

function toolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    details: { error: isError },
    isError,
  };
}

/** 工具本体（导出便于单测，不必起 Pi 会话）。 */
export function execSpaceTidySubmit(params: unknown) {
  const p = (params ?? {}) as {
    runId?: unknown;
    proposals?: unknown;
    note?: unknown;
    model?: unknown;
  };
  if (typeof p.runId !== 'string' || !p.runId.trim()) {
    return toolResult('space_tidy_submit 需要参数 runId（任务说明里给了，原样带上）', true);
  }
  // 「没有提案」也是一次合法提交（空数组 = 审查完成、空间干净）⇒ 不许省略调用。
  const proposals = Array.isArray(p.proposals) ? p.proposals : [];
  try {
    const r = spaceAiRunFinish({
      runId: p.runId.trim(),
      proposals,
      ...(typeof p.note === 'string' && p.note.trim() ? { note: p.note.trim() } : {}),
      ...(typeof p.model === 'string' && p.model.trim() ? { model: p.model.trim() } : {}),
    });
    if (r.status !== 'done') {
      return toolResult(`提交未生效：${r.status}`, true);
    }
    const droppedBrief = r.dropped.length
      ? `，丢弃 ${r.dropped.length} 条（${r.dropped
          .slice(0, 5)
          .map((d) => `#${d.index} ${d.reason}`)
          .join('；')}${r.dropped.length > 5 ? '…' : ''}）`
      : '';
    return toolResult(
      `提交成功：保存 ${r.saved} 条提案${droppedBrief}。` +
        '所有提案都会先给用户逐条确认，你不需要再做任何落盘操作。',
    );
  } catch (err) {
    // 常见：runId 不存在 / 运行已被结束（重复提交）。如实把原因还给模型。
    return toolResult(err instanceof Error ? err.message : String(err), true);
  }
}

/** 扩展注册（与 space-tools 同形态：无条件注册）。 */
export default function spaceTidySubmitExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: SPACE_TIDY_SUBMIT_TOOL_NAME,
    label: 'Space Tidy Submit',
    description:
      '提交本轮「空间整理审查」的整理提案（收口动作）。\n' +
      '每条提案只是**建议**，不会立即改动任何文件；用户会在整理面板逐条确认后才落盘。\n' +
      '⭐ 整理审查任务的最后一步必须调用本工具：没有值得提案的内容时，也必须提交空数组\n' +
      '（`proposals: []`）——那表示「审查完成、空间干净」。不调用 = 本次运行被记为失败。',
    promptSnippet: `${SPACE_TIDY_SUBMIT_TOOL_NAME} · 提交空间整理提案`,
    parameters: Type.Object({
      runId: Type.String({ description: '本次整理运行的 id（任务说明里给了）' }),
      proposals: Type.Array(
        Type.Object({
          kind: Type.String({
            description:
              '提案种类（白名单）：add-tags / create-topic-page / fix-broken-link / merge-files / flag-duplicate / flag-orphan-topic',
          }),
          title: Type.String({ description: '提案标题（≤120 字）' }),
          reason: Type.String({ description: '为什么要这样做（≤500 字，如实）' }),
          files: Type.Array(Type.String(), {
            description: '涉及的空间内相对路径（create-topic-page 填新页的 path）',
          }),
          payload: Type.Record(Type.String(), Type.Unknown(), {
            description: '附加数据：add-tags → { tags: string[] }；create-topic-page → { path, title, body }',
          }),
        }),
        { description: '提案列表；没有提案就给空数组（也要调用）' },
      ),
      note: Type.Optional(Type.String({ description: '给用户的一句话备注（可选）' })),
      model: Type.Optional(Type.String({ description: '本次执行的模型名（任务说明里给了）' })),
    }),
    execute: (async (_toolCallId: string, params: unknown) =>
      execSpaceTidySubmit(params)) as never,
  });
}
