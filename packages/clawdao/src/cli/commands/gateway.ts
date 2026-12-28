/**
 * `clawdao gateway` —— 网关生命周期（plan 076 W5）。
 *
 *   clawdao gateway start [--port n] [--host h] [--no-open] [--daemon] [--verbose]
 *   clawdao gateway stop
 *   clawdao gateway restart
 *   clawdao gateway status
 *   clawdao gateway logs [--lines n]
 *
 * ⭐ 行为链（plan 076 §3.2 规格）：
 *   起 gateway → **同端口托管前端静态** → 打印 URL → 开浏览器（除非 `--no-open`）
 *   → 前台阻塞（除非 `--daemon`）。
 *
 * ⭐ 为什么 gateway 是**子进程**而不是同进程跑：
 *   核心用的是 `Bun.serve` / `Bun.spawn`（plan 076 B1 拍板「保持 Bun 现状」），
 *   而 CLI 还需要能「起完就退出」（`--daemon`）⇒ 子进程最自然，
 *   而且与 **Tauri 线**用的是**同一套**启动路径（`src/server/launcher.ts`）⇒ 两种形态同构。
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  appendFileSync,
  mkdirSync,
  openSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';

import { GatewayClient } from '../http';
import { gatewayLogFile, gatewayPidFile, packageRoot } from '../paths';
import { PROD_GATEWAY_PORT, resolvePortFromEnv } from '../../shared/gateway-ports';

/**
 * ⭐ 默认端口 = **生产端口**（5291）。
 *
 * CLI 是**发布形态**（npm 包 / 装完就能用的那条命令）⇒ 默认必须与生产一致。
 * 开发时想跑在别的端口：`CLAWDAO_GATEWAY_PORT=5292 clawdao gateway start`
 * （或 `--port 5292`）。
 *
 * ⚠️ **不要**把默认值改成开发端口 —— 那会让装好的生产版 CLI 去抢 dev 的端口。
 */
const DEFAULT_PORT = PROD_GATEWAY_PORT;
const DEFAULT_HOST = '127.0.0.1';

/** 优雅退出等待（与 manifest 的 `lifecycle.gracefulShutdownMs: 3000` 对齐）。 */
const GRACE_MS = 3000;

export interface GatewayStartOptions {
  port?: number;
  host?: string;
  noOpen?: boolean;
  daemon?: boolean;
  verbose?: boolean;
}

/* ------------------------------------------------------------------ 工具 */

