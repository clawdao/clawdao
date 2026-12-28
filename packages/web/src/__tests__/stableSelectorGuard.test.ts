/**
 * __tests__/stableSelectorGuard.test.ts — 2026-11-03
 *
 * ⭐ **不稳定 selector 守卫**：`useSelector` / `useAppSelector` 的回调
 *   **不许**在返回值里现算集合/对象。
 *
 * ── 为什么需要这条门禁 ─────────────────────────────────────────────────
 *   2026-11-03 真机事故：React **#185**（Maximum update depth exceeded）。
 *
 *   根因链（已按发布 bundle 逐帧解码核实）：
 *     ① `services/agent-events.ts` 每收到一个 SSE 帧就 dispatch 一次；
 *     ② `App.tsx` 的 `useSelector` 回调里写了 `.filter(...)` ⇒ **每次调用
 *        都新建一个数组** ⇒ 引用必变；
 *     ③ react-redux 的 `useSyncExternalStore` 用 `Object.is` 比对快照 ⇒
 *        **永远**判定「快照变了」⇒ 连 `agentEvents` 这种**完全无关**的
 *        slice 变化都会把**根组件**拽进重渲染；
 *     ④ 嵌套更新超过 50 层 ⇒ React 抛 #185 ⇒ 整个应用崩。
 *
 *   ⭐ 关键点：**语义没变**（过滤结果一模一样），**引用变了** ⇒ 快照被判为
 *   「变了」。所以这类 bug 单看代码完全正常、单元测试全绿，只有真机高频
 *   SSE 流量下才炸 ⇒ **必须靠门禁钉死**。
 *
 * ── 这条门禁守的是「类别」不是「个案」 ─────────────────────────────────
 *   以后任何人在 selector 里写 `.filter()` / `.map()` / `new Set()` /
 *   `?? { … }` ⇒ CI 立刻红。正确写法：**只取稳定引用**，派生用 `useMemo`。
 *
 * ── 允许的写法（有意放行，不是漏网）────────────────────────────────────
 *   · `.length` / `.size` / `.find()` / `.some()` —— 返回原始值或**已有**元素
 *     ⇒ 引用稳定；
 *   · `?? []` —— 切片存在时返回切片**自身**的数组（引用稳定）；切片缺失时
 *     返回新数组，但 Redux 初始状态保证切片始终存在。
 *
 * ⭐ 量具自证：把 `App.tsx` 的 selector 改回 `.filter(...)` ⇒ 本测试必须变红
 *   （见文件末尾的「量具自证」用例）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { listSourceFiles } from '../test-utils/sourceFiles';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const SRC = join(process.cwd(), 'src');

/**
 * 会**新建**一个集合/对象的方法。
 *
 * ⚠️ `.find()` / `.some()` / `.every()` **不在**名单里：它们返回**已有**元素
 *   或原始值 ⇒ 引用稳定。
 */
const ALLOCATING_NAMES: Array<{ re: RegExp; label: (m: RegExpExecArray) => string }> = [
  { re: /\.(filter|map|slice|concat|flatMap)\b/g, label: (m) => `.${m[1]}(` },
  { re: /new\s+(Set|Map)\b/g, label: (m) => `new ${m[1]}(` },
];

/** `?? { … }` —— 对象字面量兜底 ⇒ 每次调用都新建对象。 */
const OBJECT_FALLBACK = /\?\?\s*\{/;

/**
 * 从 `useSelector(` 的参数里取出**回调的返回值表达式**。
 *
 * · 表达式体（`(s) => expr`）⇒ 取 `=>` 之后；
 * · 块体（`(s) => { … return expr; }`）⇒ 取**最后一个顶层 `return`** 之后。
 */
export function returnedExpression(argText: string): string | null {
  const arrow = argText.indexOf('=>');
  if (arrow < 0) return null;
  let expr = argText.slice(arrow + 2).trim();

  if (expr.startsWith('{')) {
    let depth = 0;
    let lastReturn = -1;
    for (let i = 0; i < expr.length; i += 1) {
      const c = expr[i];
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') depth -= 1;
      else if (
        depth === 1 &&
        expr.startsWith('return', i) &&
        !/[\w$]/.test(expr[i - 1] ?? '') &&
        !/[\w$]/.test(expr[i + 6] ?? '')
      ) {
        lastReturn = i;
      }
    }
    if (lastReturn < 0) return null;
    expr = expr.slice(lastReturn + 'return'.length);
  }

  expr = expr.replace(/[;\s]+$/, '').trim();
  return expr || null;
}

/** 取 `useSelector(` / `useAppSelector(` 的**括号配对**参数文本。 */
function selectorArgument(source: string, from: number): string | null {
  let depth = 0;
  let started = false;
  for (let i = from; i < source.length; i += 1) {
    const c = source[i];
    if (c === '(') {
      depth += 1;
      started = true;
    } else if (c === ')') {
      depth -= 1;
      if (started && depth === 0) return source.slice(from + 1, i);
    }
  }
  return null;
}

/** 从 `open` 处做括号配对，返回配对 `)` 的下标；找不到返回 -1。 */
function matchParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 判定一个**返回值表达式**是不是「不稳定」。
 *
 * @returns 不稳定时返回原因；稳定返回 null。
 */
export function classifyExpression(expr: string): string | null {
  if (OBJECT_FALLBACK.test(expr)) {
    return '返回 `?? { … }` 对象字面量（每次调用都新建对象）';
  }

  for (const { re, label } of ALLOCATING_NAMES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(expr)) !== null) {
      // 找到这次调用的左括号（`new Set<string>(` 的 `(` 在 `>` 之后）。
      const open = expr.indexOf('(', m.index);
      if (open < 0) continue;
      const close = matchParen(expr, open);
      if (close < 0) continue;
      const after = expr.slice(close + 1);
      // 紧跟 `.xxx` ⇒ 结果被**解引用**成别的值（`.length` / `.size`）⇒ 稳定。
      if (/^\s*\./.test(after)) continue;
      return `返回新建集合的调用 \`${label(m)}\`（引用每次都变）`;
    }
  }
  return null;
}

