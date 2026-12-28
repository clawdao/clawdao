/**
 * features/keyboard/useNativeShortcutSync.ts —— 把**原生全局快捷键**的绑定下发到 Rust
 * （v1.0.37 / plan 157）
 *
 * ## 为什么需要这一层
 *
 * 原生全局键（语音 / 截图 / 悬浮窗 / 快速对话）由 **Tauri 全局快捷键插件**注册 ——
 * 它们在应用**不在前台**时也要生效 ⇒ 渲染进程的 `keydown` 监听管不着。
 *
 * ⇒ 改键必须**下发到 Rust**，让 Rust 重新注册。
 *
 * ## 下发的内容
 *
 * `{ 组合键字符串: Tauri 事件名 }` —— 例如
 * `{ "CmdOrCtrl+Shift+A": "shortcut:voice" }`。
 *
 * ⚠️ 这条命令是**原生专属** ⇒ 用 `invokeNative`（不走 gateway 路由表），
 *   浏览器形态会抛错 ⇒ 这里 catch 掉并记日志（浏览器形态本来就没有全局快捷键）。
 */
import { useEffect, useMemo } from 'react';
import { invokeNative } from '../../services/tauri';
import { isSettingsWriterWindow } from '../../store/settingsPersistence';
import { NATIVE_EVENT_NAMES, SHORTCUT_DEFINITIONS } from './definitions';
import { useShortcutBindings } from './useShortcutBindings';

/**
 * 同步原生全局快捷键绑定到 Rust。
 *
 * ⭐ 依赖用**签名串**而不是对象本身 —— 否则每次渲染都会新建对象 ⇒ 下发风暴。
 *
 * ⚠️ **只有主窗口下发**：浮窗（`/overlay`）是独立 webview ⇒ 独立 Redux store
 *   ⇒ 它拿到的是**启动时的旧快照** ⇒ 让它下发会把用户刚改的键**改回去**
 *   （与 plan 150「浮窗落盘覆盖主窗口」是同一类事故）。
 */
export function useNativeShortcutSync(): void {
  const { bindings } = useShortcutBindings();

  const nativeBindings = useMemo(() => {
    const map: Record<string, string> = {};
    for (const definition of SHORTCUT_DEFINITIONS) {
      if (definition.scope !== 'native') continue;
      const eventName = NATIVE_EVENT_NAMES[definition.id];
      if (!eventName) continue;
      const combo = bindings[definition.id];
      if (!combo) continue;
      map[combo] = eventName;
    }
    return map;
  }, [bindings]);

  const signature = JSON.stringify(nativeBindings);

  useEffect(() => {
    if (typeof window !== 'undefined' && !isSettingsWriterWindow(window.location.pathname)) {
      return;
    }
    invokeNative<void>('apply_global_shortcut_bindings', { bindings: nativeBindings }).catch(
      (error) => {
        console.warn('[keyboard] 原生全局快捷键下发失败（浏览器形态属正常）:', error);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}
