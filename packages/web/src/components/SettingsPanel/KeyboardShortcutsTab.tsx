/**
 * components/SettingsPanel/KeyboardShortcutsTab.tsx —— 「快捷键」设置页
 * （v1.0.37 / plan 157）
 *
 * ## 这一页能做什么
 *
 * - 看全 app 的快捷键（**唯一真值表** `features/keyboard/definitions.ts`）
 * - 改键（点一下 ⇒ 录制）
 * - 恢复默认（单个 / 全部）
 *
 * ⚠️ **改键必须真能生效**：
 * - 应用内快捷键 ⇒ 渲染进程的全局派发器读的就是这里的绑定；
 * - 原生全局快捷键 ⇒ 落盘后由 `useNativeShortcutSync` 下发到 Rust 重新注册。
 */
import React from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/solid';
import ShortcutRecorder from '../../features/keyboard/ShortcutRecorder';
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  SHORTCUT_DEFINITIONS,
} from '../../features/keyboard/definitions';
import { formatCombo } from '../../features/keyboard/combo';
import { useShortcutBindings } from '../../features/keyboard/useShortcutBindings';

const KeyboardShortcutsTab: React.FC = () => {
  const { bindings, setBinding, resetBinding, resetAll } = useShortcutBindings();

  const hasAnyChange = SHORTCUT_DEFINITIONS.some(
    (definition) => bindings[definition.id] !== definition.defaultCombo,
  );

  return (
    <div className="space-y-6" data-testid="keyboard-shortcuts-tab">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-medium text-claude-text">快捷键</h3>
          <p className="mt-1 text-sm text-claude-textSecondary">
            点一下键位框就能改键。「全局」分类里的快捷键在应用切到后台时也生效。
          </p>
        </div>
        <button
          onClick={resetAll}
          disabled={!hasAnyChange}
          className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
            hasAnyChange
              ? 'border border-claude-border text-claude-text hover:bg-claude-surfaceInset'
              : 'border border-claude-border text-claude-textTertiary cursor-default'
          }`}
        >
          <ArrowPathIcon className="w-4 h-4" />
          恢复默认
        </button>
      </div>

      {CATEGORY_ORDER.map((category) => {
        const definitions = SHORTCUT_DEFINITIONS.filter((item) => item.category === category);
        if (definitions.length === 0) return null;

        return (
          <section
            key={category}
            data-testid={`shortcut-group-${category}`}
            className="rounded-xl border border-claude-border bg-claude-bg overflow-hidden"
          >
            <header className="px-4 py-2.5 border-b border-claude-border bg-claude-surfaceInset/40">
              <h4 className="text-sm font-semibold text-claude-text">{CATEGORY_LABELS[category]}</h4>
            </header>
            <ul className="divide-y divide-claude-border">
              {definitions.map((definition) => {
                const current = bindings[definition.id] ?? definition.defaultCombo;
                const isChanged = current !== definition.defaultCombo;
                return (
                  <li
                    key={definition.id}
                    className="flex items-center justify-between gap-4 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm text-claude-text">{definition.label}</div>
                      {definition.description && (
                        <div className="mt-0.5 text-xs text-claude-textTertiary">
                          {definition.description}
                        </div>
                      )}
                      {isChanged && (
                        <div className="mt-0.5 text-xs text-claude-textTertiary">
                          默认：{formatCombo(definition.defaultCombo)}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {isChanged && (
                        <button
                          onClick={() => resetBinding(definition.id)}
                          className="px-2 py-1 rounded text-xs text-claude-textSecondary hover:bg-claude-surfaceInset"
                        >
                          还原
                        </button>
                      )}
                      <ShortcutRecorder
                        value={current}
                        disabled={!definition.customizable}
                        ariaLabel={`${definition.label} 快捷键`}
                        onChange={(combo) => setBinding(definition.id, combo)}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
};

export default KeyboardShortcutsTab;
