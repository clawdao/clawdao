/**
 * agent / local service **进程管理**命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * 5 条命令：`spawn_agent` · `kill_agent` · `get_agent_status` ·
 * `start_local_service` · `stop_local_service`。
 *
 * ## 契约逐字对齐 Rust `agent_runtime.rs` + `commands/agent.rs`
 *
 * ⭐ `AgentInstance` / `LocalServiceInstance` 都带 **`rename_all = "camelCase"`**
 *   ⇒ `agentType` / `startedAt` / `stdoutLog` / `stderrLog`。
 * ⭐ `AgentStatus` 是 **`rename_all = "lowercase"`** 的枚举
 *   ⇒ `installed` / `stopped` / `starting` / `running` / `error` / `notinstalled`。
 *
 * ## ⭐ 端口注入规则（照搬 Rust，改错会让 agent 起在错端口上）
 *
 * 1. 命令行里已有 `--port N` / `-p N`：
 *    - N 是**合法非零**端口 ⇒ 用它（前端显式指定）
 *    - 否则（0 / 非法 / 缺失）⇒ **分配一个新端口**
 * 2. 注入时只替换 `--port 0` / `-p 0` / `{{PORT}}`；
 *    ⭐ **显式的非零端口要保留**（`opencode --port 18789` 不能被改）。
 * 3. ⭐ **命令行里完全没有端口参数 ⇒ 追加** `--port <port>`。
 *
 * ## ⭐ 健康检查（照搬 Rust）
 *
 * - 最多等 10s（agent）/ 15s（local service）⇒ 端口能连上。
 * - ⭐ `opencode` 还要额外验证 HTTP 健康端点（`GET /global/health`
 *   返回体含 `200 OK` **且** 含 `healthy`）—— 光端口开着不算。
 * - 失败 ⇒ **杀掉进程** + 清理登记 + 报错。
 */

import { connect } from 'net';
import { spawn, type Subprocess } from 'bun';

import { getAvailablePort } from './agent-utils';

/* ------------------------------------------------------------------ 类型 */

/** Rust `AgentStatus`（lowercase 枚举）。 */
export type AgentStatus = 'installed' | 'stopped' | 'starting' | 'running' | 'error' | 'notinstalled';

/** Rust `AgentInstance`（camelCase）。 */
export interface AgentInstance {
  id: string;
  agentType: string;
  status: AgentStatus;
  pid: number | null;
  port: number | null;
  startedAt: string | null;
  stdoutLog: string[];
  stderrLog: string[];
}

/** Rust `LocalServiceInstance`（camelCase）。 */
export interface LocalServiceInstance {
  id: string;
  command: string;
  args: string[];
  cwd: string | null;
  pid: number | null;
  status: AgentStatus;
  startedAt: string | null;
  stdoutLog: string[];
  stderrLog: string[];
}

/** Rust `SpawnAgentRequest`（camelCase）。 */
export interface SpawnAgentRequest {
  id: string;
  agentType: string;
  command: string;
  args: string[];
  envVars: Record<string, string>;
}

/** Rust `StartLocalServiceRequest`（camelCase）。 */
export interface StartLocalServiceRequest {
  id: string;
  command: string;
  args: string[];
  cwd?: string | null;
  envVars: Record<string, string>;
}

/* ------------------------------------------------------------- 内部状态 */

interface RunningAgent {
  proc: Subprocess;
  instance: AgentInstance;
}

interface RunningLocalService {
  proc: Subprocess;
  instance: LocalServiceInstance;
}

const agents = new Map<string, RunningAgent>();
const localServices = new Map<string, RunningLocalService>();

