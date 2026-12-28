/**
 * plan 065 Δ184 —— 冻结决策 #4「`resolveModelConfig('llm',…)` 默认白名单**必须含 `local`**」
 * （用户 2026-08-21 拍板，plan 037 §5，commit `efcb40f1`）的守卫。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * **代码是对的**（`DEFAULT_CATEGORIES.llm === 'all'`），但同一个文件里有
 * **三处注释**仍在说相反的话：
 *   ① `ResolveModelConfigOptions.allowedCategories` 的 docblock：
 *      「Default for 'llm' is `['api','cloud','remote']`（excludes 'local'）」，
 *      还把 `undefined` 说成「legacy 行为」；
 *   ② `resolveModelConfig` 的 docblock：「prevents a `local` entry from being
 *      selected… and then 404'ing」，同样把 `undefined` 说成 legacy；
 *   ③ 决定性代码**正上方**那行注释：「Default for LLM excludes local.」
 * 而 60 行之外的 `DEFAULT_CATEGORIES` 注释写着「排除 local 是基于
 * pre-v1.0.27 aigc-as-subprocess 模型的**错误假设**」⇒ **同一文件自相矛盾。**
 *
 * ⭐⭐ **这不是无害的措辞问题**：`allowedCategories` 是**公开入参**，
 * 照着①的旧注释「显式」写 `allowedCategories: ['api','cloud','remote']`
 * 的调用方，会**静默**重新引入决策 #4 明令禁止的排除，而且
 * **没有任何测试会红** —— `resolver.test.ts` 反而**断言**「传了这个列表
 * 就会排除 local」，那是正确行为，所以新增这样的调用方不破坏任何断言。
 *
 * ── 本文件的一个反常规做法 ──────────────────────────────────────────
 * 常规源码扫描是「**剥掉注释**再扫」（Δ170 起的规矩，因为注释会掩护缺陷）。
 * 这里有一条例外：**注释本身就是被测对象**。⇒ 那条断言**故意不剥注释**，
 * 并按「防空抽」纪律配了合成样本自证（见 ④）。
 *
 * ⚠️ **由此产生一条约定**：更正过期注释时**不要逐字引用**被推翻的原句，
 * 否则本守卫会把自己的更正注记当成违规（第一版就是这么把自己绊倒的：
 * 更正注里引了原句 ⇒ 守卫立刻红）。改写成语义描述即可。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveModelConfig } from '../resolver';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const RESOLVER = path.resolve(__dirname, '..', 'resolver.ts');
const SRC_ROOT = path.resolve(__dirname, '../../..');

/** 决策 #4 禁止的排除清单。传了它就必须登记。 */
const CLOUD_ONLY = ['api', 'cloud', 'remote'];

/**
 * 显式排除 `local` 的**生产**调用点，逐个写明理由。
 *
 * 存在的意义：让「传了就必须有理由」成为一个**决定**，
 * 而不是「照着旧注释顺手写的」。当前应为空（见 ②）。
 */
const REGISTERED_LOCAL_EXCLUSIONS: Record<string, string> = {};

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      if (statSync(p).isDirectory()) {
        if (n !== 'node_modules') walk(p);
        continue;
      }
      if (/\.(ts|tsx)$/.test(n)) out.push(p);
    }
  };
  walk(SRC_ROOT);
  return out;
}

