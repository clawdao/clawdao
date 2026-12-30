/**
 * tours/*.json 的每个 target，都必须在源码里真的有对应的 data-guide-id。
 *
 * 为什么需要这一层：tour JSON 与 DOM 是两套东西，中间没有类型检查。
 * 锚点写错 ⇒ `resolveStepTarget()` 返回 null ⇒ antd 把气泡渲染在**屏幕正中**，
 * **不报错、不告警、测试全绿**。只有真机走查才发现「气泡怎么不跟着高亮走」。
 * （同 AGENTS.md §2026-10-11「plan 里写了 ≠ 代码里有」）
 *
 * 覆盖三类锚点：
 *   1. 字面量 `data-guide-id="apps.create"` —— 用 TypeScript AST 找真实 JSX
 *      属性（注释里的 `data-guide-id="..."` 不算，避免 JSDoc 误判成已落地）；
 *   2. 模板生成 `data-guide-id={`settings.${tab.key}`}` —— 扫模板 + 校验 key
 *      是否真的存在于该文件的 tab 列表里（否则模板在、key 不在，同样是死锚点）；
 *   3. 共享组件透传（如员工页 `<SessionListHeader newSessionGuideId="sessions.newSession" />`
 *      → 组件内 `{ 'data-guide-id': newSessionGuideId }`）—— 必须同时满足
 *      「调用点把字面量传给了该共享组件的该 prop」与「组件内把该 prop 透传到
 *      data-guide-id」，缺一不可（2026-12-30：修复 sessions.newSession /
 *      sessions.list 两例基线失败，此前扫描只认字面量属性，误报缺失）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as ts from 'typescript';
import { GUIDE_DEFINITIONS } from '../guideData';

// vitest 的 root 就是 apps/desktop；用 cwd 而不是 import.meta.url
// （后者在 jsdom 环境下解析不出文件系统路径，会得到 '/src'）。
const SRC_ROOT = join(process.cwd(), 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** 源码文本 + AST（TSX 同时覆盖 .ts / .tsx）。 */
const SOURCE_FILES = walk(SRC_ROOT).map((file) => {
  const text = readFileSync(file, 'utf8');
  return {
    file: file.slice(SRC_ROOT.length),
    text,
    sf: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
  };
});

const componentNameOf = (file: string) => basename(file).replace(/\.tsx?$/, '');

/**
 * 透传锚点：共享组件内把某个 prop 直接写进 `{ 'data-guide-id': prop }`。
 * 记录「组件名 → prop 名」，供调用点校验。
 */
const FORWARDERS: Array<{ component: string; prop: string }> = [];
/** 全部字面量 data-guide-id="..."（只认真的 JSX 属性，注释不算）。 */
const LITERAL_ANCHORS = new Set<string>();

