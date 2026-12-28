//! `global_shortcuts.rs` —— **原生全局快捷键**的动态绑定（v1.0.37 / plan 157）
//!
//! ## 背景：修一个「注册了但永远不触发」的真 bug
//!
//! 原来的实现（`lib.rs` 内联）在插件 handler 里**比字符串**：
//!
//! ```ignore
//! let s = shortcut.to_string();              // macOS 上实际是 "shift+super+KeyA"
//! match s.as_str() {
//!     "CmdOrCtrl+Shift+A" => "shortcut:voice", // ← 永远匹配不上
//!     _ => return,
//! }
//! ```
//!
//! `global-hotkey` 的 `HotKey::to_string()` 输出的是**规范化小写形态**
//! （`shift+super+KeyA`），与注册时用的 `CmdOrCtrl+Shift+A` **不是同一个字符串**
//! ⇒ 这 4 个全局快捷键**注册进了 OS，但事件从来没发出来过**（死功能）。
//!
//! ## 修法
//!
//! - 绑定表存 **`Shortcut` 值**（`HotKey` 是 `Copy + Eq + Hash` ⇒ 可直接当 map key）
//!   ⇒ handler 按**值**查表，不比字符串；
//! - 绑定表是 **managed state**（`GlobalShortcutBindings`）⇒ 改键 = 下发新表。
//!
//! ## 单一机制
//!
//! 旧的 `shortcut.rs` 里那对 `register_shortcut_cmd` / `unregister_shortcut_cmd`
//! **没有任何调用方**（前端从来没调过），而且它把 `CmdOrCtrl` 解析成
//! `SUPER | CONTROL`（要同时按 ⌘ 和 Ctrl，本身也是错的）⇒ 本 plan **删掉**，
//! 不留第二套机制（coding-standards §10）。

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

/// 默认绑定：组合键字符串 → Tauri 事件名。
///
/// ⭐ 这四个事件名是**前端与 Rust 的契约**（前端 `features/keyboard/definitions.ts`
///   的 `NATIVE_EVENT_NAMES` 是同一份）。
pub const DEFAULT_BINDINGS: [(&str, &str); 4] = [
    ("CmdOrCtrl+Shift+A", "shortcut:voice"),
    ("CmdOrCtrl+Shift+S", "shortcut:screenshot"),
    ("CmdOrCtrl+Shift+O", "shortcut:overlay"),
    ("CmdOrCtrl+Shift+C", "shortcut:chat"),
];

/// 当前生效的全局快捷键绑定（**managed state**）。
///
/// ⭐ 用 `Mutex<HashMap<Shortcut, String>>`：键是 `Shortcut`（`HotKey`）本身，
///   值是事件名。
#[derive(Default)]
pub struct GlobalShortcutBindings {
    inner: Mutex<HashMap<Shortcut, String>>,
}

impl GlobalShortcutBindings {
    /// 这个快捷键对应的事件名（没绑定 ⇒ `None`）。
    pub fn resolve(&self, shortcut: &Shortcut) -> Option<String> {
        self.inner.lock().ok()?.get(shortcut).cloned()
    }

    /// 换掉整张表。
    fn replace(&self, map: HashMap<Shortcut, String>) {
        match self.inner.lock() {
            Ok(mut guard) => *guard = map,
            Err(poisoned) => {
                // ⭐ 中毒了的锁也要能救回来 —— 否则一次 panic 就让所有
                //   全局快捷键永久失效。
                let mut guard = poisoned.into_inner();
                *guard = map;
            }
        }
    }

    /// 当前已注册的快捷键（注销旧绑定时用）。
    fn snapshot(&self) -> Vec<Shortcut> {
        match self.inner.lock() {
            Ok(guard) => guard.keys().copied().collect(),
            Err(poisoned) => poisoned.into_inner().keys().copied().collect(),
        }
    }
}

/// 解析组合键字符串（`CmdOrCtrl+Shift+A`）。
///
/// ⭐ 交给 `global-hotkey` 自己的解析器（`FromStr`）——
///   它知道 `CmdOrCtrl` 在 mac 上是 ⌘、在其它平台是 Ctrl。
pub fn parse_shortcut(combo: &str) -> Result<Shortcut, String> {
    combo
        .parse::<Shortcut>()
        .map_err(|error| format!("无法识别的快捷键 \"{}\": {}", combo, error))
}

/// 把「组合键字符串 → 事件名」的表**应用到 app**：
/// 注销旧的 ⇒ 注册新的 ⇒ 换表。
pub fn apply_bindings(
    app: &AppHandle,
    bindings: &HashMap<String, String>,
) -> Result<(), String> {
    // ① 先全部解析 —— 有一个不合法就**整体不生效**（避免半套绑定）。
    let mut parsed: HashMap<Shortcut, String> = HashMap::new();
    for (combo, event_name) in bindings {
        parsed.insert(parse_shortcut(combo)?, event_name.clone());
    }

    let state = app.state::<GlobalShortcutBindings>();

    // ② 注销旧的
    for shortcut in state.snapshot() {
        if let Err(error) = app.global_shortcut().unregister(shortcut) {
            eprintln!("[warn] 注销全局快捷键失败: {}", error);
        }
    }

    // ③ 注册新的
    for shortcut in parsed.keys() {
        if let Err(error) = app.global_shortcut().register(*shortcut) {
            // ⚠️ 注册失败（多半是**被别的应用占用**）⇒ 只警告，不整体失败：
            //   其余快捷键仍然可用。
            eprintln!("[warn] 注册全局快捷键失败（可能被其它应用占用）: {}", error);
        }
    }

    // ④ 换表
    state.replace(parsed);
    Ok(())
}

