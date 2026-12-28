//! **dev / prod 的 gateway 端口分离** —— v1.0.33（用户实测反馈）。
//!
//! ## 症状
//!
//! 用户装了**生产版**（`.app`）在本机跑着（sidecar 监听 5291），
//! 然后在同一个仓库里跑 `yarn dev:desktop` ⇒ **生产版被杀了**。
//!
//! ## 根因
//!
//! `manifest.ports.default`（5291）被 **dev 与 release 共用** ⇒ 两边抢同一个端口。
//! 而 `services::embedded::AgentServerService::start()` 在 spawn 之前会做
//! 「端口被占 ⇒ 清掉占用者」（`port_allocator::kill_process_on_port`），
//! 归属判定是「**是不是 ClawDao 自家进程**」（`endpoints::ownership::is_own_process`）
//! ⇒ **生产实例的 sidecar 也是自家进程** ⇒ dev 一启动就把它 SIGTERM/SIGKILL 掉。
//!
//! ⇒ 光有「归属判定」救不了：**两个形态本来就该用不同端口**。
//!
//! ## 方案
//!
//! | 形态 | 端口 | 来源 |
//! |---|---|---|
//! | **生产**（release 构建 / npm 包 / 浏览器形态） | **5291** | `manifest.ports.default` |
//! | **开发**（`tauri dev` / `vite dev`） | **5292** | `manifest.ports.dev` |
//!
//! ⭐ 5292 的来历：它是**平台自己的 dev 端口** —— 原先被 toolbox 占用，
//!   plan 076 W2 把 toolbox 整个删掉后空了出来（见
//!   `docs/solutions/PORT-AUTO-ASSIGNMENT.md` 的端口占用表：5292 归平台、
//!   18793 归 video-factory、18790 归 openclaw server-runtime）。
//!   ⇒ **不占用任何生态项目的端口**，也不动 5291（已发布产物 / 安装器 /
//!   ACL / 文档全都指着它）。
//!
//! ## 判据：怎么知道「现在是 dev」
//!
//! - **Rust 侧**：`cfg!(debug_assertions)` —— `tauri dev` 是 debug 构建，
//!   `tauri build` 是 release 构建 ⇒ 天然的 dev/prod 判据。
//! - **前端侧**：Vite 的 `mode`（`development` vs `production`）——
//!   见 `packages/web/vite.config.ts` 里 `__CLAWDAO_GATEWAY_PORT__` 的注入。
//!
//! ⚠️ 两边的判据必须指向**同一个数字** ⇒ 由
//!   `apps/desktop/scripts/__tests__/dev-prod-port-separation.test.mjs` 守卫
//!   （它同时盯住 `manifest.json` / TS 常量 / Rust 常量 三处）。

/// 生产端口（**不要改**：已发布的 .app、npm 包、安装器脚本、ACL、
/// 文档全都指着它）。
pub const PROD_GATEWAY_PORT: u16 = 5291;

/// 开发端口（dev 构建 / dev server 用）。
///
/// ⭐ 5292 = 原 toolbox 的端口，toolbox 删除后空出来的**平台 dev 端口**。
pub const DEV_GATEWAY_PORT: u16 = 5292;

/// 显式覆盖端口用的环境变量名（dev / prod 都生效）。
pub const GATEWAY_PORT_ENV_VAR: &str = "CLAWDAO_GATEWAY_PORT";

/// **生产端口**的环境变量名（release 构建 / npm 包 / 浏览器形态）。
pub const PROD_GATEWAY_PORT_ENV_VAR: &str = "CLAWDAO_GATEWAY_PROD_PORT";

/// **开发端口**的环境变量名（`tauri dev` / `vite dev`）。
pub const DEV_GATEWAY_PORT_ENV_VAR: &str = "CLAWDAO_GATEWAY_DEV_PORT";

/// 本次**构建**默认用哪个端口（还没读到 manifest 时的占位值）。
///
/// - debug 构建（`tauri dev`）⇒ 开发端口
/// - release 构建（`tauri build`）⇒ 生产端口
pub fn build_default_port() -> u16 {
    if cfg!(debug_assertions) {
        DEV_GATEWAY_PORT
    } else {
        PROD_GATEWAY_PORT
    }
}

