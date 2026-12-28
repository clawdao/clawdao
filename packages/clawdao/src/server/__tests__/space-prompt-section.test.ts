/**
 * plan 166 W1-8 —— **空间段注入**守卫。
 *
 * ## 它守的是用户 2026-12-05 的原话
 *
 * 「把『空间』注入系统提示词，让用户在与 LLM 交互的时候，只要提到【空间】
 * 就知道是默认知识库的位置及相关规则，而不需要用户通过复制路径等方式与之沟通。」
 *
 * ## 覆盖
 *
 * 1. 段内含**真实**空间根绝对路径（临时 `CLAWDAO_APP_DATA_DIR` 实测，**不写死**）；
 * 2. **两个装配点都接**（静态判据 + 剥注释）—— 只改一个会静默失效（plan §1.8 ②）；
 * 3. 改空间根 ⇒ 段内容变 ⇒ **进指纹** ⇒ 会话重建（否则模型继续用旧根）；
 * 4. 段长度在预算内（§9.1 A5：除根路径外 ≤ 800 字符）；
 * 5. 段内含「不要向用户索要路径」；
 * 6. ⭐ **只写已落地能力**：垃圾箱 / 按内容检索 / **成稿只读**（W2-3/W2-4）已落地 ⇒ 可以写；
 *    向量·语义检索 / 自动整理（L1 是 UI 面板不是模型能力）/ 知识图谱 / 对外 MCP 未落地 ⇒ **不许出现**；
 *    W2-7 的两条新规则（检索优先 `space_search` / 成稿只读）必须在**必需行**里（根路径再长也不丢）；
 * 7. 段里承诺的 5 个工具**真的都有实现**，且段里写的「成稿只读」**真的被工具层强制**（假能力守卫）；
 * 8. 空间根不可用 ⇒ **不注入、且不抛**（提示词拼装失败不许让会话创建失败）。
 *
 * ⚠️ 静态扫描一律先剥注释（本仓已踩同款坑 3 次），且指纹正则里匹配源码字面转义
 * 必须写 `\\`（W0-5 实测：写成 `\n` 会让守卫恒绿）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { spaceSetRoot } from '../commands/space';
import {
  buildSpaceSection,
  resolveSpaceSection,
  SPACE_SECTION_MAX_CHARS,
  SPACE_TOOL_NAMES,
} from '../prompt/space-section';
import { SPACE_TOOL_EXECUTORS } from '../extensions/space-tools';
import { spaceIndexScan } from '../commands/space-index';
import { spaceRateFile } from '../commands/space-rating';
import { sessionFingerprint } from '../session-fingerprint';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-section-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('⭐ 空间段内容', () => {
  test('① 段内含**真实**空间根绝对路径（临时库实测，不写死）', () => {
    const root = join(base, 'my-space');
    spaceSetRoot({ rootPath: root });

    const section = resolveSpaceSection();
    expect(section).toContain(root);
    // 不是相对路径 / 不是默认家目录的硬编码
    expect(section).toContain('## 空间（用户的默认知识库）');
    // ⭐ 2026-12-06 用户确认：「知识库」与「空间」同指，同义词行必须一直在段内
    expect(section).toContain('「知识库」');
  });

  test('② 改空间根 ⇒ 段内容跟着变', () => {
    const a = join(base, 'space-a');
    const b = join(base, 'space-b');
    spaceSetRoot({ rootPath: a });
    const first = resolveSpaceSection();
    spaceSetRoot({ rootPath: b });
    const second = resolveSpaceSection();

    expect(first).toContain(a);
    expect(first).not.toContain(b);
    expect(second).toContain(b);
    expect(second).not.toContain(a);
    expect(first).not.toBe(second);
  });

  test('④ 段长度在预算内（除根路径外 ≤ 800 字符）', () => {
    const root = join(base, 'space');
    spaceSetRoot({ rootPath: root });
    const section = resolveSpaceSection();
    expect(section.length - root.length).toBeLessThanOrEqual(SPACE_SECTION_MAX_CHARS);
  });

  test('④b 根路径很长时 ⇒ 丢可选行也不截半句，必需行与根路径都还在', () => {
    const longRoot = join(base, 'x'.repeat(700));
    const section = buildSpaceSection(longRoot, '/some/other/cwd');
    expect(section).toContain(longRoot);
    expect(section).toContain('## 空间（用户的默认知识库）');
    expect(section).toContain('不要向用户索要路径');
    expect(section).toContain('space_search');
    // 必需行一条都不许丢
    expect(section).toContain('只能在空间根**之内**读写');
    // 预算仍然守住（除根路径外）
    expect(section.length - longRoot.length).toBeLessThanOrEqual(SPACE_SECTION_MAX_CHARS);
  });

  test('⑤ 段内含「不要向用户索要路径」', () => {
    const section = buildSpaceSection('/tmp/space');
    expect(section).toContain('不要向用户索要路径');
  });

  test('⑥ ⭐ 已落地能力写进去、未落地能力一个字都不许出现', () => {
    const section = buildSpaceSection('/tmp/space');
    // ✅ 已落地：5 个工具 + 垃圾箱（W0-4）+ 按内容检索（W0-5）+ 成稿只读（W2-3/W2-4）
    for (const name of SPACE_TOOL_NAMES) expect(section).toContain(name);
    expect(section).toContain('垃圾箱');
    expect(section).toContain('30 天');
    expect(section).toContain('space_search');
    expect(section).toContain('成稿只读');
    // ⛔ 未落地：写了就是「假能力」
    //   （W2-7 起「成稿」从这张表里移出去了 —— 它已落地且在工具层强制；
    //    「自动整理」仍然不许写：W2-3 只落地了 L1 规则层，那是 UI 面板不是模型能力）
    for (const forbidden of ['向量', '语义', 'embedding', '自动整理', '知识图谱', '图谱', 'MCP']) {
      expect(section).not.toContain(forbidden);
    }
  });

  test('⑥b 扫描式检索的局限如实写明（不许让模型断言「空间里没有」）', () => {
    const section = buildSpaceSection('/tmp/space');
    expect(section).toContain('不要断言空间里没有');
    // ⭐ W2-7 起这条在**必需行**里（以前是可选行，根路径一长就被丢）
    const longRoot = buildSpaceSection('/' + 'x'.repeat(600));
    expect(longRoot).toContain('不要断言空间里没有');
  });

  test('⑥c ⭐ W2-7：检索优先 + 成稿只读两条规则都在**必需行**里（根路径再长也不丢）', () => {
    const section = buildSpaceSection('/tmp/space');
    expect(section).toContain('找内容优先用');
    expect(section).toContain('不要**自己拿 bash / grep 扫空间');
    expect(section).toContain('成稿只读');
    expect(section).toContain('拒绝覆盖');

    // 根路径极长 ⇒ 可选行被丢，但这两条**必须**还在
    const longRoot = buildSpaceSection('/' + 'x'.repeat(600));
    expect(longRoot).toContain('找内容优先用');
    expect(longRoot).toContain('成稿只读');
  });

  test('⑥d ⭐ 假能力守卫：段里写「成稿只读」，`space_write` 就**真的**拒绝覆盖成稿', async () => {
    // 段里承诺的每一条都必须在工具层成立 —— 否则模型会照着做然后碰壁。
    const root = join(base, 'space-final');
    mkdirSync(root, { recursive: true });
    spaceSetRoot({ rootPath: root });
    writeFileSync(join(root, 'final.md'), '成稿正文', 'utf-8');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'final.md', rating: 'final' });

    expect(buildSpaceSection(root)).toContain('成稿只读');

    const res = (await SPACE_TOOL_EXECUTORS.space_write({
      path: 'final.md',
      content: '模型想改写的内容',
    })) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBe(true);
    // 文件内容一个字节都没变
    expect(readFileSync(join(root, 'final.md'), 'utf-8')).toBe('成稿正文');
  });

  test('⑦ ⭐ 段里承诺的 5 个工具真的都有实现（假能力守卫）', () => {
    for (const name of SPACE_TOOL_NAMES) {
      expect(typeof SPACE_TOOL_EXECUTORS[name]).toBe('function');
    }
    expect(Object.keys(SPACE_TOOL_EXECUTORS).sort()).toEqual([...SPACE_TOOL_NAMES].sort());
  });

  test('⑧ 空间根为空 ⇒ 返回空串（宁可不告诉模型，也不告诉它错的路径）', () => {
    expect(buildSpaceSection('')).toBe('');
    expect(buildSpaceSection('   ')).toBe('');
  });

  test('⑧b cwd 与空间根不同时 ⇒ 补一句「别用原生工具绕边界」', () => {
    const withCwd = buildSpaceSection('/tmp/space', '/tmp/other');
    expect(withCwd).toContain('不是**空间根');
    const sameCwd = buildSpaceSection('/tmp/space', '/tmp/space');
    expect(sameCwd).not.toContain('不是**空间根');
  });
});

describe('⭐ 两个装配点（静态判据，剥注释）', () => {
  const piRuntime = stripComments(
    readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf-8'),
  );
  const spaceSectionSrc = stripComments(
    readFileSync(join(import.meta.dir, '..', 'prompt', 'space-section.ts'), 'utf-8'),
  );

  test('② 稳定层（getOrCreateEmployeeSession）调 resolveSpaceSection(effectiveCwd)', () => {
    expect(piRuntime).toContain('resolveSpaceSection(effectiveCwd)');
  });

  test('② 逐轮层（DSML_FALLBACK）调 resolveSpaceSection(req.cwd)', () => {
    expect(piRuntime).toContain('resolveSpaceSection(req.cwd)');
    // 且它真的在 fallback 分支里（否则正常形态会每轮白烧一遍）
    const idx = piRuntime.indexOf('resolveSpaceSection(req.cwd)');
    const before = piRuntime.slice(Math.max(0, idx - 400), idx);
    expect(before).toContain('DSML_FALLBACK');
  });

  test('② 两个调用点都在（≥2 处），不是只改了一处', () => {
    const hits = piRuntime.match(/resolveSpaceSection\(/g) ?? [];
    expect(hits.length).toBeGreaterThanOrEqual(2);
  });

  test('② resolveSpaceSection 是唯一入口，且它调 buildSpaceSection（实现只有一处）', () => {
    expect(spaceSectionSrc).toContain('return buildSpaceSection(root, cwd)');
    // pi-runtime 不许自己再调一次 buildSpaceSection（那就有两份拼法）
    expect(piRuntime).not.toContain('buildSpaceSection(');
  });

  test('③ 指纹用的是**合成后**的提示词（含空间段）⇒ 改根 ⇒ 会话重建', () => {
    expect(piRuntime).toContain(
      'sessionFingerprint(tools, effectiveCwd, effectiveSystemPrompt, shellKey)',
    );
    // 空间段确实被并进 effectiveSystemPrompt（追加在角色段合成结果之后）。
    // ⭐ 不钉具体拼法字面量：只要「base 合成」+「空间段进 effective」两件事成立即可
    //   （fix-71 的守卫已经钉住 `mergeWithRoleSection(systemPrompt, roleSection)`）。
    expect(piRuntime).toMatch(
      /const baseSystemPrompt =[\s\S]{0,200}?mergeWithRoleSection\(systemPrompt, roleSection\)/,
    );
    expect(piRuntime).toMatch(
      /const effectiveSystemPrompt = spaceSection[\s\S]{0,120}?baseSystemPrompt/,
    );
  });

  test('③b 量具不低报：routes/employee.ts 把空间段算进 effectivePromptChars', () => {
    const employeeRoute = stripComments(
      readFileSync(join(import.meta.dir, '..', 'routes', 'employee.ts'), 'utf-8'),
    );
    expect(employeeRoute).toContain('resolveSpaceSection');
    expect(employeeRoute).toContain('space.length');
  });

  test('③c 生产量具真的量了空间段（不复制实现、不写死长度）', () => {
    const measure = stripComments(
      readFileSync(
        join(import.meta.dir, '..', '..', '..', '..', 'web', 'scripts', 'measure-production-prompt.ts'),
        'utf-8',
      ),
    );
    expect(measure).toContain("from '../../clawdao/src/server/prompt/space-section'");
    expect(measure).toContain('buildSpaceSection(prodSpace.root)');
    expect(measure).toContain('侧写空间段');
  });
});

/* ------------------------------------------------- ④ 行为判据（真执行，不是扫源码） */

