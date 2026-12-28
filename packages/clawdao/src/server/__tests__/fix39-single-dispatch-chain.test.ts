/**
 * fix-39 —— 守卫（sidecar 侧）：**CEO 派工只有一条链路**。
 *
 * ⭐ v1.0.33 / fix-39（用户 2026-10-28 拍板「两条链路并存本身还在，请单独开一轮，
 *   彻底解决该问题」）。
 *
 * ## 背景
 *
 * CEO 历史上**有**两套并行的派工机制，且**两段提示词分别要求用其中一套**：
 *
 * | 机制 | 提示词怎么说 | 真机触发 |
 * |---|---|---:|
 * | A · sidecar 原生 `dispatch_to_employee` | 「第一步就该是 `dispatch_to_employee`」 | 20 次 |
 * | B · 前端 `<<tasks>>` 标签 → taskQueue | 「**必须**在回复末尾添加 `<<tasks>>` 标签」 | 4 次 |
 *
 * ⇒ 模型**两条都照做** ⇒ **同一个任务被做两遍**（真机：同一目标被 A 派 9 次 + 被 B 派 3 次）。
 * ⇒ fix-39 保留 A、退役 B（权威依据 071 §0）。
 *
 * ⭐ 本文件守的是**结构层**的不变量（不是行为层的）：
 *   「从 CEO 到员工执行」这件事，在侧写里**只有一条物理路径**。
 *   行为层（自派闸门）由 fix-38 的守卫守着。
 *
 * | # | 不变量 |
 * |---|---|
 * | G8 | 侧写注册给 CEO 的「CEO → 员工执行」工具**只有** `dispatch_to_employee` |
 * | G9 | `extensions/` 内 `promptEmployee` **只有一处**被调用（= 只有一条物理路径） |
 * | G10 | 自派闸门仍然拦得住 CEO→CEO（fix-38 回归护栏） |
 * | G11 | 派工观测（`recordDispatch`）仍在，且**带着目标 id** |
 * | G12 | 工具名必须是**跨包共享的常量**（不许两处各写一个字面量） |
 *
 * ⭐ ABAB 纪律：每条守卫都**故意改坏一次 → 确认转红 → 还原**。
 *
 * @module server/__tests__/fix39-single-dispatch-chain
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { stripComments } from './helpers/strip-comments';

import {
  checkDispatchPermission,
  resolveSourceProfile,
  DISPATCH_TO_EMPLOYEE_TOOL_NAME,
} from '../extensions/dispatch-to-employee';
import type { RosterEmployee } from '../extensions/employee-roster';

const EXT_DIR = join(import.meta.dir, '..', 'extensions');

/** 递归列出 `extensions/` 下的 .ts（排除测试）。 */
function extensionFiles(dir = EXT_DIR, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__') continue;
      extensionFiles(full, out);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

/* --------------------------------------------------------------- 夹具 */

function emp(partial: Partial<RosterEmployee> & { id: string }): RosterEmployee {
  return {
    name: partial.id,
    title: null,
    role: 'member',
    status: 'created',
    orgId: 'org-1',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: null,
    personality: null,
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: null,
    modelName: null,
    canDelegate: null,
    canEscalate: null,
    isFallback: false,
    toolAccess: null,
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...partial,
  } as RosterEmployee;
}

/** 真机花名册（2026-10-28 实测）。 */
const ROSTER: RosterEmployee[] = [
  emp({ id: '3549661b-a699-4eaa-9140-00db36bbad07', name: 'Alex', role: 'director' }),
  emp({ id: 'd7940f7b-56f5-49ac-9f12-31cc879ea4e7', name: 'Lisa' }),
];
const CEO_ID = '3549661b-a699-4eaa-9140-00db36bbad07';


/**
 * 把 `name: SOME_CONST` 里的**常量标识符**解析成它真正的字面量。
 *
 * ⚠️ 为什么要解析：`pi.registerTool({ name: DISPATCH_TO_EMPLOYEE_TOOL_NAME })`
 *   抓到的只是标识符，不是 `'dispatch_to_employee'` ⇒ 不解析的话判据会失真。
 *   ⇒ 解析方式 = 在**同一个文件**里找 `export const <NAME> = '<字面量>'`。
 */
function resolveToolName(name: string, fileSrc: string): string {
  // ① 本文件里直接定义的常量
  const local = fileSrc.match(new RegExp(`export const ${name}\\s*=\\s*'([^']+)'`));
  if (local) return local[1]!;
  // ② 从 `shared/` import 过来的常量（fix-39 起工具名就住在那里）
  for (const [key, value] of sharedConstants()) {
    if (key === name) return value;
  }
  return name;
}

/** `src/shared/*.ts` 里所有 `export const X = '字面量'` 的快照。 */
let SHARED_CACHE: Map<string, string> | null = null;
function sharedConstants(): Map<string, string> {
  if (SHARED_CACHE) return SHARED_CACHE;
  const map = new Map<string, string>();
  const sharedDir = join(import.meta.dir, '..', '..', 'shared');
  for (const file of readdirSync(sharedDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const src = readFileSync(join(sharedDir, file), 'utf-8');
    const re = /export const ([A-Za-z_][\w]*)\s*=\s*'([^']+)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) map.set(m[1]!, m[2]!);
  }
  SHARED_CACHE = map;
  return map;
}

/* --------------------------------------------------------------- G8 */

