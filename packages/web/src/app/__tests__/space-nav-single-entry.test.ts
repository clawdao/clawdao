/**
 * space-nav-single-entry.test.ts —— plan 166 W1-7「左侧导航只有『空间』一个入口」（2026-12-06）。
 *
 * plan §2 D10 / §9 Q3（用户 2026-12-05 裁决）：「空间」+「文件」+ 独立「知识库」三处合并为一个「空间」。
 *
 * ⭐ 取证结论（2026-12-06 实测，不是照抄 plan）：
 *   · 真实侧栏（`App.tsx`）**本来就只有**一个 `label: '空间'`（key `files`），从来没有过
 *     「文件」或独立「知识库」入口（`git log -S"key: 'knowledge'" -- App.tsx` 无命中）；
 *   · plan D10 点名的 `AppLayout.tsx:28`「文件」是**死代码** —— 全仓零 import（`app/index.ts` 的
 *     `export * from './AppLayout'` 也没有任何消费者），它声称的「文件 / 知识库」两个入口
 *     用户从来没见过；
 *   · `activeView === 'knowledge'` 分支存在但**没有任何入口能到达** ⇒ `KnowledgePanel` 一直不可达
 *     （**既有状态**，W1-7 不动它 —— 见 plan §4.14）。
 *     ⭐ 2026-12-07 / plan 167 W0-4：该死分支连同 `components/KnowledgeBase/` 整个簇已删除
 *     （`ViewType` 里的 `'knowledge'` 也一并摘掉）⇒ 上面这条取证已过期，本守卫的断言不受影响。
 *
 * 所以 W1-7 的实质是：删掉那套**与裁决矛盾的死导航**，并把「只有一个空间入口」变成会红的守卫。
 * 同时钉住「记忆入口仍在」—— 合并导航最容易顺手把记忆弄丢（A4）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { stripSourceComments } from '../../test-utils/stripSourceComments';

const APP_DIR = path.resolve(__dirname, '..'); // packages/web/src/app
const WEB_SRC = path.resolve(APP_DIR, '..'); // packages/web/src

const APP_SRC = stripSourceComments(readFileSync(path.join(WEB_SRC, 'App.tsx'), 'utf8'));
const BARREL_SRC = stripSourceComments(readFileSync(path.join(APP_DIR, 'index.ts'), 'utf8'));
const CAP_SRC = stripSourceComments(
  readFileSync(path.join(WEB_SRC, 'apps/capabilities/capabilities-page.tsx'), 'utf8'),
);

/**
 * 取出 `App.tsx` 侧栏那个 nav 数组（`{ key: 'stage' …` 到 `].map((item) => {` 之间）。
 *
 * ⭐ 只在这个块里断言「没有文件 / 知识库」，不在整个 `App.tsx` 里断言 ——
 * `FileManager` 工具条的「文件」是**浏览模式页签**（阅读 / 文件 / 图谱），不是导航入口，
 * 两者不该互相误伤。
 */
function extractNavBlock(src: string): string {
  const start = src.indexOf("{ key: 'stage' as ViewType, label: '老板'");
  const end = src.indexOf('].map((item) => {', start);
  if (start === -1 || end === -1 || end < start) return '';
  return src.slice(start, end);
}

function countOf(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n += 1;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

describe('左侧导航：只有「空间」一个入口（D10 / Q3）', () => {
  it('nav 块真的取到了（守卫自己没瞎）', () => {
    expect(extractNavBlock(APP_SRC)).not.toBe('');
  });

  it('⭐ 「空间」恰好一个，且就是 key files', () => {
    const nav = extractNavBlock(APP_SRC);
    expect(countOf(nav, "label: '空间'")).toBe(1);
    expect(nav).toContain("{ key: 'files' as ViewType, label: '空间'");
  });

  it('⭐ 没有「文件」入口', () => {
    expect(extractNavBlock(APP_SRC)).not.toContain("label: '文件'");
  });

  it('⭐ 没有独立的「知识库」入口', () => {
    const nav = extractNavBlock(APP_SRC);
    expect(nav).not.toContain("label: '知识库'");
    expect(nav).not.toContain("key: 'knowledge'");
  });

  it('⭐ 既有入口一个都没少（不减少功能）', () => {
    const nav = extractNavBlock(APP_SRC);
    for (const key of [
      'stage',
      'sessions',
      'taskCenter',
      'files',
      'capabilities',
      'apps',
      'discover',
    ]) {
      expect(nav).toContain(`key: '${key}'`);
    }
  });
});

describe('死掉的第二套导航已清除（单一机制）', () => {
  it('⭐ app/AppLayout.tsx 已删除', () => {
    expect(existsSync(path.join(APP_DIR, 'AppLayout.tsx'))).toBe(false);
  });

  it('⭐ app 桶文件不再导出它（否则 tsc 会指向不存在的模块）', () => {
    expect(BARREL_SRC).not.toContain('AppLayout');
  });
});

describe('记忆入口仍在（A4：合并导航不许把记忆弄丢）', () => {
  it('⭐ 能力页仍有「记忆」页签', () => {
    expect(CAP_SRC).toContain("{ key: 'memory' as TabType, label: '记忆'");
  });

  it('⭐ 且真的渲染 v2 MemoryTab（不是空壳页签）', () => {
    expect(CAP_SRC).toContain("from '../knowledge/components/MemoryTab/index.js'");
    expect(CAP_SRC).toContain('<MemoryTab />');
  });
});

describe('守卫自测', () => {
  it('⭐ 剥注释有效：注释里的 label 不算数', () => {
    const sample = "// { key: 'files', label: '空间' }\nconst real = { key: 'files', label: '空间' };";
    const stripped = stripSourceComments(sample);
    expect(countOf(stripped, "label: '空间'")).toBe(1);
    expect(stripped).toContain("const real = { key: 'files', label: '空间' };");
  });

  it('⭐ 计数工具有效（同一串出现两次要数出 2）', () => {
    expect(countOf("a 'x' b 'x'", "'x'")).toBe(2);
    expect(countOf('no match here', "'x'")).toBe(0);
  });
});
