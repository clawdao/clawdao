//! Path canonicalization + allowlist/blocklist enforcement (W1.3).
//!
//! Usage:
//! ```ignore
//! let path = canonicalize_and_check(PathScope::ProjectRoot, &user_input)?;
//! // path is now safe to pass to a child process or file API
//! ```
//!
//! Strategy (plan 050 §3.3 + D-5):
//! - Allowlist primary (`ProjectRoot` / `ClawDaoHome` / `UserHome`)
//! - Explicit blocklist for sensitive dirs (`$HOME/.ssh`, `/etc`, etc.)
//! - Symlink escape detected via canonicalize comparison
//!
//! v1.0.30 only provides the API + unit tests. W6 wires this into
//! `project_runtime.rs` and `commands/video_download.rs`.

use std::fmt;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathScope {
    /// `<projectRoot>/**` (cwd of a running project)
    ProjectRoot,
    /// `$HOME/ClawDao/**` and `$HOME/.clawdao/**` (user data)
    ClawDaoHome,
    /// `$HOME/**` — broad; reserved for trusted ops (Settings reset etc.)
    UserHome,
    /// `$HOME/Downloads/**` — browser-class downloads
    Downloads,
    /// Custom allowlist (caller-provided)
    Custom(&'static [&'static Path]),
}

impl fmt::Display for PathScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PathScope::ProjectRoot => write!(f, "ProjectRoot"),
            PathScope::ClawDaoHome => write!(f, "ClawDaoHome"),
            PathScope::UserHome => write!(f, "UserHome"),
            PathScope::Downloads => write!(f, "Downloads"),
            PathScope::Custom(_) => write!(f, "Custom"),
        }
    }
}

#[derive(Debug)]
pub enum PathGuardError {
    NullByte,
    NotExists(PathBuf),
    SymlinkEscape(PathBuf),
    OutOfScope(PathScope),
    Blocked(&'static str),
    CanonicalizeError(String),
}

impl fmt::Display for PathGuardError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PathGuardError::NullByte => write!(f, "path contains null byte"),
            PathGuardError::NotExists(p) => write!(f, "path does not exist: {}", p.display()),
            PathGuardError::SymlinkEscape(p) => {
                write!(f, "symlink escapes allowed scope (canonical: {})", p.display())
            }
            PathGuardError::OutOfScope(s) => write!(f, "path outside allowed scope ({})", s),
            PathGuardError::Blocked(reason) => write!(f, "path matches blocklist ({})", reason),
            PathGuardError::CanonicalizeError(e) => write!(f, "canonicalize failed: {}", e),
        }
    }
}

impl std::error::Error for PathGuardError {}

/// Canonicalize a user-provided path and verify it falls inside the
/// requested scope. Returns the canonical (resolved) path on success.
pub fn canonicalize_and_check(scope: PathScope, path: &Path) -> Result<PathBuf, PathGuardError> {
    // 1. Null byte guard (Windows / Unix both reject NUL in paths)
    if path.to_str().map_or(false, |s| s.contains('\0')) {
        return Err(PathGuardError::NullByte);
    }

    // 2. Canonicalize (resolves symlinks, normalizes)
    let canonical = path
        .canonicalize()
        .map_err(|e| PathGuardError::CanonicalizeError(e.to_string()))?;
    if !canonical.exists() {
        return Err(PathGuardError::NotExists(canonical));
    }

    // 3. Blocklist check (always runs first; blacklists sensitive dirs)
    check_blocklist(&canonical)?;

    // 4. Allowlist check
    check_scope(scope, &canonical)?;

    Ok(canonical)
}

