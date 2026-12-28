/**
 * features/keyboard/__tests__/combo.test.ts —— 组合键的解析 / 匹配 / 展示
 * （v1.0.37 / plan 157）
 *
 * ## 这里钉的是「改键之后，按的还是那个键」
 *
 * ⚠️ 平台差异是**两套**修饰键语义（不是一套公式套两边）：
 * - macOS：`CmdOrCtrl` 与 `Cmd` **都是 ⌘**；`Ctrl` 是独立的 ⌃
 * - Windows / Linux：`CmdOrCtrl` 与 `Ctrl` **都是 Ctrl**；`Meta` 是独立的 Win 键
 */
import { describe, it, expect, afterEach } from 'vitest';

import {
  comboFromEvent,
  formatCombo,
  isSupportedCombo,
  matchesCombo,
  normalizeCombo,
  parseCombo,
} from '../combo';

/** 造一个键盘事件（jsdom 里 KeyboardEvent 支持构造）。 */
function keyEvent(init: Partial<KeyboardEventInit> & { key: string }): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}

/** 临时把平台伪装成 macOS。 */
function pretendMac(): void {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
}

function pretendWindows(): void {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
}

describe('keyboard combo —— 组合键', () => {
  afterEach(() => {
    pretendWindows();
  });

  describe('解析', () => {
    it('① CmdOrCtrl+Shift+A ⇒ primary + shift + A', () => {
      const parsed = parseCombo('CmdOrCtrl+Shift+A');
      expect(parsed).not.toBeNull();
      expect(parsed?.primary).toBe(true);
      expect(parsed?.shift).toBe(true);
      expect(parsed?.key).toBe('A');
    });

    it('② 符号键归一化：comma ⇒ ","，slash ⇒ "/"', () => {
      expect(parseCombo('CmdOrCtrl+,')?.key).toBe(',');
      expect(parseCombo('CmdOrCtrl+Comma')?.key).toBe(',');
      expect(parseCombo('CmdOrCtrl+/')?.key).toBe('/');
      expect(parseCombo('CmdOrCtrl+Slash')?.key).toBe('/');
    });

    it('③ 两个主键 / 没有主键 ⇒ 解析失败', () => {
      expect(parseCombo('CmdOrCtrl+A+B')).toBeNull();
      expect(parseCombo('CmdOrCtrl+Shift')).toBeNull();
      expect(parseCombo('')).toBeNull();
    });

    it('④ normalizeCombo 产出**规范顺序**', () => {
      expect(normalizeCombo('Shift+CmdOrCtrl+A')).toBe('CmdOrCtrl+Shift+A');
      expect(normalizeCombo('cmdorctrl+a')).toBe('CmdOrCtrl+A');
    });
  });

  describe('支持性', () => {
    it('⑤ 认识的键 ⇒ true；不认识的 ⇒ false', () => {
      expect(isSupportedCombo('CmdOrCtrl+Shift+A')).toBe(true);
      expect(isSupportedCombo('CmdOrCtrl+,')).toBe(true);
      expect(isSupportedCombo('CmdOrCtrl+/')).toBe(true);
      expect(isSupportedCombo('CmdOrCtrl+F5')).toBe(true);
      expect(isSupportedCombo('CmdOrCtrl+NotAKey')).toBe(false);
    });
  });

  describe('事件 → 组合键', () => {
    it('⑥ ⌘+A（mac）⇒ CmdOrCtrl+A', () => {
      pretendMac();
      const combo = comboFromEvent(keyEvent({ key: 'a', metaKey: true }));
      expect(combo).toBe('CmdOrCtrl+A');
    });

    it('⑦ Ctrl+A（windows）⇒ CmdOrCtrl+A', () => {
      pretendWindows();
      const combo = comboFromEvent(keyEvent({ key: 'a', ctrlKey: true }));
      expect(combo).toBe('CmdOrCtrl+A');
    });

    it('⑧ 纯修饰键本身不算一次「按下」', () => {
      expect(comboFromEvent(keyEvent({ key: 'Shift', shiftKey: true }))).toBeNull();
      expect(comboFromEvent(keyEvent({ key: 'Control', ctrlKey: true }))).toBeNull();
    });

    it('⑨ 不认识的主键 ⇒ null（不是乱猜一个）', () => {
      expect(comboFromEvent(keyEvent({ key: 'Unidentified' }))).toBeNull();
    });
  });

  describe('匹配（精确比较所有修饰位）', () => {
    it('⑩ ⭐ mac：⌘+A 命中 CmdOrCtrl+A；⌃+A（真 Ctrl）**不**命中', () => {
      pretendMac();
      expect(matchesCombo(keyEvent({ key: 'a', metaKey: true }), 'CmdOrCtrl+A')).toBe(true);
      expect(matchesCombo(keyEvent({ key: 'a', ctrlKey: true }), 'CmdOrCtrl+A')).toBe(false);
    });

    it('⑪ ⭐ windows：Ctrl+A 命中 CmdOrCtrl+A；Win+A **不**命中', () => {
      pretendWindows();
      expect(matchesCombo(keyEvent({ key: 'a', ctrlKey: true }), 'CmdOrCtrl+A')).toBe(true);
      expect(matchesCombo(keyEvent({ key: 'a', metaKey: true }), 'CmdOrCtrl+A')).toBe(false);
    });

    it('⑫ 多余的修饰键 ⇒ 不命中（⌘⌥A 不该命中 ⌘A）', () => {
      pretendMac();
      expect(matchesCombo(keyEvent({ key: 'a', metaKey: true, altKey: true }), 'CmdOrCtrl+A')).toBe(false);
      expect(matchesCombo(keyEvent({ key: 'a', metaKey: true, shiftKey: true }), 'CmdOrCtrl+A')).toBe(false);
    });

    it('⑬ ⇧ 与字母键组合能区分（⌘⇧A ≠ ⌘A）', () => {
      pretendMac();
      expect(matchesCombo(keyEvent({ key: 'A', metaKey: true, shiftKey: true }), 'CmdOrCtrl+Shift+A')).toBe(true);
      expect(matchesCombo(keyEvent({ key: 'A', metaKey: true, shiftKey: true }), 'CmdOrCtrl+A')).toBe(false);
    });

    it('⑭ 符号键能匹配（⌘, / ⌘/）', () => {
      pretendMac();
      expect(matchesCombo(keyEvent({ key: ',', metaKey: true }), 'CmdOrCtrl+,')).toBe(true);
      expect(matchesCombo(keyEvent({ key: '/', metaKey: true }), 'CmdOrCtrl+/')).toBe(true);
    });
  });

  describe('展示', () => {
    it('⑮ mac 显示 ⌘⇧A；windows 显示 Ctrl+Shift+A', () => {
      expect(formatCombo('CmdOrCtrl+Shift+A', true)).toBe('⌘⇧A');
      expect(formatCombo('CmdOrCtrl+Shift+A', false)).toBe('Ctrl+Shift+A');
    });

    it('⑯ 认不出来的组合键原样返回（不吞掉）', () => {
      expect(formatCombo('乱写的', true)).toBe('乱写的');
    });
  });
});
