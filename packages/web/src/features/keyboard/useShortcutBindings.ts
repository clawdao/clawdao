/**
 * features/keyboard/useShortcutBindings.ts —— 快捷键绑定的**读写**（落盘口径）
 * （v1.0.37 / plan 157）
 *
 * ## 落盘分两处（**有意为之**，不是遗漏）
 *
 * | 作用域 | 落在哪 | 为什么 |
 * |---|---|---|
 * | `native`（原生全局） | `AppSettings.shortcuts.<voiceInput\|screenshot\|toggleOverlay\|quickChat>` | 这四个字段**本来就存在**，此前没有消费者；复用它们 ⇒ 不另起一份真值 |
 * | `app`（应用内） | `AppSettings.keyboardShortcuts[id]` | 新字段（**Optional** ⇒ 旧持久化数据不受影响） |
 *
 * ## 写入口只有一个
 *
 * `updateSettings`（redux）⇒ store 的订阅会**自动落盘**（plan 150 收敛过的唯一出口）。
 * ⇒ 本文件**不**自己调 `saveSettings`（那会绕过合并、还会覆盖别人刚改的字段）。
 */
import { useCallback, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';
import { SHORTCUT_BY_ID, SHORTCUT_DEFINITIONS } from './definitions';

/** 当前生效的绑定（id → 规范格式的组合键）。 */
export type ShortcutBindings = Readonly<Record<string, string>>;

/** 绑定读写接口。 */
export interface ShortcutBindingsApi {
  /** 全部快捷键的当前绑定（含默认值回落） */
  bindings: ShortcutBindings;
  /** 改一个键（`id` 不存在 ⇒ 忽略） */
  setBinding: (id: string, combo: string) => void;
  /** 把某个键恢复成默认 */
  resetBinding: (id: string) => void;
  /** 全部恢复默认 */
  resetAll: () => void;
}

/**
 * 读 / 写快捷键绑定。
 */
export function useShortcutBindings(): ShortcutBindingsApi {
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);

  const bindings = useMemo<ShortcutBindings>(() => {
    const result: Record<string, string> = {};
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope === 'native' && definition.nativeKey) {
        const stored = settings?.shortcuts?.[definition.nativeKey];
        result[definition.id] = stored && stored.trim() ? stored : definition.defaultCombo;
      } else {
        const stored = settings?.keyboardShortcuts?.[definition.id];
        result[definition.id] = stored && stored.trim() ? stored : definition.defaultCombo;
      }
    }
    return result;
  }, [settings]);

  const setBinding = useCallback(
    (id: string, combo: string) => {
      const definition = SHORTCUT_BY_ID.get(id);
      if (!definition) return;

      if (definition.scope === 'native' && definition.nativeKey) {
        const current = settings?.shortcuts ?? {
          voiceInput: '',
          screenshot: '',
          toggleOverlay: '',
          quickChat: '',
        };
        dispatch(
          updateSettings({
            shortcuts: { ...current, [definition.nativeKey]: combo },
          }),
        );
        return;
      }

      const current = settings?.keyboardShortcuts ?? {};
      dispatch(
        updateSettings({
          keyboardShortcuts: { ...current, [id]: combo },
        }),
      );
    },
    [dispatch, settings],
  );

  const resetBinding = useCallback(
    (id: string) => {
      const definition = SHORTCUT_BY_ID.get(id);
      if (!definition) return;
      setBinding(id, definition.defaultCombo);
    },
    [setBinding],
  );

  const resetAll = useCallback(() => {
    const nativeShortcuts = { ...(settings?.shortcuts ?? {
      voiceInput: '',
      screenshot: '',
      toggleOverlay: '',
      quickChat: '',
    }) };
    const appShortcuts: Record<string, string> = {};

    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope === 'native' && definition.nativeKey) {
        nativeShortcuts[definition.nativeKey] = definition.defaultCombo;
      } else {
        appShortcuts[definition.id] = definition.defaultCombo;
      }
    }

    dispatch(updateSettings({ shortcuts: nativeShortcuts, keyboardShortcuts: appShortcuts }));
  }, [dispatch, settings]);

  return { bindings, setBinding, resetBinding, resetAll };
}
