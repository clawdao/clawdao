import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  GATEWAY_ERROR_REASONS,
  GATEWAY_BUBBLE_COPY,
  type LlmSetupReason,
} from '../llmSetupPrompt';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

/**
 * Δ68：每个**能被返回**的 reason 都必须有气泡文案 —— 且清单是**推导**出来的。
 *
 * ── 这次漏掉的是什么 ────────────────────────────────────────────────────
 *   `no-api-key` 是唯一一个有服务端发出点（`invalid_api_key`，4 处）
 *   却没在 `GATEWAY_BUBBLE_COPY` 登记的 reason，于是它落到调用点的 `??` 兜底上；
 *   而 `SessionPanel` 的兜底写的是「❌ 模型尚未配置，已为你打开配置引导。」
 *   → 凭证失效被说成模型没配。模型是配好的，凭证才是问题。
 *
 * ── 为什么 Δ65 的守卫没拦住（这才是重点） ────────────────────────────────
 *   Δ65 的接线守卫禁的是**精确字符串** `尚未配置可用的大模型，已为你打开配置引导`。
 *   而 SessionPanel 写的是**近似但不同**的一句 `模型尚未配置，已为你打开配置引导` ——
 *   精确匹配放行了它。
 *   → **一个只会匹配字面量的守卫，挡不住同义的另一种说法。**
 *   下面第 2 条断言改成**模式**匹配，就是为了不再依赖「有没有人记得登记这一句」。
 *
 * ── 为什么清单要推导，不要手写 ────────────────────────────────────────────
 *   Δ51 / Δ65 都用过手写清单（`ALL_REASONS`），而这次漏的恰恰是清单的盲区：
 *   手写清单只会包含「写它的人当时想到的 reason」。
 *   所以下面从**源码**里 `return '<字面量>'` 抽出全部 reason 自动码，
 *   再并上 `GATEWAY_ERROR_REASONS` 的值域 —— 新增 reason 而忘了写文案，这里会先红。
 */

// __dirname = src/services/llm/__tests__ → 上溯三级才是 src/
const SRC_ROOT = path.resolve(__dirname, '..', '..', '..');
const PROMPT_SRC = path.resolve(SRC_ROOT, 'services/llm/llmSetupPrompt.ts');


/** 递归收集 .ts/.tsx（跳过测试与 node_modules），供「全仓扫调用点」用。 */
function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 从 llmSetupPrompt.ts 源码里抽出所有 `return '<snake_case 字面量>';`。
 * 这些就是分类器**实际可能返回**的 reason —— 比任何手写清单都完整。
 */
function reasonsReturnableFromSource(): Set<string> {
  const src = stripComments(fs.readFileSync(PROMPT_SRC, 'utf8'));
  const found = new Set<string>();
  // 只认形如 `return 'no-api-key';` 的**独立** return 语句，
  // 避免把对象字面量里的 `key: 'value'` 误当成返回码。
  const re = /^\s*return\s+'([a-z][a-z0-9-]*)';\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) found.add(m[1]);
  return found;
}

describe('Δ68 气泡文案覆盖：每个能返回的 reason 都必须有一句不甩锅的文案', () => {

  it('⚠️ 破坏点：分类器能返回的每个 reason 都必须在 GATEWAY_BUBBLE_COPY 里有文案', () => {
    // 推导集 = 源码里 return 出来的字面量 ∪ 错误码映射的值域
    const reachable = reasonsReturnableFromSource();
    for (const reason of Object.values(GATEWAY_ERROR_REASONS)) reachable.add(reason);

    // 探针自检：推导集不能是空的，否则本条会「因为扫不到东西」而假绿。
    expect(reachable.size, '推导集为空 —— 说明 return 抽取的正则失配了，本条会假绿')
      .toBeGreaterThanOrEqual(8);

    const missing = [...reachable].filter(r => !(r in GATEWAY_BUBBLE_COPY));
    expect(missing, `这些 reason 能被返回却没有气泡文案：${missing.join(', ')}`).toEqual([]);
  });

  it('⚠️ 破坏点：任何调用点的兜底文案都不得把失败说成「模型/Key 没配置」', () => {
    // 模式而非精确字符串 —— Δ65 就是栽在精确匹配放行了近似变体上。
    const blamePatterns = [
      /尚未配置/, /还没配置/, /没有可用.*模型/, /模型.{0,4}未配置/,
      /未配置.{0,4}模型/, /还没.{0,2}配/,
    ];
    // 扫描全仓所有 `GATEWAY_BUBBLE_COPY[...] ?? '...'` 的兜底
    const callSites: string[] = [];
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const text = stripComments(fs.readFileSync(file, 'utf8'));
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('GATEWAY_BUBBLE_COPY[')) return;
        // 同一行里 `??` 之后的那个字符串字面量就是兜底
        const after = line.split('??')[1];
        if (!after || !/['`]/.test(after)) return;
        for (const re of blamePatterns) {
          if (re.test(after)) {
            callSites.push(`${path.relative(SRC_ROOT, file)}:${i + 1}  ${line.trim()}`);
          }
        }
      });
    }
    expect(callSites, `这些调用点的兜底文案把失败甩给了「没配置」：\n${callSites.join('\n')}`)
      .toEqual([]);
  });

  it('⚠️ 破坏点：no-api-key 必须在文案里说「凭证」，不能说「模型」', () => {
    // 这条是本次缺陷的具体钉子：即使有人把上面两条守卫的清单改漏，
    // 这一条仍会挡住「凭证失效 → 说模型没配」这个**已发生过**的错误。
    expect(GATEWAY_BUBBLE_COPY['no-api-key']).toBeTruthy();
    expect(GATEWAY_BUBBLE_COPY['no-api-key']).not.toMatch(/模型/);
    expect(GATEWAY_BUBBLE_COPY['no-api-key']).toMatch(/凭证/);
  });

  it('⚠️ 破坏点：文案里出现「平台侧 / 你的配置不需要改动」的那几条不得说「你配错了」', () => {
    // 失败不背锅：这三类是「用户做什么都没用」，文案里出现「配置」二字就是误导。
    for (const reason of [ 'gateway-unavailable', 'unknown', 'gateway-not-in-rollout' ] as LlmSetupReason[]) {
      const copy = GATEWAY_BUBBLE_COPY[reason];
      expect(copy, `${reason} 缺文案`).toBeTruthy();
      expect(copy, `${reason} 的文案把责任指向了用户配置：${copy}`)
        .not.toMatch(/请(重新)?配置|去配置|你的配置有误/);
    }
  });
});
