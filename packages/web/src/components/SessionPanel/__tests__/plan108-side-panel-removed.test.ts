/**
 * plan 108 — 员工会话右侧栏（任务 / 目标 / 审计）整条删除的**形态守卫**。
 *
 * ── 为什么需要这个文件 ────────────────────────────────────────────────────
 * 用户 2026-11-10 截图批注：「会话的右侧栏一直没有发挥作用，建议删除。」
 * ⇒ 处置 = 组件 + 挂载 + 状态 + 测试**整条删掉**（见 plan 108 §3）。
 *
 * 删除类改动天然缺一道闸：**没有测试会红**，因为「少一个面板」不违反任何断言。
 * ⇒ 本文件守两件事：
 *   ① **别爬回来** —— 组件文件 / import / JSX / `sheetKind` 状态都不许复活；
 *   ② **别删过头** —— 三个 tab 的替代落点必须还在（这是「删掉的是重复入口，
 *      不是唯一入口」这句话的**可执行**版本）。
 *
 * ── ⚠️ 为什么用 TS AST 而不是正则 ────────────────────────────────────────
 * 源码里**必然**还会出现「SessionSidePanel」这个字样 —— 历史注记（plan 108
 * 的沿革说明、几处指向旧实现的注释）。正则会把注释一起匹配上 ⇒ 守卫恒红；
 * 反过来用「剥注释再正则」又会踩「字符串里含 `/*` 吞掉真调用」的老坑
 * （本仓已踩三次）。⇒ 判据全部落在**语法节点**上：
 *   import 声明 / JSX 元素 / 标识符 / 调用表达式 ⇒ 注释与字符串天然被排除。
 *
 * 运行：npx vitest run --globals src/components/SessionPanel/__tests__/plan108-side-panel-removed.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { listSourceFiles } from '../../../test-utils/sourceFiles';

// 本文件在 src/components/SessionPanel/__tests__/ ⇒ 到 src 要三级 ..
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SIDE_PANEL = join(SRC_DIR, 'components', 'SessionPanel', 'SessionSidePanel.tsx');
const SIDE_PANEL_TEST = join(
  SRC_DIR,
  'components',
  'SessionPanel',
  'SessionSidePanel.goalActions.test.tsx',
);
const PANEL = join(SRC_DIR, 'components', 'SessionPanel', 'index.tsx');
const AUDIT_PANEL = join(SRC_DIR, 'components', 'SecurityDialog', 'AuditLogPanel.tsx');
const AUDIT_TAB = join(SRC_DIR, 'components', 'settings', 'AuditLogTab.tsx');

function parse(file: string): ts.SourceFile {
  const text = readFileSync(file, 'utf8');
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** 所有 import 的模块说明符文本。 */
function importedModules(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push(stmt.moduleSpecifier.text);
    }
  }
  return out;
}

/** 所有 JSX 元素的标签名（`<Foo>` / `<Foo />` 都算）。 */
function jsxTagNames(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      out.push(node.tagName.getText(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 所有被调用过的函数名（`foo(...)` 的 `foo`）。 */
function calledFunctionNames(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      out.push(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 所有标识符（变量名 / 属性名 / 引用名）。 */
function identifierNames(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 源码里是否还有 `x === 'tool'` 这类比较（= 工具消息仍在消息流里分支）。 */
function comparesToToolLiteral(sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isStringLiteral(node.right) &&
      node.right.text === 'tool'
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('plan 108 — 员工会话右侧栏已整条删除', () => {
  it('G1：SessionSidePanel 组件文件与它的测试文件都不存在', () => {
    expect(existsSync(SIDE_PANEL)).toBe(false);
    expect(existsSync(SIDE_PANEL_TEST)).toBe(false);
  });

  it('G2：全仓生产源码里不再 import / 渲染 SessionSidePanel（AST 判据，注释不算）', () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC_DIR)) {
      const sf = parse(file);
      const imports = importedModules(sf).filter((m) => m.includes('SessionSidePanel'));
      const tags = jsxTagNames(sf).filter((t) => t.includes('SessionSidePanel'));
      if (imports.length > 0 || tags.length > 0) {
        offenders.push(
          `${file}: imports=[${imports.join(',')}] jsx=[${tags.join(',')}]`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('G3：SessionPanel 里不再有 sheetKind 状态（它只服务已删除的抽屉）', () => {
    const names = identifierNames(parse(PANEL));
    expect(names).not.toContain('sheetKind');
  });

  it('G4a：目标的两个落点仍在会话页（进度条 + 输入框 footer 状态行）', () => {
    const tags = jsxTagNames(parse(PANEL));
    expect(tags).toContain('GoalProgress');
    expect(tags).toContain('ActiveGoalStatusLine');
  });

  it('G4b：目标动作（暂停 / 恢复 / 完成 / 清除）在唯一实现里仍在', () => {
    const called = calledFunctionNames(parse(PANEL));
    for (const fn of ['pauseGoal', 'resumeGoal', 'updateGoalStatus', 'clearGoal']) {
      expect(called).toContain(fn);
    }
  });

  it('G4c：「任务」的落点仍在消息流（工具消息仍在分支渲染）', () => {
    expect(comparesToToolLiteral(parse(PANEL))).toBe(true);
  });

  it('G4d：「审计」的落点仍在（全局审计面板 + 设置页审计 Tab）', () => {
    expect(existsSync(AUDIT_PANEL)).toBe(true);
    expect(existsSync(AUDIT_TAB)).toBe(true);
  });
});
