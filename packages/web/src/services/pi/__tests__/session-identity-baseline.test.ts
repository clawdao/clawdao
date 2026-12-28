/**
 * src/services/pi/__tests__/session-identity-baseline.test.ts
 *
 * v1.0.32 / plan 070 W0 —— **前端侧「身份拼接点」的基线守卫**。
 *
 * ## 为什么前端也需要一条守卫
 *
 * 2026-10-24 取证：前端用 `grep 'clawdao:ceo'` 能数出 **105 处**，
 * 但**剥掉注释**后只剩 **5 个文件 / 10 处** ——
 * ⇒ 95 处是「注释里解释历史」的文字，**不是代码**。
 *
 * ⭐ 于是这条守卫数的是**剥注释后**的真实拼接点，
 *   并把它**冻住（不许增长）**：
 *   · W3（前端切新身份）逐步降到 **0**；
 *   · 每降一处就下调本文件的基线常量 ⇒ 断言始终**紧贴现状**。
 *
 * ⭐ 为什么不能一上来就要求 0：
 *   plan 070 的 W3 要动 100+ 处调用点，W0 阶段要求归零会让守卫**长期红**
 *   ⇒ 守卫一旦长期红，就不再是量具，只是噪音。
 *
 * ## 与 sidecar 的 `strip-comments` 的关系
 *
 * 语义同源（去掉 `//` 行注释与 `/* *\/` 块注释，保留字符串），
 * 但这里**内联一份简化实现**（不解析字符串边界）：
 * 唯一影响是「URL 里的 `//`」会提前结束该行 ——
 * 而 `clawdao:ceo` 不会出现在 URL 里 ⇒ 对本守卫的计数**无影响**。
 * ⇒ 两边若漂移，表现为「基线对不上」⇒ 会被立刻发现。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** 剥注释（简化版：不解析字符串边界）。 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' = 'code';
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i += 1;
      continue;
    }
    if (c === '*' && next === '/') {
      state = 'code';
      i += 2;
      continue;
    }
    if (c === '\n') out += c;
    i += 1;
  }
  return out;
}

const SRC_DIR = join(import.meta.dirname, '..', '..', '..');

interface Hit {
  file: string;
  count: number;
}

function scanCeoConcatenations(): Hit[] {
  const hits: Hit[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        walk(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      if (/\.test\.(ts|tsx)$/.test(entry.name)) continue;
      const src = stripComments(readFileSync(join(dir, entry.name), 'utf-8'));
      const count = (src.match(/clawdao:ceo/g) ?? []).length;
      if (count > 0) hits.push({ file: rel ? `${rel}/${entry.name}` : entry.name, count });
    }
  };
  walk(SRC_DIR, '');
  return hits.sort((a, b) => b.count - a.count);
}

describe('G-S5 — 前端侧的「CEO 身份拼接点」基线（plan 070 §6）', () => {
  /**
   * ⭐ 基线 = **当前**真实值（剥注释后）⇒ 每降一处就下调 ⇒ 断言紧贴现状。
   *
   * 2026-10-24（W3 收敛后）：从 5 文件 / 10 处降到 **2 文件 / 4 处** ——
   * · `services/session/sessionIdentity.ts`（3 处）= **唯一来源**，应该在这儿；
   * · `employees/publish.ts`（1 处）= 演示命令文本 `echo clawdao:employee:noop`，
   *   **不是 key** ⇒ 保留（改了会变示例输出）。
   *
   * ⇒ 目标（W3 收尾）：只剩唯一来源 ⇒ 也就是 1 文件 / 3 处。
   */
  const BASELINE_FILES = 2;
  const BASELINE_OCCURRENCES = 4;

  /** 唯一来源（规则只能在这儿）。 */
  const IDENTITY_SOURCE = 'services/session/sessionIdentity.ts';

  it('⭐ CEO 身份拼接点不许增长', () => {
    const hits = scanCeoConcatenations();
    const total = hits.reduce((a, b) => a + b.count, 0);
    expect(
      hits.length,
      `前端 CEO 拼接点涨到 ${hits.length} 个文件（基线 ${BASELINE_FILES}）:\n` +
        hits.map((h) => `  ${h.count}  ${h.file}`).join('\n') +
        '\n⇒ plan 070：新增身份拼接必须先问「这是身份问题还是能力问题？」',
    ).toBeLessThanOrEqual(BASELINE_FILES);
    expect(
      total,
      `前端 CEO 拼接点涨到 ${total} 处（基线 ${BASELINE_OCCURRENCES}）:\n` +
        hits.map((h) => `  ${h.count}  ${h.file}`).join('\n'),
    ).toBeLessThanOrEqual(BASELINE_OCCURRENCES);
  });

  it('⭐ 新形态 `clawdao:session:` 只许出现在**唯一来源**里（不许半吊子引入）', () => {
    // 引入一半的新形态 = 两套体系同时在跑 ⇒ 比旧的一套还糟。
    // ⭐ 但**定义**（前缀常量）必须住在唯一来源里 ⇒ 排除该文件。
    let newForm = 0;
    const offenders: string[] = [];
    const walk = (dir: string, rel: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules') continue;
          walk(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (/\.test\.(ts|tsx)$/.test(entry.name)) continue;
        const fileRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (fileRel === IDENTITY_SOURCE) continue; // ⭐ 唯一来源里的定义是合法的
        const src = stripComments(readFileSync(join(dir, entry.name), 'utf-8'));
        const n = (src.match(/clawdao:session:/g) ?? []).length;
        if (n > 0) {
          newForm += n;
          offenders.push(`${fileRel}: ${n}`);
        }
      }
    };
    walk(SRC_DIR, '');
    expect(
      newForm,
      '前端出现了 `clawdao:session:`（唯一来源之外）⇒ 新形态只落了一半（两套体系并行）' +
        '⇒ 必须整体切：\n  - ' +
        offenders.join('\n  - '),
    ).toBe(0);
  });
});
