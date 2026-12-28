/**
 * 其余 CLI 子命令 —— plan 076 W5。
 *
 * `onboard` / `config` / `session` / `mcp` / `skill` / `project` / `employee` / `sandbox`
 *
 * ⭐ 全部走**同一套 `/api/*`**（与前端一致）⇒ CLI 不维护第二份业务逻辑。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { GatewayClient } from '../http';
import { installDaemon } from '../daemon';
import { configFile, dataHome } from '../paths';
import { PROD_GATEWAY_PORT } from '../../shared/gateway-ports';

/* ---------------------------------------------------------------- onboard */

/**
 * 首次安装引导：初始化 `~/.clawdao`、检测依赖、生成配置。
 *
 * ⭐ **不做**「装 Docker / 装模型」这类重活 —— 只做**能自动做且出错要人管**的。
 */
export async function onboard(
  opts: { json?: boolean; installDaemon?: boolean } = {},
): Promise<number> {
  const steps: Array<{ name: string; ok: boolean; detail: string }> = [];

  // ① 配置目录
  const cfgDir = configFile().replace(/config\.json$/, '');
  steps.push({ name: '初始化配置目录', ok: existsSync(cfgDir), detail: cfgDir });

  // ② 数据目录
  const data = dataHome();
  steps.push({ name: '初始化数据目录', ok: existsSync(data), detail: data });

  // ③ 默认配置
  const cfg = configFile();
  if (!existsSync(cfg)) {
    writeFileSync(
      cfg,
      JSON.stringify(
        {
          gateway: { port: PROD_GATEWAY_PORT, host: '127.0.0.1' },
          sandbox: { mode: 'off' },
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
      'utf-8',
    );
    steps.push({ name: '生成默认配置', ok: true, detail: cfg });
  } else {
    steps.push({ name: '默认配置已存在', ok: true, detail: cfg });
  }

  // ④ Docker（沙箱）—— 只检测，不装
  const dockerOk = detectDocker();
  steps.push({
    name: 'Docker（沙箱）',
    ok: dockerOk,
    detail: dockerOk ? '可用' : '不可用 —— 沙箱会保持 off（不静默降级，doctor 会给出提示）',
  });

  // ⑤ 开机自启（**只在用户显式要求时**装）—— plan 076 W5。
  //   ⭐ 默认**不装**：开机自启是「改用户机器」的动作 ⇒ 必须显式要求。
  //   ⭐ 与桌面端的 `tauri-plugin-autostart` **不是同一套**（那个拉起 Tauri 壳，
  //     这个拉起 gateway）⇒ 两者标签不同、互不覆盖；但端口相同 ⇒ 由 daemon 模块提示冲突。
  if (opts.installDaemon) {
    const r = installDaemon();
    steps.push({
      name: '注册开机自启',
      ok: r.code === 0,
      detail: r.code === 0 ? r.message.split('\n')[0] : r.message.split('\n')[0],
    });
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: steps.every((s) => s.ok), steps }, null, 2));
  } else {
    console.log('ClawDao 初始化');
    console.log('==============');
    for (const s of steps) {
      console.log(`${s.ok ? '✅' : '⚠️ '} ${s.name}：${s.detail}`);
    }
    console.log('');
    console.log('下一步：clawdao gateway start');
  }
  return 0;
}

function detectDocker(): boolean {
  try {
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const r = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      encoding: 'utf8',
      timeout: 8000,
    });
    return r.status === 0 && !!(r.stdout ?? '').trim();
  } catch {
    return false;
  }
}

/* ----------------------------------------------------------------- config */

type ConfigValue = unknown;

