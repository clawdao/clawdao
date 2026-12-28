/**
 * plan 065 Δ215 — `resolveCharacterLLM` 的**解析顺序**静态钉。
 *
 * ── 为什么需要这个文件 ─────────────────────────────────────────────────
 * Δ209 证明了「一次设置全部切换」是**单一机制**（角色卡层由
 * `employeeToCharacterCard` 从 `emp.modelProvider` 派生），Δ210 把这条投影
 * 钉死了。剩下的失效面只有一个，但它**测试跑不到**：
 *
 *   `SessionPanel` 里真正决定「这个会话用哪个模型」的是 `resolveCharacterLLM`，
 *   它是**组件内的局部 const、未导出**（`SessionPanel/index.tsx` 是 4026 行组件，
 *   没有测试渲染它）。
 *
 * ⇒ 投影测试能证明「`engineId` 被正确地填进角色卡」，
 *   **证明不了「解析器会去读它」** —— 把那行读删掉，投影测试照样全绿。
 *
 * ── 为什么是静态钉而不是提取重构 ───────────────────────────────────────
 * 本仓已有同款范式：`agent-server/src/__tests__/llmChatFieldForwarding.test.ts`
 * 顶部写明「`launcher.ts` 的 `main()` 导入即启动，只能静态钉」。
 * 这里同理 —— 要真跑就得先做提取重构，而 AGENTS.md §11 要求
 * **重构前先有测试保护**。所以顺序是：本静态钉先落 ⇒ 再提取 ⇒ 再补行为测试。
 *
 * ── 这个静态钉的能力边界（必须先读）────────────────────────────────────
 * 它**只**保证源码里存在这些结构：
 *   ① 解析器读 `character?.provider?.engineId`；
 *   ② 这次读发生在 `resolveModelConfig` 调用**之前**；
 *   ③ `resolveModelConfig` 被 `if (!entry)` **守卫**（不是无条件执行）。
 * 它**不**保证运行时的取值正确（那一半由 Δ210 的投影测试负责）。
 * ⚠️ 提取重构后本文件会被**改指**到新模块，并保留一条
 * 「组件不得再自己长一份实现」的断言（单一机制）。
 *
 * 运行：npx vitest run --globals src/components/SessionPanel/__tests__/resolveCharacterLLM.pin.test.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

// 本文件在 src/components/SessionPanel/__tests__/ ⇒ 到 src/ 要三级 ..（两级会指到 src/components）
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PANEL = join(SRC_DIR, 'components', 'SessionPanel', 'index.tsx');

const source = readFileSync(PANEL, 'utf8');
const sourceFile = ts.createSourceFile(PANEL, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

interface Resolver {
  /** 函数体的起止位置（相对全文），用于比较先后顺序。 */
  start: number;
  end: number;
  /** 读到 `engineId` 的次数。 */
  engineIdReads: number;
  /** `resolveModelConfig(...)` 调用次数。 */
  fallbackCalls: number;
  /** 该调用所处的直接 `if` 守卫的判据文本（未被守卫则为 null）。 */
  fallbackGuard: string | null;
  /** 守卫判据是否为「对 `entry` 取非」。 */
  guardNegatesEntry: boolean;
}

/** 抽出 `resolveCharacterLLM` 的结构事实。找不到返回 null（由防空抽断言接住）。 */
function inspectResolver(file: ts.SourceFile): Resolver | null {
  let found: Resolver | null = null;

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'resolveCharacterLLM' &&
      node.initializer
    ) {
      const fn = node.initializer;
      const info: Resolver = {
        start: fn.getStart(file),
        end: fn.getEnd(),
        engineIdReads: 0,
        fallbackCalls: 0,
        fallbackGuard: null,
        guardNegatesEntry: false,
      };

      const walk = (n: ts.Node): void => {
        // ① 读 `…engineId`
        if (
          ts.isPropertyAccessExpression(n) &&
          ts.isIdentifier(n.name) &&
          n.name.text === 'engineId'
        ) {
          info.engineIdReads += 1;
        }
        // ② `resolveModelConfig(...)` 调用
        if (
          ts.isCallExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === 'resolveModelConfig'
        ) {
          info.fallbackCalls += 1;
          // 找它所处的直接 `if` 守卫
          const guard = findEnclosingIf(n);
          if (guard) {
            info.fallbackGuard = guard.expression.getText(file);
            info.guardNegatesEntry = negatesEntryRef(guard.expression);
          }
        }
        ts.forEachChild(n, walk);
      };
      walk(fn);
      found = info;
    }
    ts.forEachChild(node, visit);
  };

  /** 沿父链向上找：目标是否在某个 `if` 的 then 分支里。 */
  const findEnclosingIf = (target: ts.Node): ts.IfStatement | null => {
    for (let node: ts.Node | undefined = target; node; node = node.parent) {
      if (ts.isIfStatement(node) && node.thenStatement.getStart(file) <= target.getStart(file)) {
        return node;
      }
    }
    return null;
  };

  /** 判据形如 `!entry` / `!boundEntry` / `!x` —— 是否是对某个标识符取非。 */
  const negatesEntryRef = (expr: ts.Expression): boolean => {
    if (!ts.isPrefixUnaryExpression(expr) || expr.operator !== ts.SyntaxKind.ExclamationToken) {
      return false;
    }
    const operand = expr.operand;
    return ts.isIdentifier(operand) || ts.isPropertyAccessExpression(operand);
  };

  visit(sourceFile);
  return found;
}

const resolver = inspectResolver(sourceFile);

describe('Δ215: resolveCharacterLLM 解析顺序（静态钉）', () => {
  it('防空抽：真的找到了 resolveCharacterLLM 且带出结构事实', () => {
    // 如果这个红了，下面每条「结构正确」的断言都只是恒真 —— 必须先证明
    // 提取器抓到了真东西（Δ208「恒真断言必须由防空抽兜住」）。
    expect(resolver, 'resolveCharacterLLM should exist in SessionPanel/index.tsx').not.toBeNull();
    expect(resolver!.engineIdReads, 'should read .engineId at least once').toBeGreaterThan(0);
    expect(resolver!.fallbackCalls, 'should call resolveModelConfig exactly once').toBe(1);
  });

  it('解析器读 character.provider.engineId（投影测试覆盖不到的那一半）', () => {
    // 把这行读删掉，Δ210 的投影测试仍然全绿 —— 所以必须有这条。
    expect(resolver!.engineIdReads).toBeGreaterThan(0);
  });

  it('engineId 的读发生在 fallback 之前（绑定优先于全局回落）', () => {
    // 顺序反了 = 角色卡绑定被全局回落盖掉 = 「一次设置全部切换」把
    // 用户在员工编辑器里设的模型也一并改掉。
    const engineIdAt = source.indexOf('engineId', resolver!.start);
    expect(engineIdAt).toBeGreaterThan(-1);
    expect(engineIdAt).toBeLessThan(resolver!.fallbackGuard === null ? Infinity : source.indexOf('resolveModelConfig', resolver!.start));
  });

  it('fallback 被 `if (!entry)` 守卫，不是有求必应', () => {
    // 无条件 fallback ⇒ 绑定形同虚设，角色永远拿全局那个模型。
    expect(resolver!.fallbackGuard, 'resolveModelConfig must sit inside an `if` guard').not.toBeNull();
    expect(resolver!.guardNegatesEntry, 'the guard must negate an entry binding').toBe(true);
  });
});
