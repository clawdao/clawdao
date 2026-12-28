//! macOS 原生绑定：CoreGraphics（CGEvent）+ CoreFoundation + ApplicationServices（AX）。
//!
//! ⭐ **不新增任何 crate**：全部手写 `extern "C"` + `#[link(framework)]`
//!   （与 `permissions.rs` 同一套路）。理由：本仓对 `-lobjc` 重复链接极其敏感
//!   （Cargo.toml 里那段 objc2 / sysinfo vendor 补丁就是为此），新增依赖等于
//!   把「链接会不会炸」的风险重新引进来。
//!
//! 拆分原因：`macos.rs` 单文件曾到 808 行 ⇒ 撞仓库 800 行硬门禁
//! ⇒ 按纪律「拆分而非豁免」把绑定 / 控件树 / 输入注入分开。

use std::ffi::{c_void, CStr, CString};
use std::os::raw::{c_char, c_int, c_long};
use std::ptr;

// ── 几何类型 ────────────────────────────────────────────────────────────

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct CGPoint {
    pub(super) x: f64,
    pub(super) y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct CGSize {
    pub(super) width: f64,
    pub(super) height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct CGRect {
    pub(super) origin: CGPoint,
    pub(super) size: CGSize,
}

// ── CoreGraphics ───────────────────────────────────────────────────────

pub(super) const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
pub(super) const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
pub(super) const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
pub(super) const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
pub(super) const K_CG_EVENT_MOUSE_MOVED: u32 = 5;

pub(super) const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
pub(super) const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;

pub(super) const K_CG_HID_EVENT_TAP: u32 = 0;
pub(super) const K_CG_SCROLL_EVENT_UNIT_PIXEL: u32 = 1;
pub(super) const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;

pub(super) const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 0x0002_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 0x0004_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 0x0010_0000;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub(super) fn CGMainDisplayID() -> u32;
    pub(super) fn CGDisplayBounds(display: u32) -> CGRect;
    pub(super) fn CGPreflightScreenCaptureAccess() -> bool;

    pub(super) fn CGEventCreateMouseEvent(
        source: *mut c_void,
        mouse_type: u32,
        position: CGPoint,
        button: u32,
    ) -> *mut c_void;
    pub(super) fn CGEventCreateKeyboardEvent(
        source: *mut c_void,
        keycode: u16,
        key_down: bool,
    ) -> *mut c_void;
    pub(super) fn CGEventCreateScrollWheelEvent(
        source: *mut c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        ...
    ) -> *mut c_void;
    pub(super) fn CGEventKeyboardSetUnicodeString(
        event: *mut c_void,
        len: usize,
        chars: *const u16,
    );
    pub(super) fn CGEventSetFlags(event: *mut c_void, flags: u64);
    pub(super) fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    pub(super) fn CGEventPost(tap: u32, event: *mut c_void);
    pub(super) fn CGWarpMouseCursorPosition(point: CGPoint) -> c_int;
}

// ── CoreFoundation ─────────────────────────────────────────────────────

pub(super) const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    pub(super) fn CFRelease(cf: *mut c_void);
    pub(super) fn CFStringCreateWithCString(
        alloc: *mut c_void,
        cstr: *const c_char,
        encoding: u32,
    ) -> *mut c_void;
    pub(super) fn CFStringGetLength(s: *mut c_void) -> c_long;
    pub(super) fn CFStringGetMaximumSizeForEncoding(len: c_long, encoding: u32) -> c_long;
    pub(super) fn CFStringGetCString(
        s: *mut c_void,
        buffer: *mut c_char,
        size: c_long,
        encoding: u32,
    ) -> bool;
    pub(super) fn CFArrayGetCount(arr: *mut c_void) -> c_long;
    pub(super) fn CFArrayGetValueAtIndex(arr: *mut c_void, idx: c_long) -> *mut c_void;
}

// ── ApplicationServices（可访问性）─────────────────────────────────────

const K_AX_VALUE_CG_POINT_TYPE: u32 = 1;
const K_AX_VALUE_CG_SIZE_TYPE: u32 = 2;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    pub(super) fn AXIsProcessTrusted() -> bool;
    pub(super) fn AXUIElementCreateSystemWide() -> *mut c_void;
    pub(super) fn AXUIElementCopyAttributeValue(
        element: *mut c_void,
        attribute: *mut c_void,
        value: *mut *mut c_void,
    ) -> c_int;
    pub(super) fn AXValueGetValue(value: *mut c_void, value_type: u32, out: *mut c_void) -> bool;
}