/** 用系统默认程序打开 URL（macOS `open` / Linux `xdg-open` / Windows `start`）。 */
export function openBrowser(url: string): boolean {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    // ⭐ v1.0.35 —— 去掉 `detached: true`：`spawnSync` **没有**这个选项
    //   （`detached` 是 `spawn` 的）⇒ 它一直是被静默忽略的死参数
    //   ⇒ 留着只会让类型系统报错。行为**一字不变**（本来就没生效）。
    const r = spawnSync(cmd, args, { stdio: 'ignore' });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * pid 文件的内容：**JSON**（含 pid + 端口/主机）。
 *
 * ⭐ 为什么不是纯 pid：daemon 可能跑在**非默认端口**上（`--port`）⇒
 *   只存 pid 的话，`clawdao gateway status` 会去问默认端口 ⇒ 报「没在跑」。
 *   （实测踩到过。）
 */
export interface GatewayPidRecord {
  pid: number;
  port: number;
  host: string;
  baseUrl: string;
  startedAt: string;
}

/** 读 pid 文件（没有 ⇒ null）。 */
export function readPidRecord(): GatewayPidRecord | null {
  try {
    const f = gatewayPidFile();
    if (!existsSync(f)) return null;
    const raw = readFileSync(f, 'utf-8').trim();
    if (!raw) return null;
    // 兼容纯 pid 的旧格式。
    if (/^\d+$/.test(raw)) {
      return { pid: Number(raw), port: DEFAULT_PORT, host: DEFAULT_HOST, baseUrl: `http://127.0.0.1:${DEFAULT_PORT}`, startedAt: '' };
    }
    return JSON.parse(raw) as GatewayPidRecord;
  } catch {
    return null;
  }
}

/** 只取 pid。 */
export function readPid(): number | null {
  return readPidRecord()?.pid ?? null;
}

/** 进程是否还活着。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 等待 gateway 健康（探针 `/api/health`）。 */
async function waitHealthy(client: GatewayClient, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.healthy(1000)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/* --------------------------------------------------------------- start */

/**
 * 启动 gateway。
 *
 * @returns 进程退出码（0 = 成功）
 */
export async function gatewayStart(opts: GatewayStartOptions = {}): Promise<number> {
  // 端口优先级：`--port` > `CLAWDAO_GATEWAY_PORT` > `PORT` > 生产端口。
  const port =
    typeof opts.port === 'number' && Number.isInteger(opts.port) && opts.port > 0
      ? opts.port
      : resolvePortFromEnv(process.env);
  const host = opts.host ?? process.env.HOST ?? DEFAULT_HOST;
  const baseUrl = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  const client = new GatewayClient({ baseUrl });

  if (await client.healthy(1200)) {
    console.log(`✅ gateway 已经在跑：${baseUrl}`);
    console.log(`   （要重启请用 \`clawdao gateway restart\`）`);
    if (!opts.noOpen) openBrowser(`${baseUrl}/`);
    return 0;
  }

  const entry = join(packageRoot(), 'src', 'server', 'launcher.ts');
  if (!existsSync(entry)) {
    console.error(`❌ 找不到 gateway 入口：${entry}`);
    return 70;
  }

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PORT: String(port),
    HOST: host,
  };

  // 日志：daemon 模式下 stdout/stderr 必须落文件（`clawdao gateway logs` 要读它）。
  // ⭐ 用**文件描述符**而不是 shell 重定向 —— 不拼字符串 ⇒ 没有注入面。
  const logFile = gatewayLogFile();
  let logFd: number | null = null;
  if (opts.daemon) {
    try {
      mkdirSync(join(logFile, '..'), { recursive: true });
      logFd = openSync(logFile, 'a');
    } catch {
      /* 日志文件打不开不是致命问题 */
    }
  }

  const child = spawn(process.execPath, [entry], {
    cwd: packageRoot(),
    env,
    stdio: logFd === null
      ? ['ignore', 'inherit', 'inherit']
      : ['ignore', logFd, logFd],
    detached: opts.daemon === true,
  });

  if (opts.daemon) {
    child.unref();
    if (logFd !== null) {
      try {
        closeSync(logFd);
      } catch {
        /* ignore */
      }
    }
  }

  const ok = await waitHealthy(client, 30_000);
  if (!ok) {
    console.error(`❌ gateway 没能就绪（等了 30s）：${baseUrl}`);
    console.error('   看日志：clawdao gateway logs');
    return 1;
  }

  if (opts.daemon) {
    try {
      const record: GatewayPidRecord = {
        pid: child.pid ?? 0,
        port,
        host,
        baseUrl,
        startedAt: new Date().toISOString(),
      };
      writeFileSync(gatewayPidFile(), JSON.stringify(record, null, 2), 'utf-8');
    } catch {
      /* 写不了 pid 文件 ⇒ stop 只能靠端口 */
    }
  }

  console.log(`✅ gateway 已启动：${baseUrl}`);
  console.log(`   前端（浏览器打开这个地址）：${baseUrl}/`);
  console.log(`   API：${baseUrl}/api/*`);
  if (opts.daemon) {
    console.log(`   pid=${child.pid}（pid 文件：${gatewayPidFile()}）`);
    console.log('   停止：clawdao gateway stop');
  }

  if (!opts.noOpen) {
    const opened = openBrowser(`${baseUrl}/`);
    if (!opened) {
      console.log(`   （没能自动开浏览器，请手动打开 ${baseUrl}/）`);
    }
  }

  if (opts.daemon) return 0;

  // 前台：等子进程退出（Ctrl-C 也会转发）。
  const forward = (sig: NodeJS.Signals) => {
    try {
      child.kill(sig);
    } catch {
      /* 已经退出 */
    }
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));

  await new Promise<void>((resolve) => {
    child.on('exit', () => resolve());
  });
  return 0;
}