/// 注册默认绑定（启动时用）。
pub fn register_defaults(app: &AppHandle) {
    let defaults: HashMap<String, String> = DEFAULT_BINDINGS
        .iter()
        .map(|(combo, event_name)| (combo.to_string(), event_name.to_string()))
        .collect();
    if let Err(error) = apply_bindings(app, &defaults) {
        eprintln!("[warn] 注册默认全局快捷键失败: {}", error);
    }
}

/// Tauri command：前端改键后下发新绑定。
///
/// ⚠️ `bindings` 是 `HashMap<组合键字符串, 事件名>` —— 与
///   前端 `features/keyboard/useNativeShortcutSync.ts` 的载荷一致。
#[tauri::command]
pub fn apply_global_shortcut_bindings(
    app: AppHandle,
    bindings: HashMap<String, String>,
) -> Result<(), String> {
    apply_bindings(&app, &bindings)
}

/// 插件 handler：按下快捷键 ⇒ 按**值**查表 ⇒ 发事件。
///
/// ⭐ 这一段就是那个 bug 的修复点：原来比的是 `to_string()` 的规范化形态，
///   与注册时的写法对不上 ⇒ 永远不触发。
pub fn emit_for_shortcut(app: &AppHandle, shortcut: &Shortcut, pressed: bool) {
    if !pressed {
        return;
    }
    let bindings = app.state::<GlobalShortcutBindings>();
    if let Some(event_name) = bindings.resolve(shortcut) {
        let _ = app.emit(event_name.as_str(), ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_global_shortcut::{Code, Modifiers};

    #[test]
    /// 默认的四个组合键都能被解析（前端与 Rust 用的是同一套语法）
    fn default_bindings_all_parse() {
        for (combo, event_name) in DEFAULT_BINDINGS {
            let shortcut =
                parse_shortcut(combo).unwrap_or_else(|e| panic!("{} 应可解析: {}", combo, e));
            let expected_key = combo.rsplit('+').next().unwrap_or_default();
            let expected_code = match expected_key {
                "A" => Code::KeyA,
                "S" => Code::KeyS,
                "O" => Code::KeyO,
                "C" => Code::KeyC,
                other => panic!("未预期的键: {}", other),
            };
            assert_eq!(shortcut.key, expected_code);
            assert!(shortcut.mods.contains(Modifiers::SHIFT));
            assert!(!event_name.is_empty());
        }
    }

    #[test]
    /// 解析出来的键位是对的（不是被静默接受）
    fn parsed_key_is_exact() {
        let shortcut = parse_shortcut("CmdOrCtrl+Shift+A").expect("应能解析");
        assert_eq!(shortcut.key, Code::KeyA);
        assert!(shortcut.mods.contains(Modifiers::SHIFT));
        // CmdOrCtrl 在 mac 上是 ⌘、其它平台是 Ctrl —— 两个都验。
        assert!(
            shortcut.mods.contains(Modifiers::SUPER)
                || shortcut.mods.contains(Modifiers::CONTROL)
        );
    }

    #[test]
    /// 不认识的键位要**报错**（而不是默默绑成别的东西）
    fn unknown_key_is_rejected() {
        assert!(parse_shortcut("CmdOrCtrl+NotAKey").is_err());
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("CmdOrCtrl+A+B").is_err());
    }

    #[test]
    /// 绑定表按**值**查（这正是原 bug 的修复点：不再比字符串）
    fn bindings_resolve_by_value() {
        let bindings = GlobalShortcutBindings::default();
        let shortcut = parse_shortcut("CmdOrCtrl+Shift+A").unwrap();

        let mut map = HashMap::new();
        map.insert(shortcut, "shortcut:voice".to_string());
        bindings.replace(map);

        assert_eq!(bindings.resolve(&shortcut).as_deref(), Some("shortcut:voice"));

        // 另一个键查不到
        let other = parse_shortcut("CmdOrCtrl+Shift+B").unwrap();
        assert_eq!(bindings.resolve(&other), None);
    }

    #[test]
    /// 换表之后旧绑定**不再**命中（改键真的生效）
    fn rebinding_replaces_old_entry() {
        let bindings = GlobalShortcutBindings::default();
        let old = parse_shortcut("CmdOrCtrl+Shift+A").unwrap();
        let new = parse_shortcut("CmdOrCtrl+Shift+K").unwrap();

        let mut map = HashMap::new();
        map.insert(old, "shortcut:voice".to_string());
        bindings.replace(map);

        let mut map = HashMap::new();
        map.insert(new, "shortcut:voice".to_string());
        bindings.replace(map);

        assert_eq!(bindings.resolve(&old), None);
        assert_eq!(bindings.resolve(&new).as_deref(), Some("shortcut:voice"));
    }
}
