/**
 * visualEditorMode —— 「该用哪个可视化编辑器」的守卫。
 *
 * 钉住 3 件事：
 *   ① ⭐ deck（有 `.slide`）⇒ **画布编辑**；
 *   ② ⭐ 普通 HTML ⇒ **属性检视面板**（slide-editor 没有 `.slide` 就什么也编辑不了）；
 *   ③ ⭐ **读不到源文件 ⇒ 退回属性检视面板**（保守：inspector 对普通 HTML 一定能用）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../../../services/tauri', () => ({ invoke: mocks.invoke }));

import { resolveVisualEditorMode } from '../visualEditorMode';

const DECK = '<html><body><section class="slide bg-deep active">A</section></body></html>';
const PLAIN = '<html><body><h1>落地页</h1><img src="a.png"></body></html>';

beforeEach(() => {
  mocks.invoke.mockReset();
});

describe('resolveVisualEditorMode', () => {
  it('⭐ deck ⇒ 画布编辑', async () => {
    mocks.invoke.mockResolvedValue(DECK);
    await expect(resolveVisualEditorMode('/root', 'deck.html')).resolves.toBe('canvas');
    expect(mocks.invoke).toHaveBeenCalledWith('read_text_file', { root: '/root', path: 'deck.html' });
  });

  it('⭐ 普通 HTML ⇒ 属性检视面板', async () => {
    mocks.invoke.mockResolvedValue(PLAIN);
    await expect(resolveVisualEditorMode('/root', 'page.html')).resolves.toBe('inspector');
  });

  it('⭐ 读文件失败 ⇒ 退回属性检视面板（不抛）', async () => {
    mocks.invoke.mockRejectedValue(new Error('boom'));
    await expect(resolveVisualEditorMode('/root', 'page.html')).resolves.toBe('inspector');
  });

  it('⭐ 返回的不是字符串（web 形态的兜底对象）⇒ 属性检视面板', async () => {
    mocks.invoke.mockResolvedValue({ webMode: true });
    await expect(resolveVisualEditorMode('/root', 'page.html')).resolves.toBe('inspector');
  });
});
