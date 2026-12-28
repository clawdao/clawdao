#!/usr/bin/env node
/**
 * measure-skill-recall.mjs —— **A10 召回率的独立复核入口**（plan 071）。
 *
 * ## 为什么是薄壳
 *
 * ⚠️ 早期版本在这个脚本里**抄了一份打分逻辑** ⇒ 与侧写实现**两份口径必然漂移**
 *   （这正是上一轮「13/13 自造夹具绿灯」的成因）。
 *
 * ⇒ 现在**唯一实现**在 `packages/clawdao/src/server/skills/skill-layers.ts`，
 *   真实目录与意图集在 `measure-recall.ts`，断言在
 *   `packages/clawdao/src/server/__tests__/fix-71-skill-recall.test.ts`。
 *   本脚本只**跑那个测试并转述结果**。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/measure-skill-recall.mjs
 * ```
 *
 * 退出码：0 = 召回率 ≥ 95%；1 = 低于阈值（按 plan 071 §6 ④ 判据链：不硬撑，回退或补别名表）。
 *
 * @see docs/plans/v1/v1.0.32/071-ceo-dispatch-activation.md
 */

import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLAWDAO = join(ROOT, 'packages', 'clawdao');
const TEST = join('src', 'server', '__tests__', 'fix-71-skill-recall.test.ts');

let out = '';
let failed = false;
try {
  out = execFileSync('bun', ['test', TEST], { cwd: CLAWDAO, encoding: 'utf-8', stdio: 'pipe' });
} catch (err) {
  const e = /** @type {{ stdout?: string; stderr?: string }} */ (err);
  out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  failed = true;
}

const lines = out.split('\n');
const summary = lines.find((l) => l.includes('tests failed')) ?? '';
const detail = lines.filter((l) => l.includes('目录 ') || l.includes('未命中') || l.includes('召回率'));
console.log('\n════ 技能按需层召回率（真实目录 + 真实意图）════');
for (const l of detail) console.log('  ' + l.trim());
console.log('\n' + (summary.trim() || out.split('\n').slice(-4).join('\n')));
console.log(
  failed
    ? '⛔ 召回率未达 95% ⇒ 按 §6 ④：不硬撑，补别名表或回退'
    : '✅ 召回率 ≥ 95%（真实目录 + 真实中文意图）',
);
process.exit(failed ? 1 : 0);
