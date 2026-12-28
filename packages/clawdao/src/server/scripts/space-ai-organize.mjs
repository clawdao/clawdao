/**
 * src/server/scripts/space-ai-organize.mjs —— plan 166 W2-6 **L4 AI 整理**的模型调用。
 *
 * ## 它做什么（只有一件事）
 *
 * 把 sidecar `space_ai_run_begin` 准备好的**索引元数据 + 短摘要**交给模型，
 * 把模型回来的提案**原样**交回去（`{ proposals, usage, notes }`）。
 *
 * ⭐ v1.0.38 / plan 166 W2-3：**L3 深度整理复用本脚本** —— `input.mode === 'deep'`
 *   时换用 `space-ai-deep.skill.md`。输入预算**读 `input.budget`**（sidecar 是唯一真值），
 *   不写死：否则 deep 的宽预算会被这里的旧常量悄悄削回去。
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **不落盘、不入库**：校验与入库在 `commands/space-ai-organize.ts`
 *    （`space_ai_run_finish` 逐条校验：kind 白名单 / 文件必须在索引里 / 成稿只读 / 去重）。
 *    本脚本**不许**自己判断「这条能不能用」—— 那会变成第二套口径。
 * 2. **没有凭据就跳过**（`skipped: no-credentials`），不去打硬编码的默认端点
 *    （与 `daily-consolidate.mjs` / `memory-extract.mjs` 同款）。
 * 3. **`usage` 缺失就是 `null`**：上游 provider 不一定回报消耗
 *    ⇒ **不许写 0 冒充「没消耗」**（服务端 `tokens_used` 可为 NULL 就是为它留的）。
 *
 * @module server/scripts/space-ai-organize
 */

import { readFile } from 'node:fs/promises';
import { resolveSkillPath } from './skill-path.mjs';
import { parseJsonRobust } from './json-recovery.mjs';
import { llmHeaders, resolveLlmEndpoint } from './llm-auth.mjs';

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_PROVIDER = 'anthropic';
const LLM_ENDPOINT = resolveLlmEndpoint();

/** `input.budget` 缺失时的兜底（= sidecar 的标准档；deep 一定带 budget）。 */
const DEFAULT_BUDGET = {
  summaryChars: 160,
  maxHeadings: 5,
  maxLinks: 8,
  maxTags: 8,
  maxOutputTokens: 4000,
};

const _skillBodyCache = new Map();
async function loadSkillBody(skillFile) {
  const hit = _skillBodyCache.get(skillFile);
  if (hit) return hit;
  const raw = await readFile(resolveSkillPath(skillFile), 'utf-8');
  const m = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  const body = m ? m[1].trim() : raw.trim();
  _skillBodyCache.set(skillFile, body);
  return body;
}

/** 再压一层：只留模型判断需要的字段（长度**读 budget**，不写死）。 */
function compact(file, budget) {
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const arr = (v, max, each) =>
    Array.isArray(v) ? v.slice(0, max).map((x) => str(x, each)) : [];
  return {
    path: str(file.path, 200),
    title: str(file.title, 120),
    summary: str(file.summary, budget.summaryChars),
    headings: arr(file.headings, budget.maxHeadings, 80),
    tags: arr(file.tags, budget.maxTags, 32),
    links: arr(file.links, budget.maxLinks, 120),
    rating: typeof file.rating === 'string' ? file.rating : null,
    readOnly: file.readOnly === true,
  };
}

function resolveBudget(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback);
  return {
    summaryChars: num(b.summaryChars, DEFAULT_BUDGET.summaryChars),
    maxHeadings: num(b.maxHeadings, DEFAULT_BUDGET.maxHeadings),
    maxLinks: num(b.maxLinks, DEFAULT_BUDGET.maxLinks),
    maxTags: num(b.maxTags, DEFAULT_BUDGET.maxTags),
    maxOutputTokens: num(b.maxOutputTokens, DEFAULT_BUDGET.maxOutputTokens),
  };
}

export async function main(input) {
  if (!input || typeof input !== 'object') {
    return { proposals: [], usage: null, notes: 'empty input' };
  }
  const files = Array.isArray(input.files) ? input.files : [];
  if (files.length === 0) {
    return { proposals: [], usage: null, notes: 'no-files' };
  }
  if (!input.apiKey && !input.provider && !input.model) {
    return { proposals: [], usage: null, notes: 'skipped: no-credentials' };
  }

  const budget = resolveBudget(input.budget);
  // ⭐ deep ⇒ 另一份 skill（与 sidecar `budgetForTrigger` 的 mode 同源）
  const skillFile =
    input.mode === 'deep' ? 'space-ai-deep.skill.md' : 'space-ai-organize.skill.md';
  const skill = await loadSkillBody(skillFile);
  const userPayload = JSON.stringify({ files: files.map((f) => compact(f, budget)) }, null, 2);

  const response = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: llmHeaders(input, LLM_ENDPOINT),
    body: JSON.stringify({
      provider: input.provider ?? DEFAULT_PROVIDER,
      model: input.model ?? DEFAULT_MODEL,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      api: input.api,
      messages: [
        { role: 'system', content: skill },
        { role: 'user', content: userPayload },
      ],
      temperature: 0.1,
      maxTokens: budget.maxOutputTokens,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`LLM call failed: HTTP ${response.status} ${text.slice(0, 200)}`);
  }
  const body = await response.json();
  if (body && body.success === false) {
    throw new Error(`LLM call failed: ${body.error ?? 'unknown'}`);
  }
  const text = typeof body.text === 'string' ? body.text : '';

  // ⚠️ 上游没回报就是 null —— 不写 0
  const rawUsage = body && typeof body.usage === 'object' && body.usage ? body.usage : null;
  const usage =
    rawUsage && typeof rawUsage.totalTokens === 'number' && Number.isFinite(rawUsage.totalTokens)
      ? { totalTokens: rawUsage.totalTokens }
      : null;

  const parsed = parseJsonRobust(text);
  if (!parsed) {
    // ⭐ 解析不出来 = 这次运行**失败**，不是「整理完了但没有提案」。
    //   回 `error`（渲染侧据此把运行记成 failed，**并保留已消耗的 token**）——
    //   绝不返回「成功 + 空数组」：那会让用户以为「空间很干净」，而真相是模型白跑了一轮。
    return { proposals: [], usage, error: 'unable to parse LLM response', _raw: text.slice(0, 500) };
  }
  const proposals = Array.isArray(parsed.proposals) ? parsed.proposals : [];
  return {
    proposals,
    usage,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
  };
}
