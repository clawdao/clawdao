#!/usr/bin/env node
/**
 * Cross-platform Pi HTTP Gateway stop script（**dev 形态**）。
 *
 * ⭐ 2026-10-23（用户实测）：dev 与生产**共用 5291** ⇒ 本脚本（以及
 *   `tauri dev` 的「端口被占 ⇒ 清掉占用者」）会把**本机正在跑的生产实例**
 *   一起杀掉 ⇒ 用户装好的生产版在开发时被干掉。
 *
 *   ⇒ 现在 dev 与 prod **端口分离**：生产 5291 / 开发 5292。
 *   ⇒ 本脚本**只杀开发端口**上的进程 ⇒ **不碰生产实例**。
 *
 *   端口值从 `packages/clawdao/manifest.json` 的 `ports.dev` 读
 *   （唯一数据源；与 Rust / TS 侧一致）。
 *
 * ⚠️ **不静默兜底**：manifest 读不到 / 没有 `ports.dev` ⇒ 直接抛错。
 *   兜一个「大概是 5292」的常量 ⇒ 哪天 manifest 挪了位置，脚本会**安静地
 *   打错端口**（甚至打死生产实例）—— 那比报错危险得多。
 *
 * Works on macOS, Linux, and Windows.
 */
import { execSync } from 'node:child_process';
import { platform } from 'node:os';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** manifest 的路径（packages/web/scripts → ../.. = packages/）。 */
const MANIFEST_PATH = resolve(__dirname, '../../clawdao/manifest.json');

/**
 * dev 形态的 gateway 端口（唯一数据源 = manifest 的 `ports.dev`）。
 *
 * ⭐ 读不到就**抛错**（不猜、不兜底）—— 见文件头的说明。
 */
export function devGatewayPort() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8'));
  } catch (err) {
    throw new Error(
      `[gateway] 读不到 manifest（${MANIFEST_PATH}）：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const port = manifest?.ports?.dev;
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `[gateway] manifest 里没有合法的 ports.dev（读到 ${JSON.stringify(port)}）`,
    );
  }
  return port;
}

/** 杀掉占用该端口的进程（尽力而为，失败不抛）。 */
export function stopGateway(port) {
  try {
    if (platform() === 'win32') {
      try {
        const output = execSync(`netstat -ano | findstr :${port}`, {
          encoding: 'utf8',
          shell: true,
          windowsHide: true,
        });
        const lines = output.trim().split(/\r?\n/);
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && /^\d+$/.test(pid)) {
            try {
              execSync(`taskkill /F /PID ${pid}`, {
                stdio: 'ignore',
                shell: true,
                windowsHide: true,
              });
              console.log(`[gateway] Killed process ${pid} on port ${port}`);
            } catch {
              // ignore kill failures
            }
          }
        }
      } catch {
        // no process found or netstat failed
      }
    } else {
      // macOS / Linux
      try {
        const output = execSync(`lsof -ti :${port}`, { encoding: 'utf8' }).trim();
        const pids = output.split(/\r?\n/).filter(Boolean);
        for (const pid of pids) {
          if (/^\d+$/.test(pid)) {
            try {
              execSync(`kill -9 ${pid}`, { stdio: 'ignore' });
              console.log(`[gateway] Killed process ${pid} on port ${port}`);
            } catch {
              // ignore kill failures
            }
          }
        }
      } catch {
        // no process found
      }
    }
  } catch {
    // swallow any unexpected error
  }
}

// ⭐ 只有**被直接执行**时才真的杀进程 —— 被 `import` 时（守卫测试会 import
//   本模块来验证端口解析）**绝不能**误杀任何东西。
const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const port = devGatewayPort();
  stopGateway(port);
  console.log(`Agent服务（dev 形态，端口 ${port}）stopped`);
}
