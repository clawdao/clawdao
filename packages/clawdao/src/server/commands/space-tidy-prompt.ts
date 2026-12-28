/**
 * `space-tidy-prompt.ts` —— **整理任务说明的唯一组装实现**（v1.0.38，用户 2026-12-08 拍板）。
 *
 * ## 为什么单独一个文件（单一机制）
 *
 * 任务说明有**两个消费者**：
 * - `space_ai_dispatch`（定时 weekly / monthly：后台直接派工）；
 * - `space_ai_prepare`（手动 manual / deep：**先把说明放进整理员会话的输入框**，
 *   用户可以改完再发、随时可停）。
 *
 * ⇒ 说明只能有**一份**实现（coding-standards §10）。放这里，两个入口都调它。
 *
 * ## ⭐ 两段式（用户方案 + 三条收窄）
 *
 * 用户原话：「第一步浅处理（文件层面，判断保留/删除）……第二步深处理（读取剩余文件的内容，
 * 根据内容继续处理）」。
 *
 * 采纳的部分：
 * - **浅处理只给元数据**（不灌摘要）—— 省 token 的最大杠杆（旧 deep 档 300×400 字摘要
 *   ≈ 6–10 万 input token 起，而这些摘要只用来判断「这文件大概是什么」）。
 * - **深读按需 + 硬预算**（最多 N 个文件、每个 `maxBytes` 上限）—— 覆盖面从「前 120 个」
 *   变成「按收益排序后的 800 个元数据 + 真正需要看的那几十个全文」。
 *
 * 收窄的部分（都有硬事实依据，不是保守）：
 * - **删除一律进垃圾箱 + 用户确认**（`trash-files` 是**提案**，30 天可还原）；
 * - **不改写正文**：内容级产出仍是提案（`add-tags` 的 YAML 形态限制、成稿只读、
 *   apply 的全有或全无都依赖这条）；
 * - **整理员没有写工具**：`tidyMode` 在工具面强制（见 `tool-gating.ts` 的 `TIDY_TOOLS`），
 *   所以「只提案」在这里是**事实陈述**，不是提醒。
 *
 * @module server/commands/space-tidy-prompt
 */

import {
  SPACE_AI_MAX_PROPOSALS,
  type SpaceAiBudget,
  type SpaceAiInputFile,
  type SpaceAiTrigger,
} from './space-ai-organize';
import {
  SPACE_AI_PROMPT_MAX_CHARS,
  SPACE_AI_READ_MAX_BYTES,
  SPACE_AI_READ_MAX_FILES,
  SPACE_AI_READ_MAX_FILES_DEEP,
  takeWithinPromptBudget,
  tidyFileLine,
} from './space-ai-candidates';

/** 触发方式的中文名（面板与任务说明共用一份）。 */
export const TIDY_TRIGGER_LABELS: Record<SpaceAiTrigger, string> = {
  manual: '手动整理',
  deep: '深度整理',
  weekly: '每周定时整理',
  monthly: '每月定时整理',
};

/** 规则层已覆盖清单最多列多少条（再多也只是省模型的重复提案）。 */
export const TIDY_RULE_COVERED_MAX = 200;

export interface TidyRuleCovered {
  path: string;
  /** 命中的规则（中文短语，直接给模型看）。 */
  reasons: string;
}

/**
 * 规则键 → 给模型看的中文短语。
 *
 * ⚠️ 与渲染侧的 `SPACE_ORGANIZE_REASON_LABELS` 是**两份文案**（一份给用户看、
 * 一份给模型看），不是两份机制：规则键与判定都只有 sidecar 一份真值。
 */
export const TIDY_RULE_REASON_LABELS: Record<string, string> = {
  'rated-useless': '用户标过「无用」',
  'temp-dir': '临时目录里的文件',
  'temp-artifact': '临时产物（Office 锁文件）',
  empty: '空文件',
  duplicate: '内容重复',
  'stale-orphan': '孤立草稿（久未修改、无链接、无标签）',
};

/** L1 候选 → 「规则层已覆盖」清单（纯函数；不认识的规则键原样带上）。 */
export function toRuleCovered(
  candidates: ReadonlyArray<{ filePath: string; reasons: readonly string[] }>,
): TidyRuleCovered[] {
  return candidates.map((c) => ({
    path: c.filePath,
    reasons: c.reasons.map((r) => TIDY_RULE_REASON_LABELS[r] ?? r).join(' · '),
  }));
}

export interface TidyPromptOptions {
  runId: string;
  trigger: SpaceAiTrigger;
  rootPath: string;
  files: readonly SpaceAiInputFile[];
  budget: SpaceAiBudget;
  model: string | null;
  /** L1 规则层已经给出建议的路径（**不要重复提案**）。 */
  ruleCovered?: readonly TidyRuleCovered[];
}

/** 「规则层已覆盖」一行（给模型看的短句）。 */
function ruleCoveredLine(r: TidyRuleCovered): string {
  return `- ${r.path} ｜ ${r.reasons}`;
}

/**
 * 组装整理任务说明（**纯函数**，可单测）。
 *
 * 结构：任务定位 → 两段式做法 → 候选元数据 → 规则层已覆盖 → 预算与铁律 →
 * 提案种类与字段 → 提交方式。
 */