/// ⭐ `.env*` 文件集合（**与 Vite 的 `loadEnv` 完全同一套规则**）。
///
/// 顺序 = 优先级（**后者覆盖前者**）：
/// `.env` < `.env.local` < `.env.[mode]` < `.env.[mode].local`
///
/// ⚠️ 为什么 Rust 要自己读 `.env`：
///   **Tauri CLI 不做 dotenv 注入**（实测 `tauri` 二进制里没有任何
///   dotenv / `.env` 文件名）⇒ 进程环境里根本没有这些变量
///   ⇒ 只能自己读文件。
///   ⇒ 代价是「两套 dotenv 解析」⇒ 所以这里**严格限定格式**
///   （`KEY=VALUE`，值可带引号；不支持多行 / 不支持变量插值）
///   —— 这正是 Vite `loadEnv` 的**子集** ⇒ 两边结果必然一致。
fn env_files() -> &'static [&'static str] {
    if cfg!(debug_assertions) {
        &[
            ".env",
            ".env.local",
            ".env.development",
            ".env.development.local",
        ]
    } else {
        &[
            ".env",
            ".env.local",
            ".env.production",
            ".env.production.local",
        ]
    }
}

/// 仓库根目录（向上找含 `packages/clawdao/manifest.json` 的那一层）。
///
/// 找法与 `services::embedded::find_manifest_path` 同一套路：先从 **cwd**
/// 向上走，再从**可执行文件所在目录**向上走。
///
/// ⭐ dev 形态两种都能找到：
///   · cwd = `apps/desktop`（`yarn workspace` 会 cd 过去）⇒ 上溯 2 层
///   · exe = `target/debug/clawdao` ⇒ 上溯 4 层
///
/// ⚠️ release 的 `.app` 从 Finder 启动时 cwd 是 `/` 或 `~` ⇒ **找不到**
///   ⇒ 读不到 `.env` ⇒ 落回默认值（生产端口）—— 这是**期望行为**：
///   用户装好的生产版不该被仓库里的 `.env` 影响。
fn repo_root() -> Option<std::path::PathBuf> {
    fn has_manifest(dir: &std::path::Path) -> bool {
        dir.join("packages")
            .join("clawdao")
            .join("manifest.json")
            .is_file()
    }
    fn walk_up(start: &std::path::Path) -> Option<std::path::PathBuf> {
        let mut cur = Some(start);
        while let Some(d) = cur {
            if has_manifest(d) {
                return Some(d.to_path_buf());
            }
            cur = d.parent();
        }
        None
    }

    if let Ok(cwd) = std::env::current_dir() {
        if let Some(root) = walk_up(&cwd) {
            return Some(root);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(root) = walk_up(dir) {
                return Some(root);
            }
        }
    }
    None
}

/// 极简 dotenv 解析：**只支持** `KEY=VALUE`（可带 `export ` 前缀），
/// 值两侧的引号会被剥掉；`#` 注释与空行跳过；**不支持多行值**。
///
/// ⭐ 这正是 Vite `loadEnv` 的子集 ⇒ Rust 与 Vite 对同一份文件
///   必然得出同一个值。
fn parse_dotenv(contents: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let trimmed = trimmed.strip_prefix("export ").unwrap_or(trimmed).trim();
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let mut val = v.trim().to_string();
        // 剥掉成对的引号（`"5291"` / `'5291'`）
        if val.len() >= 2 {
            let bytes = val.as_bytes();
            let first = bytes[0];
            let last = bytes[val.len() - 1];
            if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
                val = val[1..val.len() - 1].to_string();
            }
        }
        out.push((key.to_string(), val));
    }
    out
}

/// 从 `.env*` 文件里查一个变量（**后加载的覆盖先加载的**）。
fn dotenv_lookup(key: &str) -> Option<String> {
    let root = repo_root()?;
    dotenv_lookup_in(&root, key)
}

