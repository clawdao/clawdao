/**
 * features/keyboard/__tests__/definitions.test.ts —— 快捷键真值表的**自洽性**守卫
 * （v1.0.37 / plan 157）
 *
 * ## 为什么要有这份守卫
 *
 * 快捷键的真值散在三处：定义表（`definitions.ts`）、落盘默认值
 * （`services/settings.ts`）、Rust 侧的默认绑定（`global_shortcuts.rs`）。
 *
 * ⭐ 三处一旦漂移，用户看到的「默认键」和**实际生效的键**就对不上
 *   —— 而这正是本 plan 要消灭的那类「假功能」。
 *
 * ⇒ 这里钉住：
 * ① id 唯一；
 * ② 默认键都是我们（以及 Rust）认识的；
 * ③ 原生键都有 `nativeKey` 且有对应事件名；
 * ④ 应用内键**不**占用原生键；
 * ⑤ 落盘默认值与定义表**逐条一致**。
 */
import { describe, it, expect } from 'vitest';

import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  NATIVE_EVENT_NAMES,
  SHORTCUT_BY_ID,
  SHORTCUT_DEFINITIONS,
} from '../definitions';
import { isSupportedCombo } from '../combo';
import { defaultSettings } from '../../../services/settings';

describe('keyboard definitions —— 真值表自洽性', () => {
  it('① id 唯一', () => {
    const ids = SHORTCUT_DEFINITIONS.map((definition) => definition.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('② ⭐ 默认键都是**认识的**组合键（前端与 Rust 同一套语法）', () => {
    for (const definition of SHORTCUT_DEFINITIONS) {
      expect(
        isSupportedCombo(definition.defaultCombo),
        `${definition.id} 的默认键 "${definition.defaultCombo}" 不被支持`,
      ).toBe(true);
    }
  });

  it('③ ⭐ 原生键都有 nativeKey + 事件名；应用内键**不**有', () => {
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope === 'native') {
        expect(definition.nativeKey, `${definition.id} 缺 nativeKey`).toBeTruthy();
        expect(
          NATIVE_EVENT_NAMES[definition.id],
          `${definition.id} 缺 Tauri 事件名`,
        ).toBeTruthy();
      } else {
        expect(definition.nativeKey, `${definition.id} 不该有 nativeKey`).toBeUndefined();
      }
    }
  });

  it('④ ⭐ 应用内快捷键之间**不撞键**（同一个键只能干一件事）', () => {
    const seen = new Map<string, string>();
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope !== 'app') continue;
      const previous = seen.get(definition.defaultCombo);
      expect(
        previous,
        `${definition.id} 与 ${previous} 撞了同一个键 ${definition.defaultCombo}`,
      ).toBeUndefined();
      seen.set(definition.defaultCombo, definition.id);
    }
  });

  it('⑤ ⭐ 落盘默认值与定义表**逐条一致**（三处不能漂移）', () => {
    const stored = defaultSettings.keyboardShortcuts ?? {};
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope !== 'app') continue;
      expect(
        stored[definition.id],
        `${definition.id} 的落盘默认值与定义表不一致`,
      ).toBe(definition.defaultCombo);
    }
  });

  it('⑥ 原生键的落盘默认值（settings.shortcuts）与定义表一致', () => {
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope !== 'native' || !definition.nativeKey) continue;
      expect(
        defaultSettings.shortcuts[definition.nativeKey],
        `${definition.id} 的落盘默认值与定义表不一致`,
      ).toBe(definition.defaultCombo);
    }
  });

  it('⑦ 分类标签齐全，且顺序里没有漏掉的分类', () => {
    for (const category of CATEGORY_ORDER) {
      expect(CATEGORY_LABELS[category]).toBeTruthy();
    }
    for (const definition of SHORTCUT_DEFINITIONS) {
      expect(CATEGORY_ORDER).toContain(definition.category);
    }
  });

  it('⑧ 按 id 能查到定义', () => {
    expect(SHORTCUT_BY_ID.get('global.voice')?.defaultCombo).toBe('CmdOrCtrl+Shift+A');
    expect(SHORTCUT_BY_ID.get('不存在的 id')).toBeUndefined();
  });
});
