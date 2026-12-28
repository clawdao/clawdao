/**
 * CLI 的路径与运行时事实 —— plan 076 W5。
 *
 * ⭐ 全部集中在这里 ⇒ CLI 与 gateway 读的是**同一套**路径，
 * 不会出现「CLI 写 ~/.clawdao、gateway 读 ~/ClawDao」这种对不上的坑。
 */

import { existsSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import { resolvePackageRoot } from '../package-info';

/** 系统配置根（`~/.clawdao`）—— 凭据、令牌、日志、运行时。 */
export function configHome(): string {
  const dir = join(homedir(), '.clawdao');
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      /* 目录已存在或无权限 —— 后续操作会各自报错 */
    }
  }
  return dir;
}

/** 用户数据根（`~/ClawDao`）—— 项目、会话、产物。 */
export function dataHome(): string {
  const dir = join(homedir(), 'ClawDao');
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* 同上 */
    }
  }
  return dir;
}

/** 网关 pid 文件（`clawdao gateway start --daemon` 用）。 */
export function gatewayPidFile(): string {
  return join(configHome(), 'gateway.pid');
}

/** 网关日志文件。 */
export function gatewayLogFile(): string {
  return join(configHome(), 'logs', 'gateway.log');
}

/** 鉴权令牌文件（与 sidecar 的 `auth.ts` **同一份**）。 */
export function tokenFile(): string {
  return join(configHome(), 'agent-server.token');
}

/** CLI 配置文件（`~/.clawdao/config.json`）。 */
export function configFile(): string {
  return join(configHome(), 'config.json');
}

/**
 * 解析本包自身的根目录（`packages/clawdao/` 或 npm 安装目录）。
 *
 * ⭐ 走 `src/package-info.ts` 的**唯一实现**（按 `manifest.json` marker 向上找）
 * —— 与 server 侧同一份 ⇒ CLI 与 gateway 不会「一个找得到、一个找不到」。
 */
export function packageRoot(): string {
  return resolvePackageRoot();
}

/** 包根下的前端产物目录（`web/`）。 */
export function webDistDir(): string {
  return join(packageRoot(), 'web');
}