/// ⭐ 同上，但**目录显式传入** —— 便于用临时目录做单测
/// （`repo_root()` 依赖 cwd / exe，全局状态 ⇒ 不适合在并行测试里改）。
fn dotenv_lookup_in(root: &std::path::Path, key: &str) -> Option<String> {
    // ⚠️ **必须遍历完所有文件**、保留**最后一个**命中值 ——
    //   文件顺序 = 优先级顺序（后者覆盖前者，与 Vite `loadEnv` 一致）⇒
    //   「首个命中即返回」会让优先级**最低**的 `.env` 反而赢。
    //   （这个 bug 是被 `dotenv_lookup_applies_the_priority_order` 抓到的。）
    let mut found: Option<String> = None;
    for name in env_files() {
        let path = root.join(name);
        let Ok(contents) = std::fs::read_to_string(&path) else {
            continue;
        };
        for (k, v) in parse_dotenv(&contents) {
            if k == key {
                found = Some(v);
            }
        }
    }
    found
}

/// 解析一个端口字符串（非法值一律当没设 ⇒ 不猜）。
fn parse_port(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.parse::<u16>() {
        Ok(n) if n > 0 => Some(n),
        _ => {
            eprintln!("[gateway_port] 忽略非法端口 {trimmed:?}（应为 1..65535 的整数）");
            None
        }
    }
}

/// 查一个端口类变量：**进程环境优先，其次 `.env` 文件**。
fn lookup_port(key: &str) -> Option<u16> {
    if let Ok(raw) = std::env::var(key) {
        if let Some(p) = parse_port(&raw) {
            return Some(p);
        }
    }
    dotenv_lookup(key).and_then(|v| parse_port(&v))
}

/// 从环境变量读端口覆盖值（非法值一律当没设 ⇒ 不猜）。
fn env_override() -> Option<u16> {
    lookup_port(GATEWAY_PORT_ENV_VAR)
}

