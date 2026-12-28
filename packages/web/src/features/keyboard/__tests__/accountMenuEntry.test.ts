/**
 * features/keyboard/__tests__/accountMenuEntry.test.ts —— 账号菜单「快捷键」入口
 * （v1.0.37 / plan 157）
 *
 * ## 用户 2026-11-27 截图 2 的验收点
 *
 * 头像下拉菜单里标了一个「**快捷键**」的位置：在「检查更新」**之下**、
 * 「教程」**之上**。
 *
 * ⭐ 为什么用**源码守卫**而不是组件测试：
 *   `App.tsx` 有 3000 行、依赖半个 app ⇒ 挂起来测成本极高、还脆。
 *   而这个需求的核心是「**位置**」⇒ 静态判据更直接、更不会假绿。
 *
 *   ⚠️ 静态判据的纪律（memory：「某处出现过 X」≠「那里用了 X」）：
 *   这里**不**只查「文件里出现过『快捷键』这三个字」，而是
 *   ① 先切出**账号菜单那一段**（`accountMenuOpen` 渲染块），
 *   ② 再断言三行文字在这段里的**先后顺序**。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(here, '../../../App.tsx'), 'utf8');

/** 切出账号菜单（下拉）那一段源码。 */
function extractAccountMenu(source: string): string {
  const start = source.indexOf('{accountMenuOpen && (');
  expect(start, 'App.tsx 里找不到账号菜单渲染块').toBeGreaterThan(-1);

  // 账号菜单是一个 `<>…</>` 片段 ⇒ 用片段闭合作为结束标记。
  const end = source.indexOf('</>\n            )}', start);
  expect(end, '账号菜单渲染块没有正常闭合').toBeGreaterThan(start);

  return source.slice(start, end);
}

describe('账号菜单 —— 快捷键入口', () => {
  const menu = extractAccountMenu(appSource);

  it('① ⭐ 账号菜单里有「快捷键」这一行', () => {
    expect(menu).toContain('快捷键');
  });

  it('② ⭐ 位置正确：在「检查更新」之下、「教程」之上（用户 2026-11-27 截图 2）', () => {
    const updateIndex = menu.indexOf('检查更新');
    const shortcutIndex = menu.indexOf('快捷键');
    const helpIndex = menu.indexOf('教程');

    expect(updateIndex, '账号菜单里找不到「检查更新」').toBeGreaterThan(-1);
    expect(shortcutIndex, '账号菜单里找不到「快捷键」').toBeGreaterThan(-1);
    expect(helpIndex, '账号菜单里找不到「教程」').toBeGreaterThan(-1);

    expect(updateIndex).toBeLessThan(shortcutIndex);
    expect(shortcutIndex).toBeLessThan(helpIndex);
  });

  it('③ 这一行点的是「打开速查弹窗」，不是别的动作', () => {
    // 入口按钮必须打开速查弹窗（查阅），改键在「系统设置 › 快捷键」里做。
    expect(appSource).toContain('setShortcutGuideOpen(true)');
    expect(appSource).toContain('<ShortcutGuideModal');
  });
});