/** TCP 探活。 */
function tcpOpen(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * ⭐ Rust `wait_for_port` 的逐字镜像。
 *
 * - `opencode` 额外要求 HTTP 健康端点返回 `200 OK` **且** 含 `healthy`。
 * - 超时 ⇒ false。
 */
async function waitForPort(
  agentType: string,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  const isOpencode = agentType === 'opencode';
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (isOpencode) {
      const ok = await httpHealthOk(port);
      if (ok) return true;
    } else if (await tcpOpen(port, 500)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** `GET /global/health` ⇒ 响应含 `200 OK` 且含 `healthy`。 */
async function httpHealthOk(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once('connect', () => {
      socket.write(
        `GET /global/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
      );
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString();
        if (buf.length > 1024) {
          finish(buf.includes('200 OK') && buf.includes('healthy'));
        }
      });
      socket.once('end', () => finish(buf.includes('200 OK') && buf.includes('healthy')));
      socket.once('error', () => finish(false));
    });
    socket.once('error', () => finish(false));
  });
}

/** ⭐ 端口注入（照搬 Rust）。 */
function injectPort(args: string[], port: number): { args: string[]; injected: boolean } {
  const finalArgs = [...args];
  let injected = false;
  for (let i = 0; i < finalArgs.length; i++) {
    if (finalArgs[i] === '--port' || finalArgs[i] === '-p') {
      if (i + 1 < finalArgs.length) {
        if (finalArgs[i + 1] === '0' || finalArgs[i + 1] === '{{PORT}}') {
          finalArgs[i + 1] = String(port);
        }
        injected = true;
      }
    } else if (finalArgs[i].includes('{{PORT}}')) {
      finalArgs[i] = finalArgs[i].split('{{PORT}}').join(String(port));
      injected = true;
    }
  }
  if (!injected) {
    finalArgs.push('--port', String(port));
  }
  return { args: finalArgs, injected };
}

/** ⭐ 决定用哪个端口（照搬 Rust 的 `spawn_agent` 端口选择）。 */
async function resolvePort(args: string[]): Promise<number> {
  const idx = args.findIndex((a) => a === '--port' || a === '-p');
  if (idx >= 0) {
    const raw = args[idx + 1];
    if (raw !== undefined) {
      const p = Number(raw);
      if (Number.isInteger(p) && p >= 0 && p <= 65535 && p !== 0) return p;
    }
  }
  return getAvailablePort();
}

/* ------------------------------------------------------------ 命令实现 */

/** `spawn_agent` —— 启动一个 agent 进程并做健康检查。 */
export async function spawnAgent(args: Record<string, unknown>): Promise<AgentInstance> {
  const req = (args.req ?? args) as SpawnAgentRequest;
  const id = String(req.id ?? '');
  const agentType = String(req.agentType ?? '');
  const command = String(req.command ?? '');
  const reqArgs = Array.isArray(req.args) ? (req.args as string[]) : [];
  const envVars = (req.envVars ?? {}) as Record<string, string>;

  if (agents.has(id)) {
    throw new Error(`Agent ${id} is already running`);
  }

  const port = await resolvePort(reqArgs);
  const { args: finalArgs } = injectPort(reqArgs, port);

  let proc: Subprocess;
  try {
    proc = spawn({
      cmd: [command, ...finalArgs],
      env: { ...process.env, ...envVars, PORT: String(port) },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (err) {
    throw new Error(
      `Failed to spawn '${command} ${finalArgs.join(' ')}': ${err instanceof Error ? err.message : String(err)}. ` +
        `Is '${command}' installed and in PATH?`,
    );
  }

  const pid = proc.pid ?? 0;
  const instance: AgentInstance = {
    id,
    agentType,
    status: 'starting',
    pid,
    port,
    startedAt: new Date().toISOString(),
    stdoutLog: [`[${agentType}] Process spawned with PID ${pid}`],
    stderrLog: [],
  };
  agents.set(id, { proc, instance });

  const healthy = await waitForPort(agentType, port, 10000);
  if (!healthy) {
    const running = agents.get(id);
    if (running) {
      try {
        running.proc.kill();
      } catch {
        /* ignore */
      }
      agents.delete(id);
    }
    throw new Error(
      `Agent '${agentType}' failed health check on port ${port}. ` +
        `Process may have crashed or port is blocked.`,
    );
  }

  const ok = agents.get(id)!;
  ok.instance.status = 'running';
  ok.instance.stdoutLog.push(`[${agentType}] Health check passed on port ${port}`);
  return { ...ok.instance };
}

/** `kill_agent` —— 杀掉一个 agent（实例保留，状态置 stopped）。 */
export function killAgent(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const running = agents.get(id);
  if (running) {
    try {
      running.proc.kill();
    } catch {
      /* ignore */
    }
    agents.delete(id);
  }
  // ⭐ Rust 侧：实例**保留**（状态 ⇒ stopped，pid/port ⇒ null）
  const instance = running?.instance;
  if (instance) {
    instance.status = 'stopped';
    instance.pid = null;
    instance.port = null;
  }
}

/** `get_agent_status` —— 取一个 agent 的状态（没有 ⇒ null）。 */
export function getAgentStatus(args: Record<string, unknown>): AgentInstance | null {
  const running = agents.get(String(args.id ?? ''));
  return running ? { ...running.instance } : null;
}

/** `list_agents` —— 全部 agent。 */
export function listAgents(): AgentInstance[] {
  return [...agents.values()].map((a) => ({ ...a.instance }));
}

/**
 * `start_local_service` —— 启动一个本地服务（STT / TTS 模型桥）。
 *
 * ⭐ 端口从 `args[1]` 取（bridge 脚本的约定）。
 * ⚠️ 与 Rust 的**一处差别**：Rust 会在端口被占时**杀掉自己的**陈旧进程；
 *   sidecar 没有那张进程登记表 ⇒ **不杀**（杀错进程比启动失败糟得多）⇒
 *   端口被占时 spawn 会以 "Address already in use" 失败（与 Rust 的
 *   「不是我们的进程就不杀」分支一致）。
 */
export async function startLocalService(
  args: Record<string, unknown>,
): Promise<LocalServiceInstance> {
  const req = (args.req ?? args) as StartLocalServiceRequest;
  const id = String(req.id ?? '');
  const command = String(req.command ?? '');
  const reqArgs = Array.isArray(req.args) ? (req.args as string[]) : [];
  const cwd = req.cwd ?? null;
  const envVars = (req.envVars ?? {}) as Record<string, string>;

  const existing = localServices.get(id);
  if (existing) {
    const exited = existing.proc.exitCode !== null;
    if (!exited) {
      throw new Error(`Local service ${id} is already running`);
    }
    localServices.delete(id);
  }

  const port = reqArgs.length > 1 ? Number(reqArgs[1]) : NaN;

  let proc: Subprocess;
  try {
    proc = spawn({
      cmd: [command, ...reqArgs],
      env: { ...process.env, ...envVars },
      cwd: cwd ?? undefined,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (err) {
    throw new Error(
      `Failed to spawn '${command} ${reqArgs.join(' ')}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 立刻退出 ⇒ 端口/路径问题的典型症状（照搬 Rust 的错误文案）
  await new Promise((r) => setTimeout(r, 150));
  if (proc.exitCode !== null) {
    throw new Error(
      `Local service '${id}' exited immediately with status: ${proc.exitCode}. ` +
        `Check that port ${Number.isInteger(port) ? port : '?'} is not in use and the model path is correct.`,
    );
  }

  const instance: LocalServiceInstance = {
    id,
    command,
    args: reqArgs,
    cwd,
    pid: proc.pid ?? null,
    status: 'running',
    startedAt: new Date().toISOString(),
    stdoutLog: [],
    stderrLog: [],
  };
  localServices.set(id, { proc, instance });

  if (Number.isInteger(port) && port > 0) {
    const healthy = await waitForPort(id, port, 15000);
    if (!healthy) {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      localServices.delete(id);
      throw new Error(
        `Local service '${id}' failed health check on port ${port}. ` +
          `Process may have crashed or port is blocked.`,
      );
    }
  }
  return { ...instance };
}

/** `stop_local_service` —— 停掉一个本地服务。 */
export function stopLocalService(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const running = localServices.get(id);
  if (running) {
    try {
      running.proc.kill();
    } catch {
      /* ignore */
    }
    localServices.delete(id);
  }
}

/** `get_local_service_status` —— 取一个本地服务的状态（没有 ⇒ null）。 */
export function getLocalServiceStatus(args: Record<string, unknown>): LocalServiceInstance | null {
  const running = localServices.get(String(args.id ?? ''));
  return running ? { ...running.instance } : null;
}

/** Test-only：杀掉所有进程并清空登记。 */
export function __resetAgentProcessesForTests(): void {
  for (const a of agents.values()) {
    try {
      a.proc.kill();
    } catch {
      /* ignore */
    }
  }
  agents.clear();
  for (const s of localServices.values()) {
    try {
      s.proc.kill();
    } catch {
      /* ignore */
    }
  }
  localServices.clear();
}