interface Offender {
  file: string;
  line: number;
  expression: string;
  reason: string;
}

function scanFile(file: string): Offender[] {
  const raw = readFileSync(file, 'utf-8');
  // ⚠️ 必须先剥注释 —— 否则注释里写的 `.filter(` 会被当成代码（Δ155/Δ164
  //   在本仓踩过两次同一个坑：守卫恒绿、变异直接漏过）。
  const src = stripSourceComments(raw);
  const offenders: Offender[] = [];

  const callRe = /\buse(?:App)?Selector\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(src)) !== null) {
    const arg = selectorArgument(src, m.index + m[0].length - 1);
    if (!arg) continue;
    const expr = returnedExpression(arg);
    if (!expr) continue;

    const reason = classifyExpression(expr);
    if (!reason) continue;
    offenders.push({
      file,
      line: src.slice(0, m.index).split('\n').length,
      expression: expr,
      reason,
    });
  }
  return offenders;
}

describe('稳定 selector 守卫（React #185 的根因类别）', () => {
  const files = listSourceFiles(SRC);
  const offenders = files.flatMap(scanFile);

  it('生产源码里没有「在 selector 里现算集合/对象」的写法', () => {
    const detail = offenders
      .map(
        (o) =>
          `  ${relative(process.cwd(), o.file).split(sep).join('/')}:${o.line} — ${o.reason}\n`
          + `      ${o.expression.slice(0, 120)}`,
      )
      .join('\n');
    expect(
      offenders,
      `发现 ${offenders.length} 处不稳定 selector —— 会让 react-redux 的快照比对\n`
        + `永远判定「变了」⇒ 任何 store 变化都触发重渲染 ⇒ React #185。\n`
        + `正确写法：selector 只取**稳定引用**，派生用 useMemo。\n${detail}`,
    ).toEqual([]);
  });

  it('量具自证：判定逻辑本身抓得住「坏 selector」，且不误伤「好 selector」', () => {
    // 坏 —— 返回值就是新建出来的集合 ⇒ 必须判负。
    expect(classifyExpression('(s.a.items ?? []).filter((i) => i.on)')).toBeTruthy();
    expect(classifyExpression('s.b.items.map((i) => i.id)')).toBeTruthy();
    expect(classifyExpression('new Set(s.c.items.map((i) => i.p))')).toBeTruthy();
    expect(classifyExpression('s.d.cfg ?? { a: true }')).toBeTruthy();

    // 好 —— 返回原始值或**已有**元素 ⇒ 必须放过。
    expect(classifyExpression('s.e.items.filter((i) => i.on).length ?? 0')).toBeNull();
    expect(classifyExpression('s.f.items.find((i) => i.id === x)')).toBeNull();
    expect(classifyExpression('s.g.items ?? []')).toBeNull();
    expect(classifyExpression('s.h.count')).toBeNull();
    expect(classifyExpression('s.i.enabled')).toBeNull();
  });

  it('量具自证：块体回调取的是最后一个顶层 return', () => {
    const expr = returnedExpression(`(s: any) => {
      const entries = s.model?.entries ?? [];
      return !entries.some((e) => e.category === 'api');
    }`);
    expect(expr).toContain('!entries.some');
    expect(classifyExpression(expr ?? '')).toBeNull();
  });
});