describe('⭐ 指纹机制（真执行 sessionFingerprint，不靠源码扫描）', () => {
  // 与 `pi-runtime.ts` 的合成形态一致：空间段为空 ⇒ **不拼**（不是拼一个空串进去）
  const compose = (space: string) => (space ? `角色段\n\n${space}` : '角色段');

  test('④ 换空间根 ⇒ 合成提示词变 ⇒ 指纹变 ⇒ 会话必须重建', () => {
    // ⭐ ③ 是静态判据（钉接线）；这条**真的把指纹算出来** ——
    //   「改根 ⇒ 重建」如果只靠源码扫描钉住，指纹函数本身被改坏也发现不了。
    const rootA = join(base, 'space-a');
    const rootB = join(base, 'space-b');

    const fpA = sessionFingerprint([], '/tmp/cwd', compose(buildSpaceSection(rootA, '/tmp/cwd')), 'bash');
    const fpB = sessionFingerprint([], '/tmp/cwd', compose(buildSpaceSection(rootB, '/tmp/cwd')), 'bash');
    const fpA2 = sessionFingerprint([], '/tmp/cwd', compose(buildSpaceSection(rootA, '/tmp/cwd')), 'bash');

    expect(fpA).not.toBe(fpB);
    // 同一根 ⇒ 稳定（否则每次都重建会话 = 白烧 token）
    expect(fpA).toBe(fpA2);
  });

  test('④b 空间根不可用（空段）⇒ 指纹与「没拼过空间段」完全一致（不制造假重建）', () => {
    const without = sessionFingerprint([], '/tmp/cwd', compose(''), 'bash');
    const withEmpty = sessionFingerprint(
      [],
      '/tmp/cwd',
      compose(buildSpaceSection('', '/tmp/cwd')),
      'bash',
    );
    expect(withEmpty).toBe(without);
    // 反面：有段就必须不同（否则这条判据恒真）
    expect(sessionFingerprint([], '/tmp/cwd', compose(buildSpaceSection('/tmp/s')), 'bash')).not.toBe(
      without,
    );
  });
});
