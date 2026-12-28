//! 输入注入（CGEvent）：指针 move / click / double / right / scroll + 键盘 type / press。
//!
//! ⚠️ 全部需要**辅助功能授权**（TCC），没授权时 `require_accessibility()` 如实报错，
//!    不静默失败。

use std::ffi::c_void;
use std::ptr;

use crate::computer_use::{KeyboardRequest, PointerRequest, GRID_MAX};
use super::ffi::{
    CGEventCreateKeyboardEvent, CGEventCreateMouseEvent, CGEventCreateScrollWheelEvent,
    CGEventKeyboardSetUnicodeString, CGEventPost, CGEventSetFlags,
    CGEventSetIntegerValueField, CGWarpMouseCursorPosition, CFRelease, CGPoint,
    K_CG_EVENT_FLAG_MASK_ALTERNATE, K_CG_EVENT_FLAG_MASK_COMMAND, K_CG_EVENT_FLAG_MASK_CONTROL,
    K_CG_EVENT_FLAG_MASK_SHIFT, K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_UP,
    K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_UP,
    K_CG_HID_EVENT_TAP, K_CG_MOUSE_BUTTON_LEFT, K_CG_MOUSE_BUTTON_RIGHT,
    K_CG_MOUSE_EVENT_CLICK_STATE, K_CG_SCROLL_EVENT_UNIT_PIXEL,
};
use super::{grid_to_point, main_bounds, require_accessibility};

fn post_mouse(mouse_type: u32, point: CGPoint, button: u32, click_state: i64) {
    // SAFETY: 事件对象用完即释放；tap 为常量。
    unsafe {
        let ev = CGEventCreateMouseEvent(ptr::null_mut(), mouse_type, point, button);
        if ev.is_null() {
            return;
        }
        if click_state > 0 {
            CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_CLICK_STATE, click_state);
        }
        CGEventPost(K_CG_HID_EVENT_TAP, ev);
        CFRelease(ev);
    }
}

fn click_at(point: CGPoint, right: bool, times: u32) {
    let (down, up, button) = if right {
        (
            K_CG_EVENT_RIGHT_MOUSE_DOWN,
            K_CG_EVENT_RIGHT_MOUSE_UP,
            K_CG_MOUSE_BUTTON_RIGHT,
        )
    } else {
        (
            K_CG_EVENT_LEFT_MOUSE_DOWN,
            K_CG_EVENT_LEFT_MOUSE_UP,
            K_CG_MOUSE_BUTTON_LEFT,
        )
    };
    for i in 1..=times {
        post_mouse(down, point, button, i as i64);
        post_mouse(up, point, button, i as i64);
    }
}