/* ---------------------------------------------------------------- stop */

export async function gatewayStop(): Promise<number> {
  const pid = readPid();
  if (!pid) {
    // 没有 pid 文件 ⇒ 退而求其次：按端口找（Linux/macOS 有 lsof）。
    const killed = killByPort();
    console.log(killed ? '✅ gateway 已停止（按端口找到并结束）' : 'ℹ️  没有在跑的 gateway');
    return 0;
  }
  if (!isAlive(pid)) {
    try {
      unlinkSync(gatewayPidFile());
    } catch {
      /* ignore */
    }
    console.log('ℹ️  gateway 已经不在跑了（清理了过期的 pid 文件）');
    return 0;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    console.error(`❌ 结束 gateway（pid=${pid}）失败：${err}`);
    return 1;
  }

  const deadline = Date.now() + GRACE_MS;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (isAlive(pid)) {
    console.warn(`⚠️  gateway（pid=${pid}）没在 ${GRACE_MS}ms 内退出 ⇒ 强制结束`);
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
  try {
    unlinkSync(gatewayPidFile());
  } catch {
    /* ignore */
  }
  console.log('✅ gateway 已停止');
  return 0;
}

/** 按端口找进程并结束（没有 pid 文件时的兜底）。 */
function killByPort(): boolean {
  const port = resolvePortFromEnv(process.env);
  try {
    const out = spawnSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf-8' });
    const pids = (out.stdout ?? '')
      .split('\n')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (pids.length === 0) return false;
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* ignore */
      }
    }
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------- restart */

export async function gatewayRestart(opts: GatewayStartOptions = {}): Promise<number> {
  await gatewayStop();
  await new Promise((r) => setTimeout(r, 500));
  return gatewayStart(opts);
}

/* --------------------------------------------------------------- status */

export async function gatewayStatus(): Promise<number> {
  // ⭐ 端口/主机优先取**pid 文件**里记的（daemon 可能跑在非默认端口上），
  //   退回环境变量 ⇒ 再退回默认值。
  const record = readPidRecord();
  const port = record?.port ?? resolvePortFromEnv(process.env);
  const host = record?.host ?? process.env.HOST ?? DEFAULT_HOST;
  const baseUrl = record?.baseUrl ?? `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  const client = new GatewayClient({ baseUrl });
  const pid = record?.pid ?? null;
  const healthy = await client.healthy(1500);

  console.log(`gateway：${baseUrl}`);
  console.log(`  状态：${healthy ? '✅ 运行中' : '❌ 没在跑'}`);
  console.log(`  pid ：${pid ? (isAlive(pid) ? pid : `${pid}（已失效）`) : '—'}`);
  if (record?.startedAt) console.log(`  启动：${record.startedAt}`);
  console.log(`  前端：${baseUrl}/`);
  return healthy ? 0 : 1;
}

/* ----------------------------------------------------------------- logs */

export async function gatewayLogs(lines = 100): Promise<number> {
  const file = gatewayLogFile();
  if (!existsSync(file)) {
    console.log(`ℹ️  还没有日志文件：${file}`);
    console.log('   （`clawdao gateway start --daemon` 之后才会有）');
    return 0;
  }
  const content = readFileSync(file, 'utf-8');
  const all = content.split('\n');
  console.log(all.slice(Math.max(0, all.length - lines)).join('\n'));
  return 0;
}

/** 追加一行到 gateway 日志（CLI 侧的事件也记进去）。 */
export function appendGatewayLog(line: string): void {
  try {
    const file = gatewayLogFile();
    const dir = join(file, '..');
    if (!existsSync(dir)) {
      require('node:fs').mkdirSync(dir, { recursive: true });
    }
    appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`, 'utf-8');
  } catch {
    /* 日志失败不影响主流程 */
  }
}