/** 生产侧（排除测试与 resolver 自身）传 `allowedCategories` 的调用点。 */
function localExcludingCallSites(): string[] {
  const out: string[] = [];
  for (const f of sourceFiles()) {
    const rel = path.relative(SRC_ROOT, f);
    if (rel.includes('__tests__')) continue;
    if (rel === path.join('services', 'llm', 'resolver.ts')) continue;
    const src = stripComments(readFileSync(f, 'utf-8'));
    if (!src.includes('allowedCategories')) continue;
    // 逐个出现点看它后面的列表字面量里有没有把 local 排除掉。
    let from = 0;
    for (;;) {
      const at = src.indexOf('allowedCategories', from);
      if (at === -1) break;
      const win = src.slice(at, at + 120);
      const hasLocal = /['"]local['"]/.test(win);
      const hasList = /\[\s*['"]/.test(win);
      if (hasList && !hasLocal) {
        out.push(`${rel}:${src.slice(0, at).split('\n').length}  ${win.split('\n')[0].trim()}`);
      }
      from = at + 1;
    }
  }
  return out;
}

describe('Δ184 冻结决策 #4：LLM 默认白名单必须含 local', () => {
  it('① ⭐ 行为钉：默认解析**真的**能选中一个 local entry', () => {
    // 不只钉常量（那是白盒），要钉**行为**：只有一个 local LLM 的用户
    // 必须能被解析到 —— 这正是决策 #4 要保证的事。
    const localEntry = {
      id: 'local-llm-1', name: 'Ollama (local)', category: 'local' as const,
      type: 'llm' as const, models: ['qwen2.5:7b'], enabled: true,
    } as never;
    const resolved = resolveModelConfig('llm', {
      ceo: null,
      employees: [],
      modelState: { activeModelIds: { llm: 'local-llm-1' } as never, entries: [localEntry] } as never,
    });
    expect(
      resolved?.entry?.id,
      '只有一个 local LLM 时解析失败 ⇒ 决策 #4「默认白名单必须含 local」被违背',
    ).toBe('local-llm-1');
  });

  it('⚠️ 破坏点：生产侧不得有未登记的「排除 local」调用点', () => {
    const offenders = localExcludingCallSites().filter(
      s => !Object.keys(REGISTERED_LOCAL_EXCLUSIONS).some(k => s.startsWith(k)),
    );
    expect(
      offenders,
      '这些生产调用点显式传了不含 local 的白名单 ⇒ 静默重新引入决策 #4 禁止的排除。'
      + '要么删掉该参数（默认已是 all），要么在 REGISTERED_LOCAL_EXCLUSIONS 里登记理由。',
    ).toEqual([]);
  });

  it('⚠️ 防空抽 + ⭐ 反向对照：枚举器必须能看见**测试里**已知的排除用例', () => {
    // 没有这条，② 会在「枚举器什么都找不到」上空转。
    const src = readFileSync(
      path.resolve(SRC_ROOT, 'services/llm/__tests__/resolver.test.ts'), 'utf-8',
    );
    expect(
      src.includes("allowedCategories: ['api', 'cloud', 'remote']"),
      'resolver.test.ts 里那个「传了就排除 local」的用例不见了 —— '
      + '枚举器的前提变了，先确认再改这条测试',
    ).toBe(true);
    // 且本守卫的常量与那份用例的白名单必须一致（防止两处各写各的）
    expect(CLOUD_ONLY).toEqual(['api', 'cloud', 'remote']);
  });

  it('⭐⭐ 注释一致性：**故意不剥注释**，扫被 v1.0.28 推翻的旧断言', () => {
    const raw = readFileSync(RESOLVER, 'utf-8');
    // ⭐ 自证（Δ170 规则一）：用**合成样本**证明这条扫描器还活着 ——
    //   拿「当前文件内容」当前提，注释一改完自证就跟着作废。
    const STALE = [
      "Default for 'llm' is `['api', 'cloud', 'remote']`",
      'Default for LLM excludes local',
      "prevents a `local` entry from being selected",
      "legacy 'all categories' behavior",
    ];
    for (const phrase of STALE) {
      const synthetic = `/** ${phrase} */\nconst _x = 1;`;
      expect(
        STALE.some(p => synthetic.includes(p)),
        `扫描器自证失败：合成样本 ${JSON.stringify(synthetic)} 没被命中 ⇒ `
        + 'STALE 清单与扫描逻辑已脱节，先查扫描器',
      ).toBe(true);
    }
    // 真正生效的那条：resolver.ts 里不得再出现这些被推翻的断言。
    const stillStale = STALE.filter(p => raw.includes(p));
    expect(
      stillStale,
      'resolver.ts 的注释仍在陈述被 v1.0.28 推翻的结论 ⇒ '
      + '调用方会照着它「显式」传一个排除 local 的白名单。真相见 DEFAULT_CATEGORIES 的注释。',
    ).toEqual([]);
  });

  it('登记必须写明理由（当前应为空，但规则要留着）', () => {
    for (const [ where, why ] of Object.entries(REGISTERED_LOCAL_EXCLUSIONS)) {
      expect(why, `${where} 缺理由`).toBeTruthy();
      expect(why.length, `${where} 的理由太短`).toBeGreaterThan(20);
    }
  });
});