describe('fix-39 G8 —— 侧写只有「一个」CEO→员工执行工具', () => {
  test('⭐⭐⭐ 工具名常量必须是 dispatch_to_employee', () => {
    expect(DISPATCH_TO_EMPLOYEE_TOOL_NAME).toBe('dispatch_to_employee');
  });

  test('⭐⭐⭐ extensions/ 里注册的工具名中，派工类**只能有一个**', () => {
    const registered: { tool: string; file: string }[] = [];
    for (const file of extensionFiles()) {
      const src = readFileSync(file, 'utf-8');
      // pi.registerTool({ name: X, … }) —— 只认这一种写法（Pi 的注册面）
      const re = /registerTool\(\s*\{[\s\S]{0,200}?\bname:\s*([A-Za-z_][\w]*)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        registered.push({ tool: resolveToolName(m[1]!, src), file });
      }
    }
    const dispatchish = registered.filter((r) => /dispatch|delegate|assign|hand_off/i.test(r.tool));
    expect(
      dispatchish.map((r) => r.tool),
      '出现了第二个「派工类」工具 ⇒ 两条链路又并存了',
    ).toEqual([DISPATCH_TO_EMPLOYEE_TOOL_NAME]);
  });
});

/* --------------------------------------------------------------- G9 */

describe('fix-39 G9 —— extensions/ 内 promptEmployee 只有派工链路能调', () => {
  test('⭐⭐⭐ 只有派工链路（工具本体 + 异步派工器）能调 promptEmployee', () => {
    const callers: string[] = [];
    for (const file of extensionFiles()) {
      const src = readFileSync(file, 'utf-8');
      // ⭐⭐⭐ **必须先剥注释**（fix-39 M5 的教训：只过滤行首 `*` / `//`
      //   挡不住块注释里的字面量 ⇒ 守卫恒绿 / 变异漏过）。
      //   仓内已有收敛好的实现（`helpers/strip-comments.ts`）⇒ 不许再抄一份。
      const code = stripComments(src);
      if (/(?:deps\.)?promptEmployee\s*\(/.test(code)) {
        callers.push(file.split('/').pop()!);
      }
    }
    // ⭐ v1.0.33 / fix-43：派工拆成「工具本体（只管闸门与立刻返回）+ 异步派工器
    //   （唯一真正调用 `promptEmployee` 的地方）」⇒ **物理调用点反而更收敛了**：
    //   从「工具本体里调」变成「只有异步派工器调」⇒ 本守卫的意图
    //   （不许出现第二条物理路径）不但没破，还更严了。
    expect(callers).toEqual(['dispatch-async.ts']);
  });
});

/* -------------------------------------------------------------- G10 */

describe('fix-39 G10 —— 自派闸门仍然拦得住 CEO→CEO（fix-38 回归）', () => {
  test('⭐⭐⭐ 目标 = CEO 真身 ⇒ DISPATCH_LOOP', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo');
    expect(source?.id).toBe(CEO_ID);
    const denied = checkDispatchPermission({ source, target: ROSTER[0]!, ownerId: 'ceo' });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe('DISPATCH_LOOP');
  });

  test('⭐ 目标 = 别的员工 ⇒ 放行（闸门不能写成「一律拒绝」）', () => {
    const source = resolveSourceProfile(ROSTER, 'ceo');
    const allowed = checkDispatchPermission({ source, target: ROSTER[1]!, ownerId: 'ceo' });
    expect(allowed.allowed).toBe(true);
  });
});

/* -------------------------------------------------------------- G11 */

describe('fix-39 G11 —— 派工观测必须仍在（且带着目标 id）', () => {
  test('⭐⭐⭐ recordDispatch 必须存在，签名带 employeeId', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-metrics.ts'), 'utf-8');
    expect(src).toMatch(/export function recordDispatch\(/);
    expect(src).toMatch(/employeeId:\s*string/);
    expect(src).toMatch(/m\.delegates\.add\(employeeId\)/);
  });

  test('⭐⭐⭐ 派工扩展必须在真正派出去之后记一次', () => {
    // ⭐ v1.0.39 / plan 177 —— 启动段已拆到 `dispatch-launch.ts`
    //   （`dispatch-to-employee.ts` 撞 800 行硬门槛）⇒ 记的那一次搬到了那里。
    const src = readFileSync(join(EXT_DIR, 'dispatch-launch.ts'), 'utf-8');
    expect(src).toMatch(/recordDispatch\(/);
    // 记的那一次必须带上「派给谁」
    expect(src).toMatch(/recordDispatch\([^)]*effectiveTarget\.id/);
  });
});

/* -------------------------------------------------------------- G12 */

describe('fix-39 G12 —— 工具名必须来自跨包共享常量（不许两处各写一份）', () => {
  test('⭐⭐⭐ 常量住在 shared/ 下（前端要按同一个名字数派工次数）', () => {
    const shared = join(import.meta.dir, '..', '..', 'shared', 'dispatch-tool-name.ts');
    const src = readFileSync(shared, 'utf-8');
    expect(src).toMatch(/export const DISPATCH_TO_EMPLOYEE_TOOL_NAME = 'dispatch_to_employee'/);
  });

  test('⭐⭐⭐ 派工扩展必须从 shared/ import（不许本地再写一个字面量）', () => {
    const src = readFileSync(join(EXT_DIR, 'dispatch-to-employee.ts'), 'utf-8');
    expect(src).toMatch(/from '\.\.\/\.\.\/shared\/dispatch-tool-name'/);
    expect(src).not.toMatch(/const DISPATCH_TO_EMPLOYEE_TOOL_NAME = '/);
  });
});