export function buildTidyPrompt(opts: TidyPromptOptions): string {
  const readMaxFiles =
    opts.trigger === 'deep' ? SPACE_AI_READ_MAX_FILES_DEEP : SPACE_AI_READ_MAX_FILES;

  const lines: string[] = [];
  lines.push(`【任务 · ${TIDY_TRIGGER_LABELS[opts.trigger]}】runId=${opts.runId}`);
  lines.push('');
  lines.push(
    `你在整理用户的「空间」（默认知识库，根目录 ${opts.rootPath}）。` +
      (opts.model ? `本次执行模型：${opts.model}（提交时作为 model 参数原样带上）。` : ''),
  );
  lines.push('');
  lines.push('本轮**先浅后深**，分两段做：');
  lines.push('');
  lines.push('## 第一段 · 浅处理（文件层面，**不读内容**）');
  lines.push(
    '下面每个文件只有元数据（路径 / 大小 / 多久没改 / 标签 / 链接数 / 是否临时目录）。' +
      '据此判断**文件层面**的去留：',
  );
  lines.push('- 明显该清掉的（临时目录产物、一次性实验、明显重复的草稿）⇒ 提 `trash-files`');
  lines.push('- 拿不准、**必须看内容**才能判断的 ⇒ 进入第二段');
  lines.push('- 其余 ⇒ 不提任何提案（不要为了凑数提）');
  lines.push('');
  lines.push('## 第二段 · 深处理（内容层面，**按需**读全文）');
  lines.push('对第一段里「拿不准」的文件，用 `space_read` 读内容再判断：');
  lines.push(
    `- **最多读 ${readMaxFiles} 个文件**，每次 ` +
      `\`space_read\` 必须带 \`maxBytes: ${SPACE_AI_READ_MAX_BYTES}\`（不带的会被当成读全文）`,
  );
  lines.push(
    '- 读完才提内容级提案：补标签（`add-tags`）、建主题页（`create-topic-page`）、' +
      '归并 / 重复 / 断链 / 孤立（仅提示）',
  );
  lines.push(
    '- ⚠️ 没读到内容就**不要**提内容级提案：你只有元数据时提「改写 / 润色正文」' +
      '等于让用户去改他自己没看过的东西。',
  );
  lines.push('');
  lines.push(`候选文件（${opts.files.length} 个，按「值得整理」排序）：`);
  for (const f of opts.files) lines.push(tidyFileLine(f));
  lines.push('');
  lines.push('## 预算与铁律');
  lines.push(
    `- 提案上限 ${SPACE_AI_MAX_PROPOSALS} 条；**拿不准的宁可不提**，不要提用户不会采纳的东西。`,
  );
  lines.push('- 🔒 成稿文件只能当锚点引用；任何会改动它的提案都会被服务端丢弃。');
  lines.push(
    '- ⛔ 本轮**只提案、不动文件**：你的工具面里**没有**写 / 删 / 改名 / bash ——' +
      '这不是提醒，是事实（所有落盘都由用户在整理面板逐条确认后才发生）。',
  );
  lines.push('- `files` 里的路径必须真实存在于候选清单（`create-topic-page` 的新路径除外）。');
  lines.push('');
  lines.push('## 提案种类（kind 必须逐字一致）');
  lines.push(
    '- `trash-files`（可执行）：把这些文件**移入垃圾箱**（30 天内可还原，**不是**永久删除）。' +
      '`files` 填路径数组，`payload` 留空 `{}`。',
  );
  lines.push('- `add-tags`（可执行）：为文件补标签。payload: `{ "tags": ["…"] }`');
  lines.push(
    '- `create-topic-page`（可执行）：新建主题摘要页。' +
      'payload: `{ "path": "某目录/某主题.md", "title": "…", "body": "…（≤4000 字）" }`，`files` 填新页 path',
  );
  lines.push(
    '- `fix-broken-link` / `merge-files` / `flag-duplicate` / `flag-orphan-topic`' +
      '（仅提示，不自动执行）',
  );
  lines.push('');
  lines.push(
    '每条提案字段：`{ "kind", "title"(≤120字), "reason"(≤500字), "files": ["空间内相对路径"], "payload": {…} }`。' +
      '`reason` 要让用户 5 秒内能决定接受还是忽略。',
  );
  lines.push('');
  lines.push('## 提交方式');
  lines.push(
    `完成后调用 \`space_tidy_submit\`，\`runId="${opts.runId}"\`，\`proposals\` 传全部提案` +
      (opts.model ? `，\`model\` 传 "${opts.model}"` : '') +
      '。',
  );
  lines.push(
    '没有值得提案的内容时，也**必须**调用它提交空数组 —— 那表示「审查完成、空间干净」。' +
      '提交成功后，用 2~4 句话总结你的结论即可结束。',
  );

  // ⭐⭐ 真机 2026-12-08：整份说明必须留在体积预算内（否则本地模型直接报上下文溢出）。
  //   候选清单已经由 `spaceAiRunBegin` 按预算裁过；这里再给「规则层已覆盖」留一份余量，
  //   **超出就少列**（它只是「别重复提案」的提示，列不全不影响正确性）。
  const fixedChars = lines.join('\n').length;
  const ruleCovered = takeWithinPromptBudget(
    opts.ruleCovered ?? [],
    (r) => ruleCoveredLine(r).length + 1,
    TIDY_RULE_COVERED_MAX,
    Math.max(0, SPACE_AI_PROMPT_MAX_CHARS - fixedChars),
  );
  if (ruleCovered.length > 0) {
    // 插回「候选文件」段之后、预算段之前（保持阅读顺序）
    const at = lines.indexOf('## 预算与铁律');
    const block = [
      `规则层已覆盖（${ruleCovered.length} 个，**不要重复提案**）：`,
      ...ruleCovered.map(ruleCoveredLine),
      '',
    ];
    lines.splice(at < 0 ? lines.length : at, 0, ...block);
  }
  return lines.join('\n');
}
