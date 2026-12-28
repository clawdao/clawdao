//! Panic hook —— **同步**把 Rust 崩溃写进审计日志（v1.0.33 plan 061 W1 / P-1）。
//!
//! ── 为什么必须同步写盘 ────────────────────────────────────────────────
//!   `Cargo.toml` 的 `[profile.release]` 设了 **`panic = "abort"`** ⇒
//!   ① `catch_unwind` **直接失效**（进程不会 unwind）；
//!   ② 任何**异步 / fire-and-forget** 的落盘（如 `tokio::spawn` 出去的写任务）
//!      **100% 丢事件** —— 进程立刻 abort，spawn 出去的任务根本没机会跑。
//!
//!   ⇒ 所以本 hook 只做一件事：**在 hook 里同步把事件写进文件**
//!   （`std::fs::OpenOptions` + `write_all` + `sync_all`）⇒ 就算随后 abort，
//!   这条记录**已经在盘上**了。
//!
//! ── 为什么写进审计 JSONL（而不是另起一个 crash 文件）─────────────────
//!   审计日志是**唯一**的「发生过什么」的事件流（sidecar 的 `audit-store.ts`
//!   是它的唯一实现）⇒ 崩溃事件必须落在同一条流里，否则「崩溃」与「行为」
//!   变成两条互不相干的线索。
//!
//!   ⭐ **格式逐字对齐 sidecar**（`packages/clawdao/src/server/audit-store.ts`）：
//!   - 一行一个 JSON 对象，字段 `ts` / `actor` / `kind` / `target` / `status` / `payload`；
//!   - `ts` = `chrono::Utc::now().to_rfc3339()` ⇒ `…T12:34:56.123456789+00:00`
//!     （**9 位纳秒 + `+00:00` 偏移**，不是 `…Z`）⇒ 与 sidecar 写的行**字符串可比**；
//!   - 文件名 = `ts` 的前 10 位（UTC 日期）+ `.jsonl` ⇒ 与 sidecar 同一个文件。
//!
//! ── 纪律 ────────────────────────────────────────────────────────────────
//!   ① **hook 里绝不 panic**：所有 I/O 错误一律吞掉（hook 里 panic ⇒ 立刻 abort，
//!      且连 stderr 都看不到原因）；
//!   ② **链到上一个 hook**：默认的 stderr 输出必须保留（否则崩溃现场没了）；
//!   ③ **写失败也要留痕**：写不进去时退回 stderr 一行（不是静默）。

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;

use chrono::Utc;

use crate::core::paths::clawdao_config_home;

/// 审计目录名（与 sidecar 的 `audit-store.ts` 一致）。
const AUDIT_DIRNAME: &str = "audit";

/// 单条 panic 消息的截断长度（避免把整段 backtrace 写进一行）。
const MAX_MESSAGE_CHARS: usize = 2000;

/// 安装 panic hook。**幂等**：重复安装只会链到上一次装的（不会丢事件）。
pub fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // ① 先把事件同步写盘（这一步不能失败，也不能 panic）。
        write_panic_event(info);
        // ② 再链到上一个 hook（默认那个会往 stderr 打 panic 现场）。
        previous(info);
    }));
}

/// panic 事件写入审计日志（**同步**）。任何错误都吞掉。
fn write_panic_event(info: &std::panic::PanicHookInfo<'_>) {
    let ts = Utc::now().to_rfc3339();
    let message = payload_message(info);
    let location = payload_location(info);
    let thread = std::thread::current()
        .name()
        .unwrap_or("<unnamed>")
        .to_string();

    let line = format!(
        "{{\"ts\":{},\"actor\":\"rust\",\"kind\":\"rust_panic\",\"target\":{},\"status\":\"crashed\",\"payload\":{{\"panic\":{},\"location\":{},\"thread\":{}}}}}",
        json_string(&ts),
        json_string(&truncate(&message, MAX_MESSAGE_CHARS)),
        json_string(&truncate(&message, MAX_MESSAGE_CHARS)),
        json_string(&location),
        json_string(&thread),
    );

    if let Err(err) = append_audit_line(&ts, &line) {
        // 写不进去也不能吞得无声无息 —— 崩溃现场已经是最坏情况了。
        eprintln!("[panic-hook] audit write failed: {err}");
        eprintln!("[panic-hook] panic: {message}");
    }
}