for (const { file, sf } of SOURCE_FILES) {
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'data-guide-id') {
      const init = node.initializer;
      if (init && ts.isStringLiteral(init)) LITERAL_ANCHORS.add(init.text);
    }
    if (ts.isPropertyAssignment(node)) {
      const key = node.name;
      const isGuideKey =
        (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) &&
        key.text === 'data-guide-id';
      if (isGuideKey && ts.isIdentifier(node.initializer)) {
        FORWARDERS.push({
          component: componentNameOf(file),
          prop: node.initializer.text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

/**
 * 调用点透传的锚点：`<SessionListHeader newSessionGuideId="sessions.newSession" />`
 * 必须传给对应的共享组件，且该组件内确实把该 prop 透传给 data-guide-id。
 */
const FORWARDED_ANCHORS = new Set<string>();
for (const { sf } of SOURCE_FILES) {
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const prop = node.name.getText(sf);
      const forwarder = FORWARDERS.find((f) => f.prop === prop);
      if (forwarder) {
        const attrs = node.parent;
        const opening =
          attrs && (ts.isJsxOpeningElement(attrs.parent) || ts.isJsxSelfClosingElement(attrs.parent))
            ? attrs.parent
            : null;
        const tag = opening ? opening.tagName.getText(sf) : '';
        const init = node.initializer;
        if (tag === forwarder.component && init && ts.isStringLiteral(init)) {
          FORWARDED_ANCHORS.add(init.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

/**
 * 模板生成族：`data-guide-id={`settings.${tab.key}`}`。
 *
 * 判据（两条都要满足，缺一不可）：
 *   1. 锚点必须以该模板的**静态前缀**开头（前缀 = 反引号到第一个 `${` 之间的
 *      文本）。`apps.create` 不会被 `` `nav.${item.key}` `` 认领。
 *   2. 前缀之后的剩余部分必须在该文件里出现过（大小写不敏感）—— 即那个 key
 *      真的在 tabs 数组 / nav item 列表里，不是模板在、key 不在的死锚点。
 *
 * ⚠️ 早期版本用「把锚点拆成词、去全仓找每个词都出现的文件」，结果 App.tsx
 * （同时含 `nav.` 模板 + "apps" + "create"）把 `apps.create` 判成已落地 ——
 * **守卫恒真，等于没有守卫**（源码变异实验当场没红）。改成前缀匹配后立刻能分辨。
 */
const TEMPLATE_PREFIXES = SOURCE_FILES.flatMap(({ text }) =>
  [...text.matchAll(/data-guide-id=\{`([^`$]*)\$\{/g)].map((m) => m[1]),
);

function resolvesViaTemplate(anchor: string): boolean {
  if (TEMPLATE_PREFIXES.length === 0) return false;
  return TEMPLATE_PREFIXES.some((prefix) => {
    if (!prefix || !anchor.startsWith(prefix)) return false;
    const rest = anchor.slice(prefix.length);
    if (!rest) return false;
    return SOURCE_FILES.some(
      ({ text }) =>
        text.includes(`data-guide-id={\`${prefix}\${`) &&
        text.toLowerCase().includes(rest.toLowerCase()),
    );
  });
}

function anchorExists(anchor: string): boolean {
  return (
    LITERAL_ANCHORS.has(anchor) ||
    resolvesViaTemplate(anchor) ||
    FORWARDED_ANCHORS.has(anchor)
  );
}

const ALL_TARGETS = GUIDE_DEFINITIONS.flatMap((guide) =>
  (guide.steps ?? [])
    .filter((s) => s.target?.value)
    .map((s) => ({ guide: guide.name, title: s.title!, anchor: s.target!.value })),
);

describe('每个 tour 步骤的锚点在源码里都真实存在', () => {
  // 前提断言：扫描本身要真的扫到了东西，否则下面全绿是空转。
  it('扫描确实抓到了锚点（量具自检）', () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(50);
    expect(LITERAL_ANCHORS.size).toBeGreaterThan(10);
    expect(FORWARDED_ANCHORS.size).toBeGreaterThan(0);
  });

  it.each(ALL_TARGETS)('$guide → $title → $anchor', ({ anchor }) => {
    expect(
      anchorExists(anchor),
      `锚点「${anchor}」在源码里找不到 —— tour 气泡会静默落到屏幕正中。请在对应组件上加 data-guide-id="${anchor}"。`,
    ).toBe(true);
  });

  it('本批新增的页内锚点全部落地（不是只写在 JSON 里）', () => {
    // 逐页点名：这几个是本批新加的，最容易出现「JSON 写了、组件没改」。
    const mustExist = [
      'stage.header', 'stage.orgSwitcher', 'stage.dock', 'stage.composer',
      'sessions.newSession', 'sessions.list', 'sessions.dock', 'sessions.composer',
      'tasks.stats', 'tasks.list',
      'files.tree', 'files.search', 'files.toolbar', 'files.preview',
      'capabilities.tabs', 'capabilities.tabStaff', 'capabilities.tabSkills',
      'capabilities.tabMcp', 'capabilities.tabMemory', 'capabilities.tabDreaming',
      'apps.create', 'apps.import', 'apps.cards',
      'discover.tabs', 'discover.apps', 'discover.note',
      'settings.nav', 'settings.model', 'settings.security',
    ];
    for (const anchor of mustExist) {
      expect(
        anchorExists(anchor),
        `新增锚点 ${anchor} 没有落到任何组件上`,
      ).toBe(true);
    }
  });
});

describe('每个有引导的页都挂了入口按钮', () => {
  it('8 个 featureKey 都有 GuideHelpButton 落点', () => {
    const keys = [
      'stage', 'sessions', 'task-center', 'space',
      'capabilities', 'apps', 'discover', 'settings',
    ];
    const usages = SOURCE_FILES.filter((s) => s.text.includes('GuideHelpButton featureKey='));
    const mounted = new Set(
      usages.flatMap((s) =>
        [...s.text.matchAll(/GuideHelpButton featureKey="([^"]+)"/g)].map((m) => m[1]),
      ),
    );
    for (const key of keys) {
      expect(mounted.has(key), `${key} 页没有挂 GuideHelpButton，用户没有手动 replay 入口`).toBe(true);
    }
  });
});
