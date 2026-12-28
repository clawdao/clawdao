use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;

use crate::port_allocator::kill_process_group;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

// CREATE_NO_WINDOW (0x08000000) — see services/embedded.rs for the
// full rationale. Generic agents (opencode, openclaw, etc.) are
// themselves console-subsystem binaries; without this flag, every
// `AgentHub → Start` would pop a black box. We keep the original
// `Stdio::inherit()` for stdout/stderr so a developer running
// clawdao from a terminal still sees the agent's output inline;
// CREATE_NO_WINDOW is only set on Windows and is a no-op when the
// parent already has a console attached.
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentStatus {
    Installed,
    Stopped,
    Starting,
    Running,
    Error,
    NotInstalled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstance {
    pub id: String,
    pub agent_type: String,
    pub status: AgentStatus,
    pub pid: Option<u32>,
    pub port: Option<u16>,
    pub started_at: Option<String>,
    pub stdout_log: Vec<String>,
    pub stderr_log: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServiceInstance {
    pub id: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub pid: Option<u32>,
    pub status: AgentStatus,
    pub started_at: Option<String>,
    pub stdout_log: Vec<String>,
    pub stderr_log: Vec<String>,
}

pub struct AgentRuntime {
    processes: Mutex<HashMap<String, Child>>,
    instances: Mutex<HashMap<String, AgentInstance>>,
    local_services: Mutex<HashMap<String, Child>>,
    local_service_instances: Mutex<HashMap<String, LocalServiceInstance>>,
    // ponytail: 项目级进程登记表。AgentRuntime spawn 出来的进程在这里也登记一份，
    // 退出时 process_registry.kill_all() 会一并清理（即便 AgentRuntime::Drop
    // 还没轮到，或者 shutdown handler 漏了某个分支）。AgentRuntime 仍保留自己
    // 的 Child 句柄做 try_wait / status 流 — register_external 模式只传 pid。
    process_registry: Option<std::sync::Arc<crate::process_registry::ProcessRegistry>>,
}

/// Drop guard: kill all spawned child processes (and their subprocesses)
/// when the manager is dropped.
impl Drop for AgentRuntime {
    fn drop(&mut self) {
        // Kill agent processes
        if let Ok(mut processes) = self.processes.try_lock() {
            if !processes.is_empty() {
                eprintln!("[AgentRuntime] Drop: killing {} agent processes", processes.len());
            }
            for (_, mut child) in processes.drain() {
                kill_process_group(child.id());
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        // Kill local services
        if let Ok(mut services) = self.local_services.try_lock() {
            if !services.is_empty() {
                eprintln!("[AgentRuntime] Drop: killing {} local services", services.len());
            }
            for (_, mut child) in services.drain() {
                kill_process_group(child.id());
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl AgentRuntime {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            instances: Mutex::new(HashMap::new()),
            local_services: Mutex::new(HashMap::new()),
            local_service_instances: Mutex::new(HashMap::new()),
            process_registry: None,
        }
    }

    pub fn with_registry(registry: std::sync::Arc<crate::process_registry::ProcessRegistry>) -> Self {
        let mut r = Self::new();
        r.process_registry = Some(registry);
        r
    }

    pub fn spawn(
        &self,
        id: String,
        agent_type: String,
        command: String,
        args: Vec<String>,
        env_vars: HashMap<String, String>,
        port: u16,
    ) -> Result<AgentInstance, String> {
        let mut instances = self.instances.lock().map_err(|e| e.to_string())?;
        let mut processes = self.processes.lock().map_err(|e| e.to_string())?;

        if processes.contains_key(&id) {
            return Err(format!("Agent {} is already running", id));
        }

        // Inject the allocated port into the command arguments.
        // Only replaces `--port 0` or `{{PORT}}` placeholders.
        // Explicit non-zero ports (e.g. openclaw --port 18789) are preserved.
        let mut final_args = args.clone();
        let mut port_injected = false;
        for i in 0..final_args.len() {
            if final_args[i] == "--port" || final_args[i] == "-p" {
                if i + 1 < final_args.len() {
                    if final_args[i + 1] == "0" || final_args[i + 1] == "{{PORT}}" {
                        final_args[i + 1] = port.to_string();
                    }
                    port_injected = true;
                }
            } else if final_args[i].contains("{{PORT}}") {
                final_args[i] = final_args[i].replace("{{PORT}}", &port.to_string());
                port_injected = true;
            }
        }
        if !port_injected {
            final_args.push("--port".to_string());
            final_args.push(port.to_string());
        }

        let mut cmd = Command::new(&command);
        cmd.args(&final_args)
            .envs(&env_vars)
            // **v1.0.25 fix — stdin must be `Stdio::null()`** for the same
            // reason as services/embedded.rs / lib.rs / im_gateway.rs:
            // macOS spawns a console child with the GUI parent's tty
            // inherited on stdin; the agent's runtime init polls the tty
            // and can hang forever. The parent then blocks in `child.wait()`
            // and the Tauri `setup()` closure never returns. agent binary
            // never reads stdin anyway; null it.
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // Isolate child and its subprocesses into a process group so we
        // can kill them all at once on shutdown.
        #[cfg(unix)]
        cmd.process_group(0);

        // ponytail: 顶部注释承诺了 CREATE_NO_WINDOW（"every `AgentHub → Start`
        // would pop a black box"），但实际只有 spawn_local_service 用了，
        // spawn() 自己漏了。补上 —— generic agents (opencode / openclaw) 在
        // Windows 上都是 console subsystem，不加这个旗必弹黑窗。
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd.spawn().map_err(|e| {
            format!(
                "Failed to spawn '{} {}': {}. Is '{}' installed and in PATH?",
                command,
                final_args.join(" "),
                e,
                command
            )
        })?;

        let pid = child.id();

        // Store process first so we can kill it if health check fails
        processes.insert(id.clone(), child);

        // ponytail: 登记到项目级进程表，关窗时统一 kill
        if let Some(reg) = &self.process_registry {
            reg.register_external(
                &format!("agent:{id}"),
                crate::process_registry::ProcessKind::Agent,
                pid,
                Some(port),
                command.clone(),
                args.clone(),
            );
        }

        let instance = AgentInstance {
            id: id.clone(),
            agent_type: agent_type.clone(),
            status: AgentStatus::Starting,
            pid: Some(pid),
            port: Some(port),
            started_at: Some(chrono::Local::now().to_rfc3339()),
            stdout_log: vec![format!("[{}] Process spawned with PID {}", agent_type, pid)],
            stderr_log: vec![],
        };

        instances.insert(id.clone(), instance.clone());

        // Health check: wait for the port to be open
        let health_check_result = Self::wait_for_port(&agent_type, port, Duration::from_secs(10));

        if let Ok(()) = health_check_result {
            if let Some(inst) = instances.get_mut(&id) {
                inst.status = AgentStatus::Running;
                inst.stdout_log.push(format!(
                    "[{}] Health check passed on port {}",
                    agent_type, port
                ));
            }
            // Return the updated instance from the store, not the stale clone
            Ok(instances.get(&id).cloned().unwrap_or(instance))
        } else {
            // Kill the failed process
            if let Some(mut child) = processes.remove(&id) {
                let _ = child.kill();
            }
            instances.remove(&id);
            Err(format!(
                "Agent '{}' failed health check on port {}. Process may have crashed or port is blocked.",
                agent_type, port
            ))
        }
    }

    fn wait_for_port(agent_type: &str, port: u16, timeout: Duration) -> Result<(), String> {
        let start = Instant::now();
        let is_opencode = agent_type == "opencode";

        while start.elapsed() < timeout {
            match std::net::TcpStream::connect(("127.0.0.1", port)) {
                Ok(mut stream) => {
                    if !is_opencode {
                        // For non-opencode agents, TCP open is sufficient
                        return Ok(());
                    }

                    // For opencode, verify the HTTP health endpoint
                    let health_req = format!(
                        "GET /global/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                        port
                    );
                    if stream.write_all(health_req.as_bytes()).is_ok() {
                        let mut buf = [0u8; 1024];
                        stream.set_read_timeout(Some(Duration::from_millis(500))).ok();
                        if let Ok(n) = stream.read(&mut buf) {
                            let response = String::from_utf8_lossy(&buf[..n]);
                            if response.contains("200 OK") && response.contains("healthy") {
                                return Ok(());
                            }
                        }
                    }
                    // Health endpoint not ready yet, keep waiting
                }
                Err(_) => thread::sleep(Duration::from_millis(200)),
            }
        }
        Err(format!(
            "Agent '{}' health check failed on port {} within {:?}. Process may have crashed or port is blocked.",
            agent_type, port, timeout
        ))
    }

    pub fn kill(&self, id: &str) -> Result<(), String> {
        let mut processes = self.processes.lock().map_err(|e| e.to_string())?;
        let mut instances = self.instances.lock().map_err(|e| e.to_string())?;

        if let Some(mut child) = processes.remove(id) {
            kill_process_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }

        if let Some(instance) = instances.get_mut(id) {
            instance.status = AgentStatus::Stopped;
            instance.pid = None;
            instance.port = None;
        }

        Ok(())
    }

    pub fn get_status(&self, id: &str) -> Option<AgentInstance> {
        let instances = self.instances.lock().ok()?;
        instances.get(id).cloned()
    }

    pub fn list_all(&self) -> Vec<AgentInstance> {
        let instances = self.instances.lock().unwrap();
        instances.values().cloned().collect()
    }

    pub fn detect(&self, command: &str) -> bool {
        // Primary check: `which` (Unix) or `where` (Windows)
        let which_cmd = if cfg!(target_os = "windows") { "where" } else { "which" };
        let mut which_cmd_handle = Command::new(which_cmd);
        which_cmd_handle
            .arg(command)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // ponytail: `where.exe` 是 console subsystem，GUI 父进程 spawn 它会
        // 弹黑窗。CREATE_NO_WINDOW 让它静默执行。
        #[cfg(target_os = "windows")]
        which_cmd_handle.creation_flags(CREATE_NO_WINDOW);
        let which_found = which_cmd_handle
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if which_found {
            return true;
        }

        // Fallback: scan common installation paths
        let home_dir = dirs::home_dir().unwrap_or_default();
        let mut candidate_paths: Vec<std::path::PathBuf> = vec![
            home_dir.join(".npm-global").join("bin").join(command),
            home_dir.join(".local").join("bin").join(command),
        ];
        #[cfg(not(target_os = "windows"))]
        {
            candidate_paths.push(std::path::PathBuf::from(format!("/usr/local/bin/{}", command)));
            candidate_paths.push(std::path::PathBuf::from(format!("/usr/bin/{}", command)));
        }
        #[cfg(target_os = "macos")]
        {
            candidate_paths.push(std::path::PathBuf::from(format!("/opt/homebrew/bin/{}", command)));
        }

        // Add nvm paths (common node version managers)
        let nvm_dirs = [
            std::env::var("NVM_DIR").ok().map(std::path::PathBuf::from),
            Some(home_dir.join(".nvm")),
        ];
        for nvm_dir in nvm_dirs.into_iter().flatten() {
            let versions_path = nvm_dir.join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&versions_path) {
                for entry in entries.flatten() {
                    let bin_path = entry.path().join("bin").join(command);
                    candidate_paths.push(bin_path);
                    #[cfg(target_os = "windows")]
                    candidate_paths.push(entry.path().join(command));
                }
            }
        }

        // Also check PATH directories directly (macOS app bundles have limited PATH)
        if let Ok(path_env) = std::env::var("PATH") {
            let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
            for dir in path_env.split(sep) {
                if dir.is_empty() {
                    continue;
                }
                candidate_paths.push(std::path::PathBuf::from(dir).join(command));
            }
        }

        for path in candidate_paths {
            if Self::validate_binary(&path) {
                return true;
            }
        }

        false
    }

    /// Validate that a path points to an executable binary by running `--version`
    fn validate_binary(path: &std::path::Path) -> bool {
        if !path.exists() {
            return false;
        }
        // Run `<path> --version` to verify it's a real binary
        let mut cmd = Command::new(path);
        cmd.arg("--version")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // ponytail: 大多数 agent CLI (opencode / openclaw) 是 console subsystem，
        // 不加 CREATE_NO_WINDOW 在 Windows 上必弹黑窗。dev 探测阶段一连跑几次，
        // 用户能看到一串黑窗闪过。
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let output = cmd.output();

        match output {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                // Accept if either stdout or stderr contains version-like output
                // (many CLIs write --version to stderr)
                out.status.success()
                    || stdout.contains("version")
                    || stdout.contains("Version")
                    || stderr.contains("version")
                    || stderr.contains("Version")
            }
            Err(_) => false,
        }
    }

    // --- Local service management (no port allocation, no health check) ---

    /// 2026-09-12 — 删掉了本地那份 `kill -9` 无差别杀端口的实现，改走
    /// `port_allocator::kill_process_on_port`（含归属校验：只回收自家孤儿进程，
    /// 别人的进程跳过并留日志）。
    fn kill_process_on_port(port: u16) -> bool {
        crate::port_allocator::kill_process_on_port(port)
    }

    pub fn spawn_local_service(
        &self,
        id: String,
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env_vars: HashMap<String, String>,
    ) -> Result<LocalServiceInstance, String> {
        // Extract port from args (bridge script: args[1] is the port number)
        let port = args.get(1).and_then(|p| p.parse::<u16>().ok());

        // If a specific port is requested, kill any stale process using it.
        // This handles old bridge processes left over from previous app runs
        // that would otherwise cause "Address already in use" errors.
        if let Some(port) = port {
            if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                if Self::kill_process_on_port(port) {
                    eprintln!("[AgentRuntime] Port {} held by a stale ClawDao process — killed", port);
                    thread::sleep(Duration::from_secs(1));
                } else {
                    // 不是我们的进程：不杀。交给 spawn 报 "Address already in use"，
                    // 用户能在「连接状态」面板里看到占用者。
                    eprintln!(
                        "[AgentRuntime] Port {} is in use by a process that is not ClawDao's — not killing it",
                        port
                    );
                }
            }
        }

        // On macOS, strip Gatekeeper quarantine attributes from the model directory
        // to prevent repeated "Apple cannot verify" popups when Python loads .so files.
        #[cfg(target_os = "macos")]
        if let Some(ref dir) = &cwd {
            let xattr_result = Command::new("xattr")
                .args(["-dr", "com.apple.quarantine", dir])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output();

            if let Ok(output) = xattr_result {
                if !output.status.success() {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    eprintln!("[AgentRuntime] xattr warning for {}: {}", dir, stderr.trim());
                }
            }
        }

        let mut services = self.local_services.lock().map_err(|e| e.to_string())?;
        let mut instances = self.local_service_instances.lock().map_err(|e| e.to_string())?;

        // If a stale record exists, check if the process is actually alive
        if let Some(child) = services.get_mut(&id) {
            match child.try_wait() {
                Ok(None) => {
                    return Err(format!("Local service {} is already running", id));
                }
                Ok(Some(_)) | Err(_) => {
                    // Process has exited or error — clean up stale record
                    services.remove(&id);
                    instances.remove(&id);
                }
            }
        }

        let mut cmd = Command::new(&command);
        cmd.args(&args)
            .envs(&env_vars)
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());

        if let Some(ref dir) = cwd {
            cmd.current_dir(dir);
        }

        #[cfg(unix)]
        cmd.process_group(0);

        // See top-of-file comment. Inheriting the parent's stdio is
        // fine when the parent already has a console (e.g. a developer
        // running clawdao from a terminal) — but the GUI double-click
        // path would otherwise materialize a stray console for the
        // agent child. CREATE_NO_WINDOW suppresses that without
        // affecting terminal-launched parents.
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Failed to spawn '{} {}': {}. Is '{}' installed and accessible?",
                command,
                args.join(" "),
                e,
                command
            )
        })?;

        let pid = child.id();

        // Brief wait to let the process start or fail fast
        thread::sleep(Duration::from_millis(500));

        // Check if process exited immediately (e.g. port in use, missing deps)
        match child.try_wait() {
            Ok(Some(exit_status)) => {
                return Err(format!(
                    "Local service '{}' exited immediately with status: {}. Check that port {} is not in use and the model path is correct.",
                    id,
                    exit_status,
                    port.map(|p| p.to_string()).unwrap_or_else(|| "unknown".to_string())
                ));
            }
            Ok(None) => {
                // Process is still running — good
            }
            Err(e) => {
                return Err(format!(
                    "Local service '{}' process check failed: {}.",
                    id, e
                ));
            }
        }

        // If we have a port, wait for it to become reachable
        if let Some(port) = port {
            let health_check_result = Self::wait_for_port(&id, port, Duration::from_secs(15));
            if let Err(ref e) = health_check_result {
                let _ = child.kill();
                services.remove(&id);
                return Err(format!(
                    "Local service '{}' health check failed on port {}: {}. The process may have crashed or the port is blocked.",
                    id, port, e
                ));
            }
        }

        services.insert(id.clone(), child);

        // ponytail: 登记到项目级进程表。FunASR / CosyVoice 等本地模型都走这条，
        // 关窗时统一 kill（之前漏掉的累加端口问题由此根治）。
        if let Some(reg) = &self.process_registry {
            reg.register_external(
                &format!("local:{id}"),
                crate::process_registry::ProcessKind::LocalModel,
                pid,
                port,
                command.clone(),
                args.clone(),
            );
        }

        let instance = LocalServiceInstance {
            id: id.clone(),
            command: command.clone(),
            args: args.clone(),
            cwd: cwd.clone(),
            pid: Some(pid),
            status: AgentStatus::Running,
            started_at: Some(chrono::Local::now().to_rfc3339()),
            stdout_log: vec![format!("[{}] Process spawned with PID {}", id, pid)],
            stderr_log: vec![],
        };

        instances.insert(id.clone(), instance.clone());
        Ok(instance)
    }

    pub fn kill_local_service(&self, id: &str) -> Result<(), String> {
        let mut services = self.local_services.lock().map_err(|e| e.to_string())?;
        let mut instances = self.local_service_instances.lock().map_err(|e| e.to_string())?;

        if let Some(mut child) = services.remove(id) {
            kill_process_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }

        if let Some(instance) = instances.get_mut(id) {
            instance.status = AgentStatus::Stopped;
            instance.pid = None;
        }

        Ok(())
    }

    // ponytail: 关窗时统一杀掉所有本地服务（FunASR / 任意 start_local_service
    // 起的服务），避免下次启动探测端口（40000→40001→40007）累加。
    pub fn kill_all_local_services(&self) {
        let mut services = match self.local_services.lock() {
            Ok(s) => s,
            Err(_) => return,
        };
        if services.is_empty() { return; }
        eprintln!("[AgentRuntime] kill_all_local_services: {}", services.len());
        for (_, mut child) in services.drain() {
            kill_process_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(mut instances) = self.local_service_instances.lock() {
            for inst in instances.values_mut() {
                inst.status = AgentStatus::Stopped;
                inst.pid = None;
            }
        }
    }

    pub fn kill_all_agents(&self) {
        let mut processes = match self.processes.lock() {
            Ok(p) => p,
            Err(_) => return,
        };
        if processes.is_empty() { return; }
        eprintln!("[AgentRuntime] kill_all_agents: {}", processes.len());
        for (_, mut child) in processes.drain() {
            kill_process_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(mut instances) = self.instances.lock() {
            for inst in instances.values_mut() {
                inst.status = AgentStatus::Stopped;
                inst.pid = None;
            }
        }
    }

    pub fn get_local_service_status(&self, id: &str) -> Option<LocalServiceInstance> {
        // Lock order must match spawn_local_service / kill_local_service: services first, then instances
        let mut services = self.local_services.lock().ok()?;
        let mut instances = self.local_service_instances.lock().ok()?;

        let mut inst = instances.get(id)?.clone();

        if let Some(child) = services.get_mut(id) {
            match child.try_wait() {
                Ok(None) => {
                    inst.status = AgentStatus::Running;
                }
                Ok(Some(_)) => {
                    // Process has exited — clean up stale records
                    services.remove(id);
                    instances.remove(id);
                    inst.status = AgentStatus::Stopped;
                    inst.pid = None;
                }
                Err(_) => {
                    inst.status = AgentStatus::Error;
                }
            }
        } else {
            // No process record but instance record exists — stale data
            instances.remove(id);
            inst.status = AgentStatus::Stopped;
            inst.pid = None;
        }

        Some(inst)
    }
}


