//! 归属判定：哪些进程算「ClawDao 自家的」。
//!
//! 这里是全应用**唯一**的白名单 —— 清理孤儿端口（`endpoints::*`）和启动前
//! 回收旧进程（`port_allocator::kill_process_on_port`，`project_runtime` /
//! `services::embedded` / `agent_runtime` 共用）都走它，不允许各写一份。
//!
//! 判定失败一律**fail closed**：证明不了是我们的，就当不是。宁可留着一个
//! 孤儿端口让用户手动处理，也不误杀别人的 dev server / 数据库 / 系统服务。

/// ClawDao 自家进程的可执行路径特征（**全部小写**，匹配前会把路径也小写化）。
///
/// - `/clawdao.app/`  —— macOS 打包版（`/Applications/ClawDao.app/Contents/...`）
/// - `/.clawdao/`     —— 运行时二进制（`~/.clawdao/runtimes|services/...`）
/// - `/clawdao/`      —— dev 仓库（`~/clawdao/`）**以及** Windows 安装版
///   （`C:/Users/<u>/AppData/Local/ClawDao/embedded/...`）**以及**
///   npm 全局包（`.../node_modules/@clawdao/clawdao/...`）
/// - `/@clawdao/clawdao/` —— npm 全局/本地包（显式列出，不依赖上一条的巧合）
///
/// ⭐⭐⭐ **为什么要小写 + 分隔符归一**（2026-10-23 实测到的真 bug）：
///
///   旧实现是 `path.contains(marker)`，marker 全是**正斜杠**形状
///   （`/ClawDao.app/`、`/.clawdao/`、`/clawdao/`）。
///   而 **Windows 的路径是反斜杠** ⇒ 这三个 marker 在 Windows 上
///   **一个都命中不了** ⇒ **Windows 上「自家进程」判定全线失效**：
///
///   ① 端口被**同产品**的另一个实例占用时，被判成「外人占用」⇒ 拒绝接管；
///   ② 自己的旧进程**回收不掉**（该杀的没杀）。
///
///   实测症状（2026-10-23 用户报「HTTP 403 — Invalid token」）：
///   桌面端起不来自己的 sidecar（端口 18791 被 npm 包的 gateway 占着）
///   ⇒ 它仍发**自己那套** token ⇒ gateway 回 **403 Invalid token**
///   ⇒ 真因（端口被占）被伪装成**鉴权错误**，用户完全看不懂。
///
///   ⇒ 修法：匹配前把 `\` 换成 `/` 并**统一小写**
///   （Windows 路径大小写不敏感，macOS 保持原样语义）。
///   ⇒ 顺带把 Windows 安装版与 npm 包**显式**纳入白名单。
pub const OWN_MARKERS: [&str; 4] = [
    "/clawdao.app/",
    "/.clawdao/",
    "/clawdao/",
    "/@clawdao/clawdao/",
];

/// 进程可执行文件路径。查不到返回 None —— 调用方一律按「不是我们的」处理。
pub fn exe_path(pid: u32) -> Option<String> {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[sysinfo::Pid::from_u32(pid)]), true);
    sys.process(sysinfo::Pid::from_u32(pid))
        .and_then(|p| p.exe())
        .map(|p| p.to_string_lossy().to_string())
}

/// 把路径**归一**成「正斜杠 + 小写」，让 marker 跨平台可用。
pub fn normalize_for_match(path: &str) -> String {
    path.replace('\\', "/").to_ascii_lowercase()
}

/// 这条**路径**是不是 ClawDao 自家的（纯函数，可直接测）。
pub fn is_own_path(path: &str) -> bool {
    let normalized = normalize_for_match(path);
    OWN_MARKERS.iter().any(|m| normalized.contains(m))
}

/// 这个 pid 是不是 ClawDao 自己起的进程。
pub fn is_own_process(pid: u32) -> bool {
    match exe_path(pid) {
        Some(path) => is_own_path(&path),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_markers_reject_foreign_paths() {
        let ours = "/Applications/ClawDao.app/Contents/Resources/embedded/agent-server/bin/bun";
        assert!(is_own_path(ours));
        // 别人的 node / postgres / 系统服务不能命中
        for foreign in ["/usr/local/bin/node", "/opt/homebrew/bin/postgres", "/usr/sbin/cupsd"] {
            assert!(!is_own_path(foreign), "{foreign}");
        }
    }

    /// ⭐⭐⭐ 2026-10-23 实测到的真 bug 的回归点：
    ///   旧实现用**正斜杠** marker 直接 `contains` ⇒ **Windows 上恒为 false**。
    ///   这条测试把 Windows 的四种「自家」形态全部钉住。
    #[test]
    fn windows_own_paths_are_recognized() {
        for ours in [
            // Windows 安装版桌面端自带的 sidecar
            r"C:\Users\devuser\AppData\Local\ClawDao\embedded\agent-server\bin\bun.exe",
            // 运行时二进制（~/.clawdao/...）
            r"C:\Users\devuser\.clawdao\services\agent-server\bin\bun.exe",
            // dev 仓库
            r"C:\Projects\clawdao\packages\clawdao\bin\bun.exe",
            // npm 全局包
            r"C:\Users\devuser\AppData\Local\nvm\v24.21.0\node_modules\@clawdao\clawdao\node_modules\bun\bin\bun.exe",
        ] {
            assert!(is_own_path(ours), "{ours}");
        }
    }

    #[test]
    fn windows_foreign_paths_are_rejected() {
        for foreign in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Windows\System32\svchost.exe",
            // 同名但不是自家目录 ⇒ 不能命中
            r"C:\Users\devuser\Documents\clawdao-notes\readme.exe",
        ] {
            assert!(!is_own_path(foreign), "{foreign}");
        }
    }

    /// ⭐⭐⭐ 2026-10-23 那个 bug 的**回归钉**：
    ///   旧实现用**正斜杠** marker 直接 `contains` ⇒ **Windows 上恒为 false**。
    ///   这条测试把「旧行为必然判错」钉成**事实** ⇒ 谁把它改回去，测试立刻红。
    #[test]
    fn old_implementation_would_have_failed_on_windows() {
        let old_markers = ["/ClawDao.app/", "/.clawdao/", "/clawdao/"];
        let windows_own = r"C:\Users\devuser\AppData\Local\ClawDao\embedded\agent-server\bin\bun.exe";
        let old_hit = old_markers.iter().any(|m| windows_own.contains(m));
        assert!(!old_hit, "旧实现本该判 false（这正是那个 bug）");
        assert!(is_own_path(windows_own), "新实现必须判 true");
    }

    /// 白名单特征串一旦写得太宽（`/`、`/Users/`）就会把别人的进程判成自家的，
    /// 而 `is_own_process` 是 kill 的唯一闸门 —— 这里把宽度钉死。
    #[test]
    fn markers_are_not_absurdly_broad() {
        for m in OWN_MARKERS {
            assert!(m.len() > 6 && m.starts_with('/') && m.ends_with('/'), "marker {m} 太宽，会误伤");
            // ⭐ marker 必须**小写**（匹配前路径会被小写化 ⇒ 大写 marker 永远命中不了）
            assert_eq!(m.to_ascii_lowercase(), m, "marker {m} 必须小写");
        }
    }
}