/// ⭐ 解析本次运行**实际**该用哪个端口。
///
/// 优先级（**从上到下，第一个命中即用**）：
/// 1. `CLAWDAO_GATEWAY_PORT` —— **强制覆盖**（两个形态都生效）
/// 2. `CLAWDAO_GATEWAY_PROD_PORT` / `CLAWDAO_GATEWAY_DEV_PORT` —— **按构建形态**
///    （debug ⇒ DEV，release ⇒ PROD）
/// 3. manifest 的 `ports.dev` / `ports.default`
/// 4. 代码常量（[`DEV_GATEWAY_PORT`] / [`PROD_GATEWAY_PORT`]）
///
/// 每个变量的取值来源：**进程环境优先，其次 `.env*` 文件**（见 [`env_files`]）。
///
/// ⚠️ debug 构建**不会**退回生产端口 —— 退回就等于「dev 又跟生产抢端口」，
/// 那是这次要修的 bug 本身。
pub fn resolve_gateway_port(manifest_default: u16, manifest_dev: Option<u16>) -> u16 {
    // ① 强制覆盖
    if let Some(p) = env_override() {
        return p;
    }
    // ② 形态专属（.env 里可以改）
    let form_var = if cfg!(debug_assertions) {
        DEV_GATEWAY_PORT_ENV_VAR
    } else {
        PROD_GATEWAY_PORT_ENV_VAR
    };
    if let Some(p) = lookup_port(form_var) {
        return p;
    }
    // ③ manifest ④ 常量
    if cfg!(debug_assertions) {
        manifest_dev.unwrap_or(DEV_GATEWAY_PORT)
    } else {
        manifest_default
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ⭐ `resolve_gateway_port` 会读环境变量 ⇒ **所有**调用它的测试都必须
    /// 拿这把锁，否则并行跑时会被别的测试改过的 env 污染 ⇒ 变成随机失败。
    /// （与 `services::embedded` 里 `persist_env_var` 的测试同一套路。）
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 临时设置 `CLAWDAO_GATEWAY_PORT`，跑完恢复。
    fn with_port_env<T>(value: &str, f: impl FnOnce() -> T) -> T {
        let _g = ENV_LOCK.lock().unwrap();
        let previous = std::env::var_os(GATEWAY_PORT_ENV_VAR);
        std::env::set_var(GATEWAY_PORT_ENV_VAR, value);
        let out = f();
        match previous {
            Some(v) => std::env::set_var(GATEWAY_PORT_ENV_VAR, v),
            None => std::env::remove_var(GATEWAY_PORT_ENV_VAR),
        }
        out
    }

    #[test]
    fn dev_and_prod_ports_are_different() {
        assert_ne!(
            DEV_GATEWAY_PORT, PROD_GATEWAY_PORT,
            "dev 端口与生产端口相同 ⇒ dev 启动会再次杀掉生产实例"
        );
    }

    #[test]
    fn release_build_uses_manifest_default() {
        // release 构建下 resolve 永远给 manifest 的 default。
        if !cfg!(debug_assertions) {
            let _g = ENV_LOCK.lock().unwrap();
            assert_eq!(
                resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT)),
                PROD_GATEWAY_PORT
            );
        }
    }

    #[test]
    fn dev_build_uses_manifest_dev_port() {
        if cfg!(debug_assertions) {
            let _g = ENV_LOCK.lock().unwrap();
            assert_eq!(
                resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT)),
                DEV_GATEWAY_PORT
            );
            // manifest 缺 dev 字段时**也不能**退回生产端口。
            assert_eq!(resolve_gateway_port(PROD_GATEWAY_PORT, None), DEV_GATEWAY_PORT);
        }
    }

    #[test]
    fn env_override_wins_over_everything() {
        with_port_env("19999", || {
            assert_eq!(
                resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT)),
                19999
            );
        });
    }

    #[test]
    fn illegal_env_override_is_ignored() {
        // 非法值 ⇒ 当没设 ⇒ 落回构建默认（**不是**生产端口在 debug 下）。
        for bad in ["not-a-port", "0", "", "   "] {
            with_port_env(bad, || {
                assert_eq!(
                    resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT)),
                    build_default_port(),
                    "非法覆盖 {bad:?} 不该改变解析结果"
                );
            });
        }
    }

    #[test]
    fn build_default_port_matches_profile() {
        if cfg!(debug_assertions) {
            assert_eq!(build_default_port(), DEV_GATEWAY_PORT);
        } else {
            assert_eq!(build_default_port(), PROD_GATEWAY_PORT);
        }
    }

    // ── .env 解析（与 Vite `loadEnv` 的子集对齐）───────────────────────

    #[test]
    fn dotenv_parses_basic_pairs() {
        let parsed = parse_dotenv("A=1\nB=2\n");
        assert_eq!(parsed, vec![("A".into(), "1".into()), ("B".into(), "2".into())]);
    }

    #[test]
    fn dotenv_skips_comments_and_blanks() {
        let parsed = parse_dotenv("# c\n\n   \n  # indented\nA=1\n");
        assert_eq!(parsed, vec![("A".into(), "1".into())]);
    }

    #[test]
    fn dotenv_strips_quotes_and_export_prefix() {
        let parsed = parse_dotenv("A=\"1\"\nB='2'\nexport C=3\n");
        assert_eq!(
            parsed,
            vec![
                ("A".into(), "1".into()),
                ("B".into(), "2".into()),
                ("C".into(), "3".into()),
            ]
        );
    }

    #[test]
    fn dotenv_ignores_malformed_lines() {
        // 没有 `=` 的行、key 为空的行 ⇒ 跳过（不猜）。
        let parsed = parse_dotenv("garbage\n=1\nA=1\n");
        assert_eq!(parsed, vec![("A".into(), "1".into())]);
    }

    #[test]
    fn dotenv_keeps_last_occurrence() {
        // Vite 的 loadEnv：后出现的覆盖先出现的。
        let parsed = parse_dotenv("A=1\nA=2\n");
        assert_eq!(parsed.last().unwrap().1, "2");
    }

    #[test]
    fn parse_port_rejects_illegal_values() {
        assert_eq!(parse_port("5291"), Some(5291));
        assert_eq!(parse_port(" 5291 "), Some(5291));
        assert_eq!(parse_port("0"), None);
        assert_eq!(parse_port("70000"), None);
        assert_eq!(parse_port("abc"), None);
        assert_eq!(parse_port(""), None);
    }

    #[test]
    fn form_specific_env_var_is_used_per_profile() {
        // 形态专属变量（.env 里的 PROD / DEV 端口）按构建形态选用。
        let _g = ENV_LOCK.lock().unwrap();
        let prev_prod = std::env::var_os(PROD_GATEWAY_PORT_ENV_VAR);
        let prev_dev = std::env::var_os(DEV_GATEWAY_PORT_ENV_VAR);
        let prev_force = std::env::var_os(GATEWAY_PORT_ENV_VAR);
        std::env::remove_var(GATEWAY_PORT_ENV_VAR);
        std::env::set_var(PROD_GATEWAY_PORT_ENV_VAR, "18991");
        std::env::set_var(DEV_GATEWAY_PORT_ENV_VAR, "18992");

        let resolved = resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT));
        if cfg!(debug_assertions) {
            assert_eq!(resolved, 18992, "debug 构建 ⇒ 用 DEV 端口");
        } else {
            assert_eq!(resolved, 18991, "release 构建 ⇒ 用 PROD 端口");
        }

        // 强制覆盖仍然压过形态变量。
        std::env::set_var(GATEWAY_PORT_ENV_VAR, "18999");
        assert_eq!(
            resolve_gateway_port(PROD_GATEWAY_PORT, Some(DEV_GATEWAY_PORT)),
            18999
        );

        for (k, v) in [
            (PROD_GATEWAY_PORT_ENV_VAR, prev_prod),
            (DEV_GATEWAY_PORT_ENV_VAR, prev_dev),
            (GATEWAY_PORT_ENV_VAR, prev_force),
        ] {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
    }

    #[test]
    fn env_file_set_matches_vite_priority() {
        // ⭐ 文件集合与优先级必须与 Vite `loadEnv` 一致（否则两侧会算出不同端口）。
        let files = env_files();
        assert_eq!(files[0], ".env");
        assert_eq!(files[1], ".env.local");
        if cfg!(debug_assertions) {
            assert_eq!(files[2], ".env.development");
            assert_eq!(files[3], ".env.development.local");
        } else {
            assert_eq!(files[2], ".env.production");
            assert_eq!(files[3], ".env.production.local");
        }
    }

    // ── .env 文件读取（用临时目录，**不改全局 cwd**）────────────────────

    /// 建一个临时「仓库根」，写入给定的文件名 → 内容。
    fn temp_env_dir(files: &[(&str, &str)]) -> std::path::PathBuf {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "clawdao-port-env-{}-{}",
            std::process::id(),
            n
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, content) in files {
            std::fs::write(dir.join(name), content).unwrap();
        }
        dir
    }

    #[test]
    fn dotenv_lookup_reads_the_file() {
        let dir = temp_env_dir(&[(".env", "CLAWDAO_GATEWAY_DEV_PORT=18992\n")]);
        assert_eq!(
            dotenv_lookup_in(&dir, "CLAWDAO_GATEWAY_DEV_PORT"),
            Some("18992".to_string())
        );
        assert_eq!(dotenv_lookup_in(&dir, "NOT_THERE"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dotenv_lookup_applies_the_priority_order() {
        // `.env` < `.env.local` < `.env.[mode]` < `.env.[mode].local`
        // （与 Vite `loadEnv` 一致：后者覆盖前者）
        let mode_file = if cfg!(debug_assertions) {
            ".env.development"
        } else {
            ".env.production"
        };
        let mode_local = if cfg!(debug_assertions) {
            ".env.development.local"
        } else {
            ".env.production.local"
        };
        let dir = temp_env_dir(&[
            (".env", "K=from_env\n"),
            (".env.local", "K=from_local\n"),
            (mode_file, "K=from_mode\n"),
            (mode_local, "K=from_mode_local\n"),
        ]);
        assert_eq!(
            dotenv_lookup_in(&dir, "K"),
            Some("from_mode_local".to_string()),
            "优先级必须与 Vite 一致（最后加载的赢）"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dotenv_lookup_ignores_missing_files() {
        let dir = temp_env_dir(&[]);
        assert_eq!(dotenv_lookup_in(&dir, "K"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn repo_root_is_found_by_walking_up() {
        // ⭐ 向上找「含 packages/clawdao/manifest.json 的那一层」必须成立 ——
        //   否则 Rust 读不到仓库根的 .env ⇒ 用户改了端口不生效。
        //   （单测的 cwd = crate 目录 ⇒ 上溯 3 层到仓库根。）
        let root = repo_root().expect("应当能从 crate 目录向上找到仓库根");
        assert!(root.join("packages/clawdao/manifest.json").is_file());
    }
}
