/**
 * features/contextMenu/__tests__/editOps.test.ts —— 右键菜单的基础编辑操作
 * （v1.0.37 / plan 157）
 *
 * ## 用户要的是「**真能用**」的基础操作
 *
 * 「点了没反应」的右键菜单比没有更糟 ⇒ 这里逐条钉住：
 * 复制（选区 / 输入框值 / 右键目标文本）、粘贴（插进光标处）、
 * 全选、剪切，以及**降级必须可见**（剪贴板被拒 ⇒ 明确报错，不是静默）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import {
  copyFromContext,
  cutFromContext,
  pasteIntoContext,
  selectAllInContext,
  isTextEditable,
  linkAt,
  writeClipboard,
} from '../editOps';

describe('contextMenu editOps —— 基础编辑操作', () => {
  let written: string[] = [];

  beforeEach(() => {
    written = [];
    document.body.innerHTML = '';
    // ⭐ 清掉**上一个用例**留下的选区 —— document selection 是全局的，
    //   不清会让「复制」用例读到上一个用例的选区（跨用例污染）。
    window.getSelection()?.removeAllRanges();
    // jsdom 没有 Clipboard API ⇒ 装一个**可断言**的桩。
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          written.push(text);
        }),
        readText: vi.fn(async () => '来自剪贴板'),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('① 复制：优先复制**选区**文本', async () => {
    const host = document.createElement('div');
    host.innerHTML = '<span>你好，世界</span>';
    document.body.appendChild(host);

    const range = document.createRange();
    range.selectNodeContents(host.querySelector('span')!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const result = await copyFromContext(host);
    expect(result.ok).toBe(true);
    expect(written).toEqual(['你好，世界']);
  });

  it('② 复制：没有选区时复制**聚焦输入框**的值', async () => {
    const input = document.createElement('input');
    input.value = '输入框里的字';
    document.body.appendChild(input);
    input.focus();

    const result = await copyFromContext(input);
    expect(result.ok).toBe(true);
    expect(written).toEqual(['输入框里的字']);
  });

  it('③ 复制：都没有时复制**右键目标**的文本', async () => {
    const target = document.createElement('div');
    target.textContent = '目标文本';
    document.body.appendChild(target);

    const result = await copyFromContext(target);
    expect(result.ok).toBe(true);
    expect(written).toEqual(['目标文本']);
  });

  it('④ 复制：什么都没有 ⇒ 明确报 empty（不是静默）', async () => {
    const target = document.createElement('div');
    target.textContent = '';
    document.body.appendChild(target);

    const result = await copyFromContext(target);
    expect(result).toEqual({ ok: false, reason: 'empty' });
  });

  it('⑤ ⭐ 粘贴：文本插进输入框**光标处**，并派发 input 事件（React 受控组件要收到）', async () => {
    const input = document.createElement('input');
    input.value = 'AB';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(1, 1);

    const events: string[] = [];
    input.addEventListener('input', () => events.push('input'));

    const result = await pasteIntoContext(input);
    expect(result.ok).toBe(true);
    expect(input.value).toBe('A来自剪贴板B');
    expect(events).toEqual(['input']);
  });

  it('⑥ 粘贴：读不到剪贴板且 execCommand 也不行 ⇒ 报 clipboard-denied（**可见**）', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => undefined),
        readText: vi.fn(async () => {
          throw new Error('denied');
        }),
      },
    });
    // jsdom 里 execCommand 不存在 ⇒ 降级路径必然失败
    const originalExec = (document as unknown as { execCommand?: unknown }).execCommand;
    (document as unknown as { execCommand?: unknown }).execCommand = () => false;

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    const result = await pasteIntoContext(input);
    expect(result).toEqual({ ok: false, reason: 'clipboard-denied' });

    (document as unknown as { execCommand?: unknown }).execCommand = originalExec;
  });

  it('⑦ 粘贴：没有可编辑目标 ⇒ no-target', async () => {
    const result = await pasteIntoContext(null);
    expect(result).toEqual({ ok: false, reason: 'no-target' });
  });

  it('⑧ 全选：输入框 ⇒ 选中全部内容', () => {
    const input = document.createElement('input');
    input.value = '一二三';
    document.body.appendChild(input);
    input.focus();

    const result = selectAllInContext(input);
    expect(result.ok).toBe(true);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(3);
  });

  it('⑨ 全选：页面声明的 selectAllTarget 优先于右键目标', () => {
    const region = document.createElement('div');
    region.innerHTML = '<p>区域文本</p>';
    const target = document.createElement('span');
    document.body.append(region, target);

    const result = selectAllInContext(target, region);
    expect(result.ok).toBe(true);
    expect(window.getSelection()?.toString()).toContain('区域文本');
  });

  it('⑩ 剪切：可编辑元素里有选区 ⇒ 复制并删除', async () => {
    const input = document.createElement('input');
    input.value = 'ABCD';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(1, 3);

    const result = await cutFromContext(input);
    expect(result.ok).toBe(true);
    expect(written).toEqual(['BC']);
    expect(input.value).toBe('AD');
  });

  it('⑪ 剪切：没有可编辑元素 ⇒ no-target', async () => {
    const result = await cutFromContext(null);
    expect(result).toEqual({ ok: false, reason: 'no-target' });
  });

  it('⑫ 可编辑判定：textarea / input 算，select / div 不算', () => {
    const textarea = document.createElement('textarea');
    const input = document.createElement('input');
    const select = document.createElement('select');
    const div = document.createElement('div');

    expect(isTextEditable(textarea)).toBe(true);
    expect(isTextEditable(input)).toBe(true);
    expect(isTextEditable(select)).toBe(false);
    expect(isTextEditable(div)).toBe(false);
    expect(isTextEditable(null)).toBe(false);
  });

  it('⑬ 链接：右键落在 <a> 内 ⇒ 拿得到 href', () => {
    const anchor = document.createElement('a');
    anchor.href = 'https://example.com/docs';
    const child = document.createElement('span');
    anchor.appendChild(child);
    document.body.appendChild(anchor);

    expect(linkAt(child)).toBe('https://example.com/docs');
    expect(linkAt(document.createElement('div'))).toBeNull();
  });

  it('⑭ 写剪贴板：成功返回 true', async () => {
    const ok = await writeClipboard('hello');
    expect(ok).toBe(true);
    expect(written).toEqual(['hello']);
  });

  it('⑮ 写剪贴板：空串直接 false（不去打扰系统）', async () => {
    expect(await writeClipboard('')).toBe(false);
  });
});
