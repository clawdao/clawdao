/**
 * agents-md-budget.test.ts — v1.0.35
 *
 * 钉住「`AGENTS.md` 是索引 + 常驻层，**不是全量手册」」这条结构契约。
 *
 * ## 背景（2026-11-17 真机事故）
 *
 * `AGENTS.md` 曾膨胀到 **366KB / 232,801 字符**，而 Pi SDK 把项目上下文文件
 * **全文**注入 `system.sections.project_context`（`resource-loader.js` 的
 * `loadContextFileFromDir()` 是 `readFileSync` 全文，**无长度上限**）
 * ⇒ **每个新会话一开门就自带约 11 万 token 的固定前缀**
 * ⇒ 真机实测：全新员工会话（仅 1 条 user 消息）首轮 `usage.input = 114,893`
 *   ⇒ 一次性占满 128k 窗口的 89.8% ⇒ 用户报「怎么出现上下文达到上限？」
 *
 * ⇒ 拆成「常驻层 + 分册」是**治本**的一刀（本测试守住它不被撑回去）。
 *
 * ## ⭐ 本测试要防的是「同一个病复发」，不是「当前体积」
 *
 * 上一次膨胀之所以能一路溜到 366KB，是因为**量具自己失效了**：
 * `packages/web/scripts/measure-production-prompt.ts` 把
 * `SDK_PROJECT_CONTEXT = 17_149`（历史实测值）**写死**，
 * 而 `AGENTS.md` 之后膨胀到 233K 它仍报「✅ 达标（≤30,000）」
 * ⇒ **量具对真实膨胀完全失明**。
 *
 * ⇒ 所以这里有两条判据：
 *   1. 体积判据（现状）；
 *   2. ⭐ **量具判据**（不许再写死历史值）—— 否则第 1 条会变成「恒绿装饰」。
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_MAX_CONTEXT_FILE_CHARS } from '../context-file-gate';
import { stripComments } from './helpers/strip-comments';

/** 仓库根（`packages/clawdao/src/server/__tests__` → 上溯 5 层）。 */
const REPO_ROOT = resolve(import.meta.dir, '../../../../..');
const AGENTS_MD = join(REPO_ROOT, 'AGENTS.md');
const MEASURE_SCRIPT = join(REPO_ROOT, 'packages/web/scripts/measure-production-prompt.ts');
const CODING_STANDARDS = join(REPO_ROOT, 'docs/coding-standards.md');
const AGENTS_DOCS_DIR = join(REPO_ROOT, 'docs/agents');

const agentsMd = readFileSync(AGENTS_MD, 'utf-8');

/** markdown 链接目标（不含 http / 锚点 / 协议相对链接）。 */
function mdLinkTargets(src: string): string[] {
  const out: string[] = [];
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const t = m[1];
    if (t.startsWith('http://') || t.startsWith('https://') || t.startsWith('#')) continue;
    out.push(t.split('#')[0]);
  }
  return out;
}

describe('agents-md-budget · 体积', () => {
  test('⭐ AGENTS.md 必须低于注入闸门上限 ⇒ 常态下**不会被截断**', () => {
    expect(agentsMd.length).toBeLessThanOrEqual(DEFAULT_MAX_CONTEXT_FILE_CHARS);
  });

  test('⭐ AGENTS.md ≤ 20,000 字符 ⇒ 生产口径合计留在 ≤30,000 判据内', () => {
    // 其余部分（侧写角色段 + FE 提示词 + skills + cwd）实测 ≈ 4,625 字符
    // ⇒ 20,000 + 4,625 + 192(SDK 包裹) ≈ 24,817 ⇒ 稳在 30,000 以内
    expect(agentsMd.length).toBeLessThanOrEqual(20_000);
  });

  test('⭐ AGENTS.md 不得再是「全量手册」体量（曾 232,801 字符）', () => {
    expect(agentsMd.length).toBeLessThan(40_000);
  });
});

describe('agents-md-budget · 量具不许写死历史值', () => {
  test('⭐ measure 脚本必须**现读真实 AGENTS.md**', () => {
    const src = readFileSync(MEASURE_SCRIPT, 'utf-8');
    expect(src).toContain('AGENTS_MD_PATH');
    expect(src).toContain('readFileSync');
  });

  test('⭐ measure 脚本不得把 project_context 写死成数字（那正是上次失明的根因）', () => {
    // ⚠️ **必须先剥注释再匹配** —— 否则会命中脚本注释里那段「历史事故说明」
    //    （它**故意**写着 `SDK_PROJECT_CONTEXT = 17_149` 来记录旧病）
    //    ⇒ 守卫恒红。本仓已踩同款坑 3 次（Δ155 / Δ164 / fix-39 M5）。
    const src = stripComments(readFileSync(MEASURE_SCRIPT, 'utf-8'));
    expect(src).not.toMatch(/SDK_PROJECT_CONTEXT\s*=\s*[\d_]+/);
    // 反向：必须是**函数调用**，不是常量
    expect(src).toContain('SDK_PROJECT_CONTEXT = readRealProjectContextChars()');
  });

  test('⭐ measure 脚本必须真的判 ≤30,000（判据不能被悄悄放宽）', () => {
    const src = readFileSync(MEASURE_SCRIPT, 'utf-8');
    expect(src).toContain('30_000');
  });
});

describe('agents-md-budget · 分册索引有效性', () => {
  test('⭐ AGENTS.md 里引用的每个本地文件都必须存在', () => {
    const missing = mdLinkTargets(agentsMd).filter((t) => {
      if (t.length === 0) return false;
      return !existsSync(resolve(REPO_ROOT, t));
    });
    expect(missing).toEqual([]);
  });

  test('⭐ docs/agents/ 下的每个分册都必须被 AGENTS.md 引用（不许养僵尸分册）', () => {
    const files = readdirSync(AGENTS_DOCS_DIR).filter((f) => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    const orphans = files.filter((f) => !agentsMd.includes(`docs/agents/${f}`));
    expect(orphans).toEqual([]);
  });

  test('⭐ 分册索引表必须列出全部 6 个分册（索引即导航）', () => {
    for (const f of readdirSync(AGENTS_DOCS_DIR).filter((f) => f.endsWith('.md'))) {
      expect(agentsMd).toContain(`docs/agents/${f}`);
    }
  });
});

describe('agents-md-budget · 单一机制（不许把真值复制回常驻层）', () => {
  test('⭐ 「行数口径」只留 coding-standards 一份（AGENTS.md 那份已漂移过）', () => {
    // 历史事实：AGENTS.md 曾写「行数作为参考指标（非硬性限制）」，
    // 而 coding-standards §1 写「v1.1 升级为强制阈值」⇒ 两份副本**互相矛盾**。
    expect(agentsMd).not.toContain('行数作为参考指标（非硬性限制）');
    expect(readFileSync(CODING_STANDARDS, 'utf-8')).toContain('行数作为参考指标');
  });

  test('⭐ AGENTS.md 不得复制 coding-standards 的模块化细则（只指向）', () => {
    // 「单一职责」「接口隔离」「显式依赖」等细则的真值在 coding-standards §1~§8
    expect(agentsMd).not.toContain('#### 2. 按功能组织目录');
    expect(agentsMd).not.toContain('#### 4. 显式依赖原则');
    expect(agentsMd).not.toContain('#### 5. 接口隔离');
  });
});
