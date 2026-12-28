/**
 * agent 运行时的**辅助**命令的 sidecar 原生实现 —— plan 076 W3。
 *
 * 3 条：**不需要**进程管理器就能实现的那些：
 * - `get_available_port` —— 找一个空闲端口
 * - `detect_agent` —— 某个命令在不在 PATH 上
 * - `ping_local_service` —— TCP 探活
 *
 * ⚠️ 同族的 `spawn_agent` / `kill_agent` / `start_local_service` /
 *   `stop_local_service` / `get_local_service_status` 需要**进程管理器**
 *   （Rust 的 `AgentRuntime`：子进程表 + 端口注入 + 生命周期）
 *   ⇒ 属「随 W4 进程收敛一起搬」，本模块**不含**它们。
 */

import { spawnSync } from 'child_process';
import { connect } from 'net';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

/**
 * `get_available_port` —— 找一个**能 bind 的**端口。
 *
 * ⭐ Rust 侧：从一个起始端口往上扫，第一个 `TcpListener::bind("127.0.0.1", p)`
 *   成功的就是它。
 *   这边用 `net` 在端口 **0** 上 bind ⇒ 交给操作系统挑一个空闲端口
 *   ⇒ 效果等价（且不会撞上正在被扫的端口）。
 */
export function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', (err) => {
      reject(new Error(`No available port found: ${err instanceof Error ? err.message : String(err)}`));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('No available port found'));
      });
    });
  });
}

/** ⭐ `createServer` 的局部引入（避免顶层 import 与测试打桩冲突）。 */
function createServer(): import('net').Server {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('net').createServer();
}

/**
 * `detect_agent` —— 某个命令**能不能被找到**。
 *
 * ⭐ Rust 侧：先 `which <cmd>`（Windows 用 `where`）⇒ 找不到再扫常见安装路径
 *   （`~/.npm-global/bin`、`~/.local/bin`、`/usr/local/bin`、`/usr/bin`、
 *   macOS 的 `/opt/homebrew/bin`、以及 nvm 的各版本目录）。
 */
export function detectAgent(args: Record<string, unknown>): boolean {
  const command = String(args.command ?? '');
  if (command.length === 0) return false;

  // ① which / where
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const r = spawnSync(whichCmd, [command], { stdio: 'ignore' });
    if (r.status === 0) return true;
  } catch {
    /* 忽略：走下面的兜底扫描 */
  }

  // ② 常见安装路径
  const home = homedir();
  const candidates = [
    join(home, '.npm-global', 'bin', command),
    join(home, '.local', 'bin', command),
  ];
  if (process.platform !== 'win32') {
    candidates.push(`/usr/local/bin/${command}`, `/usr/bin/${command}`);
  }
  if (process.platform === 'darwin') {
    candidates.push(`/opt/homebrew/bin/${command}`);
  }
  // nvm：~/.nvm/versions/node/v*/bin/<cmd>
  const nvmDir = process.env.NVM_DIR ?? join(home, '.nvm');
  const nvmVersions = join(nvmDir, 'versions', 'node');
  try {
    const { readdirSync } = require('fs') as typeof import('fs');
    for (const v of readdirSync(nvmVersions)) {
      candidates.push(join(nvmVersions, v, 'bin', command));
    }
  } catch {
    /* 没有 nvm ⇒ 忽略 */
  }
  for (const p of candidates) {
    try {
      if (existsSync(p)) return true;
    } catch {
      /* 忽略 */
    }
  }
  return false;
}

/**
 * `ping_local_service` —— TCP 探活（2 秒超时）。
 *
 * ⭐ Rust 侧解析 `host:port`（去协议前缀）⇒ 连不上就返回 `false`；
 *   URL 格式不对 ⇒ **报错**（不是 false）。
 */
export function pingLocalService(args: Record<string, unknown>): Promise<boolean> {
  const raw = String(args.url ?? '').trim();
  const withoutScheme = raw.replace(/^https?:\/\//, '');
  const parts = withoutScheme.split(':');
  if (parts.length !== 2) {
    return Promise.reject(new Error(`Invalid URL format: ${raw}`));
  }
  const host = parts[0];
  const port = Number(parts[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.reject(new Error(`Invalid port in URL: ${raw}`));
  }
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