pub fn pointer(req: &PointerRequest) -> Result<(), String> {
    require_accessibility()?;
    if !(0.0..=GRID_MAX).contains(&req.x) || !(0.0..=GRID_MAX).contains(&req.y) {
        return Err(format!(
            "坐标越界：x={} y={}（必须是 0..1000 网格）",
            req.x, req.y
        ));
    }
    let bounds = main_bounds();
    let point = grid_to_point(req.x, req.y, &bounds);

    match req.action.as_str() {
        "move" => {
            // SAFETY: 纯坐标设置。
            unsafe { CGWarpMouseCursorPosition(point) };
            post_mouse(K_CG_EVENT_MOUSE_MOVED, point, K_CG_MOUSE_BUTTON_LEFT, 0);
        }
        "click" => click_at(point, false, 1),
        "double_click" => click_at(point, false, 2),
        "right_click" => click_at(point, true, 1),
        "scroll" => {
            let dy = req.dy.unwrap_or(0.0);
            if dy.abs() > 3000.0 {
                return Err(format!("scroll 的 dy 越界：{dy}（上限 ±3000）"));
            }
            // SAFETY: 事件对象用完即释放。
            unsafe {
                CGWarpMouseCursorPosition(point);
                let ev = CGEventCreateScrollWheelEvent(
                    ptr::null_mut(),
                    K_CG_SCROLL_EVENT_UNIT_PIXEL,
                    1,
                    dy.round() as i32,
                );
                if !ev.is_null() {
                    CGEventPost(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
        }
        other => return Err(format!("不支持的指针动作：{other}")),
    }
    Ok(())
}

/// 组合键 → (修饰键 flags, 主键 keycode)。
///
/// keycode 为 macOS ANSI 虚拟键码；表按 `Carbon/Events.h` 的 `kVK_*`。
fn parse_combo(combo: &str) -> Result<(u64, u16), String> {
    let mut flags: u64 = 0;
    let mut key: Option<u16> = None;
    for raw in combo.split('+') {
        let part = raw.trim().to_lowercase();
        if part.is_empty() {
            continue;
        }
        match part.as_str() {
            "primary" | "cmd" | "command" | "meta" | "super" => flags |= K_CG_EVENT_FLAG_MASK_COMMAND,
            "ctrl" | "control" => flags |= K_CG_EVENT_FLAG_MASK_CONTROL,
            "alt" | "option" | "opt" => flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE,
            "shift" => flags |= K_CG_EVENT_FLAG_MASK_SHIFT,
            other => {
                if key.is_some() {
                    return Err(format!("组合键里有多个主键：{combo}"));
                }
                key = Some(keycode_of(other).ok_or_else(|| format!("不认识的按键：{other}"))?);
            }
        }
    }
    let Some(code) = key else {
        return Err(format!("组合键缺主键：{combo}"));
    };
    Ok((flags, code))
}

fn keycode_of(name: &str) -> Option<u16> {
    let code = match name {
        "a" => 0, "s" => 1, "d" => 2, "f" => 3, "h" => 4, "g" => 5, "z" => 6, "x" => 7,
        "c" => 8, "v" => 9, "b" => 11, "q" => 12, "w" => 13, "e" => 14, "r" => 15, "y" => 16,
        "t" => 17, "1" => 18, "2" => 19, "3" => 20, "4" => 21, "6" => 22, "5" => 23,
        "=" => 24, "9" => 25, "7" => 26, "-" => 27, "8" => 28, "0" => 29, "]" => 30, "o" => 31,
        "u" => 32, "[" => 33, "i" => 34, "p" => 35, "l" => 37, "j" => 38, "'" => 39, "k" => 40,
        ";" => 41, "\\" => 42, "," => 43, "/" => 44, "n" => 45, "m" => 46, "." => 47, "`" => 50,
        "return" | "enter" => 36,
        "tab" => 48,
        "space" => 49,
        "delete" | "backspace" => 51,
        "escape" | "esc" => 53,
        "f1" => 122, "f2" => 120, "f3" => 99, "f4" => 118, "f5" => 96, "f6" => 97,
        "f7" => 98, "f8" => 100, "f9" => 101, "f10" => 109, "f11" => 103, "f12" => 111,
        "home" => 115,
        "pageup" => 116,
        "forwarddelete" => 117,
        "end" => 119,
        "pagedown" => 121,
        "left" | "arrowleft" => 123,
        "right" | "arrowright" => 124,
        "down" | "arrowdown" => 125,
        "up" | "arrowup" => 126,
        _ => return None,
    };
    Some(code)
}

pub fn keyboard(req: &KeyboardRequest) -> Result<(), String> {
    require_accessibility()?;
    match req.action.as_str() {
        "type" => {
            let text = req
                .text
                .as_deref()
                .ok_or_else(|| "type 缺少 text".to_string())?;
            if text.is_empty() {
                return Err("type 的 text 不能为空".to_string());
            }
            if text.chars().count() > 5000 {
                return Err(format!(
                    "type 的文本超长：{} 字符（上限 5000）",
                    text.chars().count()
                ));
            }
            for ch in text.chars() {
                let mut utf16 = [0u16; 2];
                let units = ch.encode_utf16(&mut utf16);
                // SAFETY: 事件对象用完即释放；units 长度与指针一致。
                unsafe {
                    let down = CGEventCreateKeyboardEvent(ptr::null_mut(), 0, true);
                    if !down.is_null() {
                        CGEventKeyboardSetUnicodeString(down, units.len(), units.as_ptr());
                        CGEventPost(K_CG_HID_EVENT_TAP, down);
                        CFRelease(down);
                    }
                    let up = CGEventCreateKeyboardEvent(ptr::null_mut(), 0, false);
                    if !up.is_null() {
                        CGEventKeyboardSetUnicodeString(up, units.len(), units.as_ptr());
                        CGEventPost(K_CG_HID_EVENT_TAP, up);
                        CFRelease(up);
                    }
                }
            }
        }
        "press" => {
            let combo = req
                .combo
                .as_deref()
                .ok_or_else(|| "press 缺少 combo".to_string())?;
            let (flags, code) = parse_combo(combo)?;
            // SAFETY: 事件对象用完即释放。
            unsafe {
                let down = CGEventCreateKeyboardEvent(ptr::null_mut(), code, true);
                if !down.is_null() {
                    CGEventSetFlags(down, flags);
                    CGEventPost(K_CG_HID_EVENT_TAP, down);
                    CFRelease(down);
                }
                let up = CGEventCreateKeyboardEvent(ptr::null_mut(), code, false);
                if !up.is_null() {
                    CGEventSetFlags(up, flags);
                    CGEventPost(K_CG_HID_EVENT_TAP, up);
                    CFRelease(up);
                }
            }
        }
        other => return Err(format!("不支持的键盘动作：{other}")),
    }
    Ok(())
}

// 让 `c_void` 的 import 不被裁掉（指针类型在上面的签名里经由 FFI 使用）。
#[allow(dead_code)]
type _Void = *mut c_void;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combo_parses_modifiers_and_key() {
        let (flags, code) = parse_combo("primary+a").unwrap();
        assert_eq!(flags, K_CG_EVENT_FLAG_MASK_COMMAND);
        assert_eq!(code, 0);

        let (flags, code) = parse_combo("ctrl+shift+tab").unwrap();
        assert_eq!(
            flags,
            K_CG_EVENT_FLAG_MASK_CONTROL | K_CG_EVENT_FLAG_MASK_SHIFT
        );
        assert_eq!(code, 48);
    }

    #[test]
    fn combo_rejects_unknown_and_double_key() {
        assert!(parse_combo("primary+nope").is_err());
        assert!(parse_combo("a+b").is_err());
        assert!(parse_combo("primary").is_err());
    }
}