/// 追加一行到当天的审计文件。
fn append_audit_line(ts: &str, line: &str) -> std::io::Result<()> {
    let dir = audit_dir();
    std::fs::create_dir_all(&dir)?;
    let date = &ts[..ts.len().min(10)];
    let path = dir.join(format!("{date}.jsonl"));
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    // ⭐ `sync_all`：把数据**真的刷到盘上** ⇒ 紧接着 abort 也不丢。
    //   （只 `flush()` 的话数据还在 OS 缓存里，崩溃 / 断电就没了。）
    file.sync_all()
}

/// 审计目录（`~/.clawdao/audit`，与 sidecar 同一处 —— 见 `core::paths`）。
fn audit_dir() -> PathBuf {
    clawdao_config_home().join(AUDIT_DIRNAME)
}

/// 取 panic 消息文本。
fn payload_message(info: &std::panic::PanicHookInfo<'_>) -> String {
    if let Some(s) = info.payload().downcast_ref::<&str>() {
        return (*s).to_string();
    }
    if let Some(s) = info.payload().downcast_ref::<String>() {
        return s.clone();
    }
    "unknown panic payload".to_string()
}

/// 取 panic 位置（`file:line:column`，拿不到就是空串）。
fn payload_location(info: &std::panic::PanicHookInfo<'_>) -> String {
    match info.location() {
        Some(loc) => format!("{}:{}:{}", loc.file(), loc.line(), loc.column()),
        None => String::new(),
    }
}

/// 截断到最多 `max` 个字符（按 **字符**切，不切 UTF-8 边界）。
fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    out
}

/// 极简 JSON 字符串转义（`serde_json` 在 hook 里也能用，但这里手写更省依赖
/// —— hook 路径必须**尽可能少做事**）。
fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_string_escapes_control_chars() {
        assert_eq!(json_string("a\"b"), "\"a\\\"b\"");
        assert_eq!(json_string("a\nb"), "\"a\\nb\"");
        assert_eq!(json_string("a\\b"), "\"a\\\\b\"");
        assert_eq!(json_string("普通"), "\"普通\"");
    }

    #[test]
    fn truncate_keeps_char_boundaries() {
        assert_eq!(truncate("abc", 10), "abc");
        // 4 个中文字符，按字符截到 2 ⇒ 不能切出半个字符
        let t = truncate("中文测试", 2);
        assert_eq!(t.chars().count(), 3); // 2 个字 + 省略号
        assert!(t.ends_with('…'));
    }

    #[test]
    fn writes_a_line_into_the_daily_audit_file() {
        // 用临时 HOME ⇒ 写到临时目录（不碰用户真实的 ~/.clawdao）。
        let tmp = std::env::temp_dir().join(format!("clawdao-panic-hook-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::env::set_var("CLAWDAO_CONFIG_HOME", &tmp);

        let ts = Utc::now().to_rfc3339();
        let line = format!("{{\"ts\":{}}}", json_string(&ts));
        append_audit_line(&ts, &line).expect("append should succeed");

        let date = &ts[..10];
        let path = tmp.join(AUDIT_DIRNAME).join(format!("{date}.jsonl"));
        assert!(path.exists(), "审计文件应存在：{}", path.display());
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("\"ts\""), "行内容应含 ts：{body}");
        assert!(body.ends_with('\n'), "每条事件一行");
        let _ = std::fs::remove_dir_all(&tmp);
        std::env::remove_var("CLAWDAO_CONFIG_HOME");
    }
}