/// Check a path that may not exist yet (e.g. before creating a file/dir).
///
/// ⭐⭐ 安全审计 2026-12-07 —— 旧实现直接对「不存在的路径」用字面量做
/// allow/deny 判定 ⇒ `$HOME/.clawdao/../../.ssh/evil` 这类含 `..` 的输入
/// **不会被 normalize**，`starts_with($HOME)` 命中 ⇒ 放行（写出 `.ssh`）。
/// 现在改为 **lexical normalize**：逐段消解 `.` / `..` 后再判定，
/// 并对「最深现存祖先」做 canonicalize 以解析符号链接 ⇒ symlink + `..`
/// 组合也逃不出去。
pub fn check_scope_only(scope: PathScope, path: &Path) -> Result<(), PathGuardError> {
    if path.to_str().map_or(false, |s| s.contains('\0')) {
        return Err(PathGuardError::NullByte);
    }

    // 1) 消解 `.` / `..`（纯词法，不触碰文件系统）。
    let normalized = lexical_normalize(path);

    // 2) 找最深的存在祖先并 canonicalize，再拼回剩余段 —— 解析符号链接。
    let canonical = canonicalize_with_tail(&normalized)?;

    check_blocklist(&canonical)?;
    check_scope(scope, &canonical)?;
    Ok(())
}

/// 词法消解路径中的 `.` 与 `..`，保留绝对路径语义。
fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// canonicalize 路径上「最深的存在祖先」，再把不存在的尾部拼回去。
/// 这样既解析了现存部分的符号链接，又能校验尚未创建的最终路径。
fn canonicalize_with_tail(path: &Path) -> Result<PathBuf, PathGuardError> {
    let mut ancestors: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path;
    loop {
        if let Ok(mut canonical) = cursor.canonicalize() {
            for tail in ancestors.iter().rev() {
                canonical.push(tail);
            }
            return Ok(canonical);
        }
        let Some(name) = cursor.file_name() else {
            return Err(PathGuardError::CanonicalizeError(format!(
                "cannot canonicalize any ancestor of {}",
                path.display()
            )));
        };
        if let Some(parent) = cursor.parent() {
            ancestors.push(name.to_os_string());
            cursor = parent;
        } else {
            return Err(PathGuardError::CanonicalizeError(format!(
                "cannot canonicalize any ancestor of {}",
                path.display()
            )));
        }
    }
}

/// 路径前缀比较 —— Windows 文件系统大小写不敏感（`C:\Users\Bob\.SSH` 就是
/// `.ssh`），`Path::starts_with` 本身按 OsStr 逐字节比较 ⇒ 会被大小写绕过。
/// 这里在 Windows 上折叠大小写后按**分隔符边界**比较，避免 `/home/u2` 误命中
/// `/home/u`；POSIX 保留原生的组件级比较。
fn path_starts_with(path: &Path, prefix: &Path) -> bool {
    if cfg!(windows) {
        let p = path.to_string_lossy().to_lowercase();
        let q = prefix.to_string_lossy().to_lowercase();
        p == q || p.starts_with(&format!("{}{}", q, std::path::MAIN_SEPARATOR))
    } else {
        path.starts_with(prefix)
    }
}

fn check_scope(scope: PathScope, canonical: &Path) -> Result<(), PathGuardError> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let matches_scope = match scope {
        PathScope::ProjectRoot => {
            // ProjectRoot: caller should pre-resolve; we can't know the root
            // here without context. Treat as "must be inside home + not blocked".
            path_starts_with(canonical, &home)
        }
        PathScope::ClawDaoHome => {
            path_starts_with(canonical, &home.join("ClawDao"))
                || path_starts_with(canonical, &home.join(".clawdao"))
        }
        PathScope::UserHome => path_starts_with(canonical, &home),
        PathScope::Downloads => path_starts_with(canonical, &dirs::download_dir().unwrap_or_else(|| home.join("Downloads"))),
        PathScope::Custom(allowlist) => allowlist.iter().any(|root| canonical.starts_with(root)),
    };
    if matches_scope {
        Ok(())
    } else {
        Err(PathGuardError::OutOfScope(scope))
    }
}

