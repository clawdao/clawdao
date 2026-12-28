/**
 * 沙箱的 HTTP 端点 —— plan 076 W2（供 CLI / doctor / 前端调用）。
 *
 * ⭐ **状态码分工**（与命令注册表一致）：
 *   - 200 ⇒ 成功
 *   - 400 ⇒ 参数错
 *   - 501 ⇒ 功能**还没实现**（不是设计如此）
 *   - 503 ⇒ **环境不满足**（Docker 不可用 / 镜像没构建）⇒ 这不是错，是「先装 Docker」
 */

import type { Context, Next } from 'hono';
// ⭐ v1.0.35 —— 鉴权中间件的**契约类型**（真值在 auth.ts）。
import type { AuthMiddleware } from '../auth';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_SANDBOX_CONFIG,
  SANDBOX_DOCKERFILE,
  buildSandboxImageBuildArgs,
  readSandboxConfig,
  type SandboxConfig,
} from '../sandbox/config';
import {
  containerRunning,
  dockerAvailable,
  execInSandbox,
  imageExists,
  sandboxStatus,
} from '../sandbox';

export function registerSandboxRoutes(
  app: { get: Function; post: Function },
  auth: AuthMiddleware,
): void {
  /** GET /api/sandbox/status —— 沙箱状态 + 人话建议。 */
  app.get('/api/sandbox/status', auth, (c: Context) => {
    const status = sandboxStatus(readSandboxConfig());
    return c.json(status);
  });

  /** POST /api/sandbox/image/build —— 构建沙箱镜像（首次用沙箱前跑一次）。 */
  app.post('/api/sandbox/image/build', auth, async (c: Context) => {
    const cfg = readSandboxConfig();
    if (!dockerAvailable()) {
      return c.json(
        {
          error:
            'Docker 不可用 ⇒ 无法构建沙箱镜像。请安装 Docker Desktop 后重试。',
          dockerAvailable: false,
        },
        503,
      );
    }
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-sandbox-build-'));
    try {
      writeFileSync(join(dir, 'Dockerfile'), SANDBOX_DOCKERFILE, 'utf-8');
      // ⭐ 整体超时给到 40 分钟：沙箱镜像要 `apt-get install` 一堆包，
      //   而容器内的网络可能很慢（实测本机 apt 官方源只有 ~8.5 kB/s，
      //   `apt-get update` 就要 20+ 分钟）⇒ 短超时会把「慢」误报成「失败」。
      // ⭐⭐⭐ apt 源可配置（CN 网络下官方源极慢 ⇒ 镜像构建要 20+ 分钟）
      //   ⭐ argv 构造**只有一份**（`buildSandboxImageBuildArgs`）⇒ 与 CLI 不会漂移。
      const args = buildSandboxImageBuildArgs(cfg, dir);
      const r = spawnSync('docker', args, {
        encoding: 'utf8',
        timeout: 40 * 60 * 1000,
      });
      if (r.status !== 0) {
        return c.json(
          { error: `构建失败：${(r.stderr || r.stdout || '').trim().slice(-800)}` },
          500,
        );
      }
      return c.json({ ok: true, image: cfg.image });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** POST /api/sandbox/exec —— 在沙箱里跑一条命令。 */
  app.post('/api/sandbox/exec', auth, async (c: Context) => {
    // ⭐⭐⭐ **必须用 `c.req.json()`**（读请求体），**不能**用 `c.json()`
    //   —— Hono 里 `c.json()` 是**响应构造器**（返回 `Response`），**不是 Promise**
    //   ⇒ 原写法 `await c.json().catch(() => ({}))` ⇒ `c.json().catch is not a function`
    //   ⇒ **TypeError ⇒ 500 ⇒ 这条端点从来没通过 HTTP 跑过**。
    //
    // ⭐ 为什么一直没被发现：
    //   隔离性验收走的是**直接调 `execInSandbox()`**（里层）⇒ 全绿
    //   ⇒ 而**产品真实路径**（CLI → HTTP → 网关）从没被端到端跑过
    //   ⇒ **验的是里层，漏的是外层**。
    //   ⇒ 正确范式见 `launcher.ts`：`await c.req.json().catch(() => null)`。
    const body = (await c
      .req.json<{ command?: string | string[]; cwd?: string }>()
      .catch(() => null)) ?? {};
    const cfg = readSandboxConfig();

    const command = Array.isArray(body.command)
      ? body.command
      : typeof body.command === 'string'
        ? ['bash', '-lc', body.command]
        : null;
    if (!command || !body.cwd) {
      return c.json({ error: 'command 与 cwd 都是必填' }, 400);
    }

    const result = execInSandbox({ command, cwd: body.cwd }, cfg);
    if (result.stderr && result.code === null) {
      // code === null ⇒ 环境问题（沙箱起不来），不是命令失败。
      return c.json({ error: result.stderr, ranIn: result.ranIn }, 503);
    }
    return c.json(result);
  });

  /** POST /api/sandbox/container/ensure —— 确认常驻容器在跑。 */
  app.post('/api/sandbox/container/ensure', auth, (c: Context) => {
    const cfg = readSandboxConfig();
    const status = sandboxStatus(cfg);
    if (!status.dockerAvailable) {
      return c.json({ error: 'Docker 不可用', ...status }, 503);
    }
    if (!status.imageExists) {
      return c.json({ error: `镜像 ${cfg.image} 不存在，先构建`, ...status }, 503);
    }
    return c.json({ ok: true, ...status, containerRunning: containerRunning(cfg) });
  });
}

export { DEFAULT_SANDBOX_CONFIG, SANDBOX_DOCKERFILE };
export type { SandboxConfig };
