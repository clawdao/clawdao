/**
 * src/server/scripts/space-ai-classify.mjs —— plan 166 W2-3 **L2 轻量分类**的模型调用。
 *
 * ## 它做什么（只有一件事）
 *
 * 把 sidecar `space_ai_classify_begin` 准备好的候选（标题 / 大纲 / 标签 / **开头一段**）
 * 交给模型，把模型回来的分类**原样**交回去（`{ items, usage, notes }`）。
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **不落盘、不入库**：校验与入库在 `commands/space-ai-classify.ts`
 *    （`space_ai_classify_finish` 逐条校验：路径必须在本次候选快照里 / 哈希没变 /
 *    分类在白名单 / 摘要非空且不超长）。本脚本**不许**自己判断「这条能不能用」。
 * 2. **没有凭据就跳过**（`skipped: no-credentials`），不去打硬编码的默认端点
 *    （与 `space-ai-organize.mjs` / `daily-consolidate.mjs` 同款）。
 * 3. **`usage` 缺失就是 `null`**：上游 provider 不一定回报消耗
 *    ⇒ **不许写 0 冒充「没消耗」**。
 *
 * @module server/scripts/space-ai-classify
 */

import { readFile } from 'node:fs/promises';
import { resolveSkillPath } from './skill-path.mjs';
import { parseJsonRobust } from './json-recovery.mjs';
import { llmHeaders, resolveLlmEndpoint } from './llm-auth.mjs';

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_PROVIDER = 'anthropic';
const LLM_ENDPOINT = resolveLlmEndpoint();

let _skillBodyCache = null;
async function loadSkillBody() {
  if (_skillBodyCache) return _skillBodyCache;
  const raw = await readFile(resolveSkillPath('space-ai-classify.skill.md'), 'utf-8');
  const m = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  _skillBodyCache = m ? m[1].trim() : raw.trim();
  return _skillBodyCache;
}

/**
 * 再压一层：只留模型判断需要的字段。
 *
 * ⚠️ 截断长度**读 `input.budget`**（sidecar 是唯一真值），不写死 ——
 * 否则预算改了脚本还按旧长度截，喂给模型的东西与 sidecar 以为的不一致。
 */
function compact(file, budget) {
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const arr = (v, max, each) =>
    Array.isArray(v) ? v.slice(0, max).map((x) => str(x, each)) : [];
  return {
    path: str(file.path, 200),
    title: str(file.title, 120),
    headings: arr(file.headings, budget.maxHeadings, 80),
    tags: arr(file.tags, budget.maxTags, 32),
    excerpt: str(file.excerpt, budget.excerptChars),
  };
}

const DEFAULT_BUDGET = { maxHeadings: 8, maxTags: 8, excerptChars: 400, maxOutputTokens: 2000 };

export async function main(input) {
  if (!input || typeof input !== 'object') {
    return { items: [], usage: null, notes: 'empty input' };
  }
  const files = Array.isArray(input.files) ? input.files : [];
  if (files.length === 0) {
    return { items: [], usage: null, notes: 'no-files' };
  }
  if (!input.apiKey && !input.provider && !input.model) {
    return { items: [], usage: null, notes: 'skipped: no-credentials' };
  }

  const rawBudget = input.budget && typeof input.budget === 'object' ? input.budget : {};
  const budget = {
    maxHeadings:
      typeof rawBudget.maxHeadings === 'number' ? rawBudget.maxHeadings : DEFAULT_BUDGET.maxHeadings,
    maxTags: typeof rawBudget.maxTags === 'number' ? rawBudget.maxTags : DEFAULT_BUDGET.maxTags,
    excerptChars:
      typeof rawBudget.excerptChars === 'number'
        ? rawBudget.excerptChars
        : DEFAULT_BUDGET.excerptChars,
    maxOutputTokens:
      typeof rawBudget.maxOutputTokens === 'number'
        ? rawBudget.maxOutputTokens
        : DEFAULT_BUDGET.maxOutputTokens,
  };

  const skill = await loadSkillBody();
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
    // ⭐ 解析不出来 = 这次运行**失败**，不是「分类完了但没有结果」（与 L4 同款）。
    return { items: [], usage, error: 'unable to parse LLM response', _raw: text.slice(0, 500) };
  }
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  return {
    items,
    usage,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
  };
}