fn check_blocklist(canonical: &Path) -> Result<(), PathGuardError> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));

    // Sensitive user dirs — always blocked regardless of scope
    let blocked: &[&str] = &[
        ".ssh",
        ".aws",
        ".gnupg",
        ".config/gh",
        ".kube",
        ".docker",
        ".npmrc",
        ".netrc",
    ];
    for seg in blocked {
        // Match as a top-level dir under home (e.g. `$HOME/.ssh` but NOT
        // `$HOME/Projects/.ssh`). ⭐ Windows 大小写不敏感 ⇒ 用 path_starts_with
        // （`.SSH` / `.Config\GH` 也必须拦住）。
        if path_starts_with(canonical, &home.join(seg)) {
            return Err(PathGuardError::Blocked(seg));
        }
    }

    // System dirs — blocked unless scope explicitly allows (e.g. trusted ops).
    #[cfg(unix)]
    {
        const SYSTEM_BLOCKED: &[&str] = &["/etc", "/var", "/usr/lib", "/usr/local/etc"];
        for sys in SYSTEM_BLOCKED {
            if canonical.starts_with(sys) {
                return Err(PathGuardError::Blocked(sys));
            }
        }
    }

    #[cfg(windows)]
    {
        const SYSTEM_BLOCKED: &[&str] = &["C:\\Windows\\System32", "C:\\Program Files"];
        for sys in SYSTEM_BLOCKED {
            if canonical.starts_with(sys) {
                return Err(PathGuardError::Blocked(sys));
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_null_byte() {
        let p = Path::new("/tmp/foo\0bar");
        assert!(matches!(
            canonicalize_and_check(PathScope::UserHome, p),
            Err(PathGuardError::NullByte)
        ));
    }

    #[test]
    fn blocks_ssh() {
        let home = dirs::home_dir().unwrap();
        let ssh = home.join(".ssh").join("id_rsa");
        if ssh.exists() {
            assert!(matches!(
                canonicalize_and_check(PathScope::UserHome, &ssh),
                Err(PathGuardError::Blocked(".ssh"))
            ));
        }
    }

    #[test]
    fn allows_home_downloads() {
        let home = dirs::home_dir().unwrap();
        let downloads = home.join("Downloads");
        // May not exist on CI; check_scope_only handles missing gracefully.
        let result = check_scope_only(PathScope::Downloads, &downloads);
        assert!(result.is_ok());
    }

    #[test]
    fn check_scope_only_rejects_dotdot_escape() {
        let home = dirs::home_dir().unwrap();
        // `$HOME/.clawdao/../.ssh/evil` 词法归一化后落在 `$HOME/.ssh`
        // ⇒ 必须被 blocklist 拒绝（旧实现用字面量判会误放行）。
        let escape = home.join(".clawdao").join("..").join(".ssh").join("evil");
        assert!(matches!(
            check_scope_only(PathScope::UserHome, &escape),
            Err(PathGuardError::Blocked(".ssh"))
        ));
    }

    #[test]
    fn check_scope_only_rejects_outside_home() {
        #[cfg(unix)]
        {
            let p = Path::new("/tmp/clawdao-audit-should-be-rejected");
            assert!(matches!(
                check_scope_only(PathScope::UserHome, p),
                Err(PathGuardError::OutOfScope(PathScope::UserHome))
            ));
        }
    }

    #[test]
    fn check_scope_only_allows_nonexistent_child_in_home() {
        let home = dirs::home_dir().unwrap();
        let p = home.join("ClawDao").join("audit-nonexistent-child").join("x.txt");
        assert!(check_scope_only(PathScope::UserHome, &p).is_ok());
    }

    #[test]
    fn rejects_etc() {
        #[cfg(unix)]
        {
            let etc = Path::new("/etc/passwd");
            if etc.exists() {
                assert!(canonicalize_and_check(PathScope::UserHome, etc).is_err());
            }
        }
    }
}