export async function configCommand(
  verb: string | undefined,
  args: string[],
  opts: { json?: boolean } = {},
): Promise<number> {
  const file = configFile();
  const read = (): Record<string, unknown> => {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const write = (obj: Record<string, unknown>): void => {
    writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  };

  switch (verb) {
    case 'path':
      console.log(file);
      return 0;
    case 'list': {
      const obj = read();
      if (opts.json) console.log(JSON.stringify(obj, null, 2));
      else console.log(JSON.stringify(obj, null, 2));
      return 0;
    }
    case 'get': {
      const key = args[0];
      if (!key) {
        console.error('用法：clawdao config get <key>');
        return 64;
      }
      const value = key.split('.').reduce<ConfigValue>(
        (acc, part) =>
          acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined,
        read(),
      );
      console.log(typeof value === 'string' ? value : JSON.stringify(value));
      return 0;
    }
    case 'set': {
      const key = args[0];
      const raw = args[1];
      if (!key || raw === undefined) {
        console.error('用法：clawdao config set <key> <value>');
        return 64;
      }
      const obj = read();
      const parts = key.split('.');
      let cursor = obj;
      for (const part of parts.slice(0, -1)) {
        if (!cursor[part] || typeof cursor[part] !== 'object') cursor[part] = {};
        cursor = cursor[part] as Record<string, unknown>;
      }
      cursor[parts[parts.length - 1]] = parseValue(raw);
      write(obj);
      console.log(`✅ ${key} = ${JSON.stringify(cursor[parts[parts.length - 1]])}`);
      return 0;
    }
    default:
      console.error('用法：clawdao config <get|set|list|path>');
      return 64;
  }
}

function parseValue(raw: string): ConfigValue {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/* ------------------------------------------------------- session / mcp … */

export async function sessionCommand(verb: string | undefined, args: string[]): Promise<number> {
  const client = new GatewayClient();
  switch (verb) {
    case 'list': {
      const sessions = await client.get<unknown[]>('/api/sessions');
      console.log(JSON.stringify(sessions, null, 2));
      return 0;
    }
    case 'show': {
      const key = args[0];
      if (!key) {
        console.error('用法：clawdao session show <sessionKey>');
        return 64;
      }
      const entries = await client.get<unknown[]>(
        `/api/sessions/${encodeURIComponent(key)}/entries`,
      );
      console.log(JSON.stringify(entries, null, 2));
      return 0;
    }
    case 'rm': {
      const key = args[0];
      if (!key) {
        console.error('用法：clawdao session rm <sessionKey>');
        return 64;
      }
      await client.request(`/api/sessions/${encodeURIComponent(key)}`, { method: 'DELETE' });
      console.log(`✅ 已删除 ${key}`);
      return 0;
    }
    // v1.0.32 / plan 070 W1 —— 会话布局迁移（**本地操作，不走网关**）。
    //
    // ⚠️ 默认 **dry-run**：迁移会动用户真机上的会话文件 ⇒ 先看映射表再决定。
    // ⚠️ 目录取 **CLI 侧** 的 `~/.clawdao/sessions`（桌面端那份在 `~/ClawDao/sessions`，
    //    两套目录并存 —— 桌面端那份请用 sidecar 的迁移入口，见 plan 070 §5.2）。
    case 'migrate': {
      const dryRun = !args.includes('--apply');
      const sessionDir = join(dataHome(), 'sessions');
      const { applySessionMigration, formatMigrationReport } = await import(
        '../../server/session-migrate'
      );
      const report = applySessionMigration(sessionDir, { dryRun });
      console.log(formatMigrationReport(report));
      if (dryRun) {
        console.log(
          '\n💡 这是预览。确认无误后执行：clawdao session migrate --apply\n' +
            '（迁移是 copy → verify → delete：自检不过则源文件保留，可重跑）',
        );
      } else if (report.failed > 0) {
        console.error(`\n✗ ${report.failed} 个会话迁移失败（源文件保留，可重跑）`);
        return 1;
      }
      return 0;
    }
    default:
      console.error('用法：clawdao session <list|show|rm|migrate>');
      return 64;
  }
}

export async function skillCommand(verb: string | undefined, args: string[]): Promise<number> {
  const client = new GatewayClient();
  switch (verb) {
    case 'list': {
      const result = await client.get<unknown>('/api/user-skills');
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'show': {
      const id = args[0];
      if (!id) {
        console.error('用法：clawdao skill show <id>');
        return 64;
      }
      const result = await client.get<unknown>(`/api/user-skills/${encodeURIComponent(id)}`);
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    default:
      console.error('用法：clawdao skill <list|show>');
      return 64;
  }
}

export async function projectCommand(verb: string | undefined, args: string[]): Promise<number> {
  const client = new GatewayClient();
  switch (verb) {
    case 'list': {
      const result = await client.get<unknown>('/api/projects/list');
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'run': {
      const dir = args[0];
      if (!dir) {
        console.error('用法：clawdao project run <dir>');
        return 64;
      }
      const result = await client.post('/api/projects/run', { projectDir: dir });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'stop': {
      const pid = Number(args[0]);
      if (!Number.isFinite(pid)) {
        console.error('用法：clawdao project stop <pid>');
        return 64;
      }
      const result = await client.post('/api/projects/stop', { pid });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    default:
      console.error('用法：clawdao project <list|run|stop>');
      return 64;
  }
}

export async function employeeCommand(verb: string | undefined, args: string[]): Promise<number> {
  const client = new GatewayClient();
  switch (verb) {
    case 'list': {
      const result = await client.get<unknown>('/api/employees');
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'show': {
      const id = args[0];
      if (!id) {
        console.error('用法：clawdao employee show <id>');
        return 64;
      }
      const result = await client.get<unknown>(
        `/api/employee/${encodeURIComponent(id)}/tools`,
      );
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    default:
      console.error('用法：clawdao employee <list|show>');
      return 64;
  }
}


/**
 * ⭐ 本地构建沙箱镜像（不经网关 ⇒ 没有 HTTP 请求超时）。
 *
 * ⭐ 与网关侧 `/api/sandbox/image/build` 用**同一份** Dockerfile 与镜像名
 * （都从 `src/server/sandbox/config.ts` 取）⇒ 不会漂移。
 */
async function buildSandboxImageLocally(): Promise<number> {
  const { SANDBOX_DOCKERFILE, buildSandboxImageBuildArgs, readSandboxConfig } = await import(
    '../../server/sandbox/config'
  );
  const cfg = readSandboxConfig();
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-sandbox-build-'));
  try {
    writeFileSync(join(dir, 'Dockerfile'), SANDBOX_DOCKERFILE, 'utf-8');
    console.log(`🔨 开始构建沙箱镜像 ${cfg.image}（要联网 apt-get install，慢的话要等…）`);
    // ⭐ 40 分钟上限（与网关侧一致）⇒ 慢网络下够用
    // ⭐⭐⭐ **apt 源可配置**（CN 网络下官方源实测 8.5 kB/s ⇒ 索引要 21 分钟；
    //   同一台机器实测 mirrors.aliyun.com 约 0.5 MB/s ⇒ 快一个量级）：
    //   `CLAWDAO_SANDBOX_DEBIAN_MIRROR=http://mirrors.aliyun.com` 即可换源。
    //   ⭐ argv 构造**只有一份**（`buildSandboxImageBuildArgs`）⇒ CLI 与网关不会漂移。
    const args = buildSandboxImageBuildArgs(cfg, dir);
    const mirror = (process.env.CLAWDAO_SANDBOX_DEBIAN_MIRROR ?? '').trim();
    if (mirror) {
      console.log(`🌐 apt 源：${mirror}`);
      // ⭐⭐ **https 源在沙箱镜像里必然失败**（2026-10-22 实测）：
      //   `debian:bookworm-slim` 里**没有系统证书**（ca-certificates 正是要装的
      //   第一个包 ⇒ 鸡生蛋）⇒ https 源证书校验失败 ⇒ apt 拿不到索引
      //   ⇒ 而 apt-get update 在索引全失败时**仍返回 0** ⇒ 报错会出现在
      //   「install 找不到包」那一步，离根因很远。
      //   ⇒ 提前提醒，别让用户自己撞。
      if (mirror.startsWith('https://')) {
        console.warn(
          '⚠️ 建议改成 http:// —— 沙箱基础镜像里没有系统证书，https 源会证书校验失败。' +
            '（仓库完整性仍由 apt 的 GPG 签名保证。）',
        );
      }
    }
    const r = spawnSync('docker', args, {
      // ⭐⭐ **stdio: 'inherit'** ⇒ docker 的进度**直接流到终端**
      //   （2026-10-22 实测：原来用 `encoding: 'utf8'` 捕获 ⇒ 20 分钟构建期间
      //   **一个字都不输出** ⇒ 用户以为卡死 ⇒ 只能干等）。
      //   代价：拿不到 stderr 文本 ⇒ 失败时靠 docker 自己打印的错误 + 退出码。
      stdio: 'inherit',
      timeout: 40 * 60 * 1000,
    });
    if (r.status !== 0) {
      console.error(`❌ 构建失败（docker 退出码 ${r.status}）—— 详见上方 docker 输出。`);
      if (r.error) console.error(`   （${r.error.message}）`);
      return 1;
    }
    console.log(`✅ 沙箱镜像构建完成：${cfg.image}`);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function sandboxCommand(verb: string | undefined, args: string[]): Promise<number> {
  const client = new GatewayClient();
  switch (verb) {
    case 'status': {
      const result = await client.get<unknown>('/api/sandbox/status');
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'exec': {
      const cmd = args.join(' ');
      if (!cmd) {
        console.error('用法：clawdao sandbox exec [--cwd <dir>] <command…>');
        return 64;
      }
      // ⭐⭐⭐ **必须带 `cwd`**（2026-10-22 实测）：路由要求 `command` 与 `cwd`
      //   都是必填（`cwd` 决定容器里的工作目录 ⇒ 沙箱只挂工作区根 ⇒
      //   项目必须在工作区内才可见）⇒ 而 CLI 之前**压根没传** ⇒
      //   就算 HTTP 通了也会 400 ⇒ **这条命令从来没成功过**。
      //   ⇒ 默认取**当前工作目录**；也允许 `--cwd <dir>` 显式指定。
      const cwdIdx = args.indexOf('--cwd');
      let cwd = process.cwd();
      let rest = args;
      if (cwdIdx >= 0) {
        cwd = args[cwdIdx + 1] ?? cwd;
        rest = [...args.slice(0, cwdIdx), ...args.slice(cwdIdx + 2)];
      }
      const command = rest.join(' ');
      if (!command) {
        console.error('用法：clawdao sandbox exec [--cwd <dir>] <command…>');
        return 64;
      }
      const result = await client.post('/api/sandbox/exec', { command, cwd });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case 'image': {
      const sub = args[0];
      // ⭐⭐⭐ 路径修正（2026-10-22 实测）：网关的真实路由是
      //   **`/api/sandbox/image/build`**（`src/server/routes/sandbox.ts:42`），
      //   而这里写的是 `/api/sandbox/image/rebuild` ⇒ **404 ⇒ 命令从来用不了**
      //   ⇒ 沙箱镜像**无法通过 CLI 构建**（doctor 里给的提示同样指向这个坏命令）。
      if (sub === 'build' || sub === 'rebuild') {
        // ⭐⭐⭐ **本地构建**（2026-10-22 实测修正）：
        //   走网关的 `/api/sandbox/image/build` 是**同步** `spawnSync`（最长 40 分钟），
        //   ⇒ 撞上网关的请求超时 ⇒ 请求被掐 ⇒ CLI 收到 `TimeoutError`
        //   ⇒ **慢网络下这个端点根本不可能成功**。
        //   ⇒ CLI 直接在本机 `docker build`（无 HTTP 中间层 ⇒ 没有超时），
        //   Dockerfile 与镜像名都从包里取（同一份定义 ⇒ 不会漂移）。
        return await buildSandboxImageLocally();
      }
      console.error('用法：clawdao sandbox image build');
      return 64;
    }
    default:
      console.error('用法：clawdao sandbox <status|exec|image>');
      return 64;
  }
}
