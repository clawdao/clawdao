#!/usr/bin/env node
/**
 * 把前端构建产物拷进 npm 包（`packages/clawdao/web/`）。
 *
 * ## 为什么需要这一步
 *
 * 目标形态是「`npm i -g @clawdao/clawdao` → `clawdao gateway start` → 浏览器打开即用」。
 * ⇒ gateway 必须**自带**前端静态资源（`packages/clawdao/web/`），
 * 否则用户装完只有一个空壳 gateway。
 *
 * ⭐ **不采用**「运行时从 `apps/desktop/dist` 读」的做法 ——
 *   那要求 npm 包里还带着源码树（反向依赖 + 包体积爆炸）。
 *
 * 用法：node scripts/copy-web-dist.mjs [--from <dir>] [--to <dir>]
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const FROM = resolve(arg('--from', join(ROOT, 'packages', 'web', 'dist')));
const TO = resolve(arg('--to', join(ROOT, 'packages', 'clawdao', 'web')));

/**
 * 官方 MCP 清单（前端数据源）—— 跟着 sidecar 一起发布。
 *
 * ## 为什么必须单独拷一份
 *
 * `packages/clawdao/src/server/extensions/clawdao-mcp-bridge.ts` 的
 * `loadMcpRegistry()` 要读官方清单才能在**会话启动时**把官方 MCP 拉起来。
 * 而桌面包里的 sidecar 跑在 `…/embedded/agent-server/` 下，
 * **没有** `packages/web/src/data/mcpRegistry.json` 这条相对路径
 * ⇒ 不拷的话，安装包里的 sidecar 读不到任何官方条目
 *   （以前只读得到用户自己那份 `~/ClawDao/mcpRegistry.json`）。
 *
 * 路径与 bridge 里的候选一致：`web/data/mcpRegistry.json`（相对 sidecar 包根）。
 */
const REGISTRY_SRC = resolve(arg('--registry', join(ROOT, 'packages', 'web', 'src', 'data', 'mcpRegistry.json')));
const REGISTRY_TO = resolve(join(TO, 'data', 'mcpRegistry.json'));

if (!existsSync(join(FROM, 'index.html'))) {
  console.error(
    `❌ 找不到前端产物：${FROM}\n` +
      `   先构建前端：yarn workspace @clawdao/web run build`,
  );
  process.exit(1);
}

if (existsSync(TO)) {
  rmSync(TO, { recursive: true, force: true });
}
cpSync(FROM, TO, { recursive: true });

if (existsSync(REGISTRY_SRC)) {
  mkdirSync(dirname(REGISTRY_TO), { recursive: true });
  cpSync(REGISTRY_SRC, REGISTRY_TO);
  console.log(`✅ 官方 MCP 清单已拷入 npm 包：${REGISTRY_TO}`);
} else {
  console.warn(
    `⚠️ 找不到官方 MCP 清单：${REGISTRY_SRC}\n` +
      `   sidecar 将读不到官方 MCP 条目（只有用户自己的 ~/ClawDao/mcpRegistry.json）。`,
  );
}

console.log(`✅ 前端产物已拷入 npm 包：${TO}`);
console.log(`   （源：${FROM}）`);