/// 遍历期间创建的 CF 对象**统一登记、结束时统一释放**。
///
/// ⚠️ 为什么需要它：`AXUIElementCopyAttributeValue` 返回的是 **+1 持有**的值；
/// 而从 `AXChildren` 数组里取出的元素是**借用**（数组持有它们）⇒
/// 既不能提前释放数组（子元素会悬空），也不能释放子元素（会 over-release）。
/// ⇒ 全部塞进 arena，最后一次性释放。
pub(super) struct Arena {
    ptrs: Vec<*mut c_void>,
}

impl Arena {
    pub(super) fn new() -> Self {
        Self { ptrs: Vec::new() }
    }

    pub(super) fn keep(&mut self, p: *mut c_void) -> *mut c_void {
        if !p.is_null() {
            self.ptrs.push(p);
        }
        p
    }
}

impl Drop for Arena {
    fn drop(&mut self) {
        for p in self.ptrs.drain(..).rev() {
            // SAFETY: 只会释放本 arena 登记的、+1 持有的 CF 对象。
            unsafe { CFRelease(p) };
        }
    }
}

pub(super) fn cf_string(s: &str, arena: &mut Arena) -> *mut c_void {
    let Ok(c) = CString::new(s) else {
        return ptr::null_mut();
    };
    // SAFETY: 传入的是合法 C 字符串；返回值由 arena 接管。
    unsafe {
        arena.keep(CFStringCreateWithCString(
            ptr::null_mut(),
            c.as_ptr(),
            K_CF_STRING_ENCODING_UTF8,
        ))
    }
}

/// # Safety
/// `s` 必须是合法的 `CFStringRef`（或 null）。
pub(super) unsafe fn cf_string_to_rust(s: *mut c_void) -> Option<String> {
    if s.is_null() {
        return None;
    }
    let len = CFStringGetLength(s);
    let cap = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
    if cap <= 0 {
        return None;
    }
    let mut buf = vec![0u8; cap as usize];
    if !CFStringGetCString(
        s,
        buf.as_mut_ptr() as *mut c_char,
        cap,
        K_CF_STRING_ENCODING_UTF8,
    ) {
        return None;
    }
    Some(
        CStr::from_ptr(buf.as_ptr() as *const c_char)
            .to_string_lossy()
            .into_owned(),
    )
}

/// 读一个 AX 属性（+1 持有，登记进 arena）。
///
/// # Safety
/// `el` 必须是合法的 `AXUIElementRef`（或 null）。
pub(super) unsafe fn ax_attr(el: *mut c_void, name: &str, arena: &mut Arena) -> Option<*mut c_void> {
    if el.is_null() {
        return None;
    }
    let key = cf_string(name, arena);
    if key.is_null() {
        return None;
    }
    let mut out: *mut c_void = ptr::null_mut();
    let err = AXUIElementCopyAttributeValue(el, key, &mut out);
    if err != 0 || out.is_null() {
        return None;
    }
    Some(arena.keep(out))
}

/// # Safety
/// `el` 必须是合法的 `AXUIElementRef`（或 null）。
pub(super) unsafe fn ax_string(el: *mut c_void, name: &str, arena: &mut Arena) -> Option<String> {
    let v = ax_attr(el, name, arena)?;
    cf_string_to_rust(v)
}

/// # Safety
/// `el` 必须是合法的 `AXUIElementRef`（或 null）。
pub(super) unsafe fn ax_point(el: *mut c_void, name: &str, arena: &mut Arena) -> Option<CGPoint> {
    let v = ax_attr(el, name, arena)?;
    let mut p = CGPoint::default();
    if AXValueGetValue(v, K_AX_VALUE_CG_POINT_TYPE, &mut p as *mut CGPoint as *mut c_void) {
        Some(p)
    } else {
        None
    }
}

/// # Safety
/// `el` 必须是合法的 `AXUIElementRef`（或 null）。
pub(super) unsafe fn ax_size(el: *mut c_void, name: &str, arena: &mut Arena) -> Option<CGSize> {
    let v = ax_attr(el, name, arena)?;
    let mut s = CGSize::default();
    if AXValueGetValue(v, K_AX_VALUE_CG_SIZE_TYPE, &mut s as *mut CGSize as *mut c_void) {
        Some(s)
    } else {
        None
    }
}
