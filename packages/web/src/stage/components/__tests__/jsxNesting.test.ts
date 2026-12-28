/**
 * jsxNesting.test.ts — 用 **TypeScript 解析器**（与 tsc 同一个）检查 JSX 嵌套层级。
 *
 * v1.0.33 / plan 052 §0.2.10o
 *
 * ⚠️ **为什么需要这个文件（一次真实事故，两层教训）**
 *
 * ① 事故本体：往「📋 基础信息」插入「能力标签」块时，脚本**多加了一个 `</div>`**。
 *    它提前闭合了两列 grid ⇒ 能力标签变成 grid 的**第二个 cell**，宽度只剩一半。
 *    用户截图才暴露（"右侧空白那么多"）。
 *
 * ② ⭐⭐⭐ **为什么既有守卫全都测不出来** —— 这是本文件存在的全部理由：
 *    · `tsc` 通过 —— 标签总量仍然平衡，多一个少一个 `</div>` 它不报错；
 *    · 字符串守卫通过 —— 「能力标签」确实排在「🧩 运行配置」之前（它确实在源码靠前处），
 *      但这条只管**字符位置**，完全不管**嵌套层级**；
 *    · 组件渲染测试也没有 —— 该组件 1600+ 行、依赖十来个 slice，
 *      mock 成本高于被测对象（见 characterSettingsTabs.test.ts 的说明）。
 *    ⇒ 「标签平衡」与「字符位置」都成立，唯独「层级」是错的。
 *    **这三个维度互不蕴含**，少一个维度就有一类 bug 漏网。
 *
 * ⚠️ **为什么用 TS 解析器而不是正则/按行扫**
 *    JSX 标签可以跨行，属性里可含 `{...}`（甚至 `{{user}}`），正则会误判。
 *    本文件开发时先后写过两个正则版检查器，**都因为误判而不可用**
 *    （把自闭合 `<textarea />` 当开标签；`getText()` 含全部后代文本导致
 *     匹配到最外层元素）。⇒ AST 是唯一可靠来源，别再退回正则。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const FILE = resolve(__dirname, '../CharacterSettingsModal.tsx');
const SRC = readFileSync(FILE, 'utf8');

const sf = ts.createSourceFile(FILE, SRC, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const lineOf = (n: ts.Node): number =>
  sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

/**
 * 取 className 属性文本。
 *
 * ⚠️ `openingElement.attributes` 是 **JsxAttributes 单节点**，不是数组 ——
 *    列表在 `.properties` 上。
 * ⭐ 而 `Array.from(非 iterable)` **静默返回 []**（不抛错），
 *    会让 classOf 永远返回空字符串 ⇒ 上溯链找不到目标 ⇒ 守卫「永远绿」。
 *    这就是本文件第一版一直返回 null 的原因（看起来像"没找到元素"，其实是取属性失败）。
 */
const classOf = (el: ts.JsxElement): string => {
  const props = el.openingElement.attributes?.properties;
  if (!props || props.length === 0) return '';
  return props
    .map((a) => a.getText(sf))
    .filter((t) => t.startsWith('className'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
};

/** 从含 `text` 文字的最内层元素出发，向上找到第一个 class 含 `markerCls` 的 JsxElement。 */
function findWrapper(clsMarker: string, text: string): ts.JsxElement | null {
  const matches: ts.JsxElement[] = [];
  (function walk(node: ts.Node) {
    if (
      (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.getText(sf).includes(text)
    ) {
      matches.push(node as ts.JsxElement);
    }
    ts.forEachChild(node, walk);
  })(sf);
  // ⚠️ getText() 含**全部后代**文本 ⇒ 外层 div 也"包含"该文字。
  //    必须按 getText 长度升序遍历，先命中的才是最内层。
  matches.sort((a, b) => a.getText(sf).length - b.getText(sf).length);
  for (const m of matches) {
    let p: ts.Node | undefined = m;
    while (p) {
      if (ts.isJsxElement(p) && classOf(p).includes(clsMarker)) return p;
      p = p.parent;
    }
  }
  return null;
}

/** 取祖先链（自近及远，含 wrapper 自身），只取 JsxElement / Fragment。 */
function ancestorChain(node: ts.Node): Array<{ name: string; cls: string; line: number }> {
  const out: Array<{ name: string; cls: string; line: number }> = [];
  let p: ts.Node | undefined = node.parent;
  while (p) {
    if (ts.isJsxElement(p)) {
      out.push({
        name: p.openingElement.tagName.getText(sf),
        cls: classOf(p),
        line: lineOf(p),
      });
    } else if (ts.isJsxFragment(p)) {
      out.push({ name: '<Fragment>', cls: '', line: 0 });
      break;
    }
    p = p.parent;
  }
  return out;
}

describe('JSX 嵌套层级（tsc 与字符串守卫都测不到的那一维）', () => {
  it('① ⭐⭐⭐ 能力标签不能是任何 grid 的**直接**子节点', () => {
    const shell = findWrapper('border-t border-claude-border', '能力标签（可选）');
    expect(shell, '没找到能力标签外壳').not.toBeNull();

    // ⚠️ 判据是「**直接**子节点」，不是「祖先链里不许有 grid」。
    //    区别是实质的：个性 Tab 本身就是 `lg:grid-cols-2` 的左右两栏
    //    （左栏 = 📋 基础信息，右栏 = 角色补充 + 对话设置），
    //    能力标签**在左栏内部**是完全正确的。
    //    bug 形态是它**自己**成了某个 grid 的一个 cell ⇒ 宽度只剩一列。
    const chain = ancestorChain(shell!);
    const directGridParent = chain[0] && /grid-cols-/.test(chain[0].cls);
    expect(
      directGridParent,
      `能力标签的直接父级是 grid（@${chain[0]?.line} ${chain[0]?.cls}）` +
        ' ⇒ 它自己成了一个 cell，宽度只剩一列（本次事故的形态）',
    ).toBeFalsy();

    // 正向：它必须挂在「📋 基础信息」那张卡（space-y-3 + p-4）下面
    expect(
      chain.some((n) => /space-y-3/.test(n.cls)),
      `祖先链里没找到基础信息卡片：\n${chain
        .map((n) => `  @${n.line} ${n.cls}`)
        .join('\n')}`,
    ).toBe(true);
    // 且它位于「个性 Tab 两栏 layout」之内（左栏），而不是自己构成一个 cell
    const tabLayout = chain.find((n) => /lg:grid-cols-2/.test(n.cls));
    expect(tabLayout, '没找到个性 Tab 的两栏 layout 祖先').toBeTruthy();
    expect(chain.indexOf(tabLayout!)).toBeGreaterThan(0);
  });

  it('② ⭐⭐ 能力标签外壳的直接父级应是普通 div（可占满整行）', () => {
    const shell = findWrapper('border-t border-claude-border', '能力标签（可选）');
    expect(shell).not.toBeNull();
    const parent = ancestorChain(shell!)[0];
    expect(parent, '能力标签外壳没有父容器').toBeTruthy();
    expect(
      parent!.cls,
      `直接父级带 grid-cols ⇒ 只占一列宽度：${parent!.cls}`,
    ).not.toMatch(/grid-cols-/);
  });
});