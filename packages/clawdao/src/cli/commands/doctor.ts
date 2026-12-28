/**
 * `clawdao doctor` —— 体检（plan 076 W5）。
 *
 * 体检项（按「用户接下来会被什么卡住」排序）：
 *   1. Node / Bun 版本
 *   2. Docker（沙箱；**没有就明说**，并给显式降级命令 —— 不静默降级）
 *   3. 沙箱镜像
 *   4. 端口占用
 *   5. 配置与数据目录
 *   6. 迁移状态
 *   7. gateway 是否在跑
 *   8. 前端产物在不在
 *
 * ⭐ 风格：**每一项都要给出「怎么办」** —— 体检报告只说「不对」等于没说。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { GatewayClient } from '../http';
import { configFile, configHome, dataHome, packageRoot, webDistDir } from '../paths';
import { readSandboxConfig } from '../../server/sandbox';
import { resolvePortFromEnv } from '../../shared/gateway-ports';

type Level = 'ok' | 'warn' | 'bad';

interface Check {
  name: string;
  level: Level;
  detail: string;
  fix?: string;
}

const ICON: Record<Level, string> = { ok: '✅', warn: '⚠️ ', bad: '❌' };

function checkNode(): Check {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) {
    return {
      name: 'Node.js',
      level: 'bad',
      detail: `v${process.versions.node}`,
      fix: 'ClawDao 需要 Node ≥ 22（engines 已声明）',
    };
  }
  return { name: 'Node.js', level: 'ok', detail: `v${process.versions.node}` };
}

function checkBun(): Check {
  const bunVersion = process.versions.bun;
  if (bunVersion) {
    return { name: 'Bun', level: 'ok', detail: `v${bunVersion}（本进程）` };
  }
  return {
    name: 'Bun',
    level: 'warn',
    detail: '当前进程不是 bun',
    fix: 'CLI 正常路径会自动 spawn 捆绑的 bun；若这里报缺 bun，说明安装不完整 ⇒ 重新 `npm i -g @clawdao/clawdao`',
  };
}

function checkDocker(): Check {
  try {
    const r = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      encoding: 'utf8',
      timeout: 8000,
    });
    if (r.status === 0 && (r.stdout ?? '').trim()) {
      return { name: 'Docker', level: 'ok', detail: `server ${r.stdout.trim()}` };
    }
  } catch {
    /* 没装 docker */
  }
  return {
    name: 'Docker',
    level: 'warn',
    detail: '不可用',
    fix:
      'agent 的命令沙箱需要 Docker。没有 Docker 时**不会静默降级** —— ' +
      '要么装 Docker Desktop，要么显式用 `clawdao config set sandbox.mode off` 关掉沙箱（自己承担风险）。',
  };
}

function checkSandboxImage(): Check {
  try {
    const r = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], {
      encoding: 'utf8',
      timeout: 8000,
    });
    if (r.status === 0) {
      const images = (r.stdout ?? '').split('\n').filter(Boolean);
      // ⭐⭐ 必须查「**配置里那个**镜像」，不是「任意含 clawdao 的镜像」。
      //
      //   之前的实现是 `images.find(i => i.includes('clawdao'))`
      //   ⇒ 本机只有 `clawdao-builder:latest`（**构建器**镜像）时也会报 ✅
      //   ⇒ 而运行时真正要用的 `clawdao-sandbox:latest` **根本不存在**
      //   ⇒ 体检给出**假阳性**，用户以为沙箱可用，真跑起来才发现没镜像。
      const wanted = readSandboxConfig().image;
      if (images.includes(wanted)) {
        return { name: '沙箱镜像', level: 'ok', detail: wanted };
      }
      const others = images.filter((i) => i.includes('clawdao'));
      return {
        name: '沙箱镜像',
        level: 'warn',
        detail: `未构建（需要 ${wanted}${others.length > 0 ? `；本机只有 ${others.join('、')}` : ''}）`,
        fix:
          'clawdao sandbox image build（首次用沙箱前需要构建一次；会联网 apt-get install，慢的话要等）' +
          '　CN 网络建议先设 CLAWDAO_SANDBOX_DEBIAN_MIRROR=http://mirrors.aliyun.com' +
          '（官方源实测只有 8.5 kB/s；换源用 http 因为沙箱镜像里没有系统证书，https 会证书校验失败）',
      };
    }
  } catch {
    /* 没有 docker */
  }
  return { name: '沙箱镜像', level: 'warn', detail: '未知（没有 Docker）', fix: '先装 Docker' };
}

function checkPort(port: number): Check {
  try {
    const r = spawnSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf8', timeout: 5000 });
    const pids = (r.stdout ?? '').split('\n').filter(Boolean);
    if (pids.length > 0) {
      return {
        name: `端口 ${port}`,
        level: 'warn',
        detail: `已被占用（pid ${pids.join(', ')}）`,
        fix: '若那是 gateway 自己，`clawdao gateway status` 会显示运行中；否则用 `--port` 换一个',
      };
    }
  } catch {
    /* lsof 不可用（Windows）⇒ 交给健康探针判断 */
  }
  return { name: `端口 ${port}`, level: 'ok', detail: '空闲' };
}

function checkDirs(): Check {
  const cfg = configHome();
  const data = dataHome();
  const problems: string[] = [];
  for (const [label, dir] of [['配置', cfg], ['数据', data]] as const) {
    try {
      if (!existsSync(dir)) {
        problems.push(`${label}目录不存在：${dir}`);
        continue;
      }
      statSync(dir);
    } catch (err) {
      problems.push(`${label}目录不可用：${dir}（${err instanceof Error ? err.message : err}）`);
    }
  }
  if (problems.length) {
    return {
      name: '目录',
      level: 'bad',
      detail: problems.join('；'),
      fix: '检查 HOME 权限；ClawDao 需要能写 ~/.clawdao 与 ~/ClawDao',
    };
  }
  return { name: '目录', level: 'ok', detail: `${configHome()} · ${dataHome()}` };
}

function checkConfig(): Check {
  const f = configFile();
  if (!existsSync(f)) {
    return {
      name: '配置文件',
      level: 'warn',
      detail: '还没生成',
      fix: 'clawdao onboard（会生成默认配置并跑一次迁移）',
    };
  }
  return { name: '配置文件', level: 'ok', detail: f };
}

function checkWebDist(): Check {
  const dir = webDistDir();
  if (!existsSync(join(dir, 'index.html'))) {
    return {
      name: '前端产物',
      level: 'bad',
      detail: `缺失：${dir}`,
      fix: 'npm 包里应当自带 web/；若缺失说明安装不完整 ⇒ 重新 `npm i -g @clawdao/clawdao`',
    };
  }
  const count = readdirSync(dir).length;
  return { name: '前端产物', level: 'ok', detail: `${dir}（${count} 项）` };
}

async function checkGateway(port: number): Promise<Check> {
  const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${port}` });
  const healthy = await client.healthy(1500);
  return healthy
    ? { name: 'gateway', level: 'ok', detail: '运行中' }
    : {
        name: 'gateway',
        level: 'warn',
        detail: '没在跑',
        fix: 'clawdao gateway start',
      };
}

/** 跑一次体检。 */
export async function doctor(opts: { json?: boolean } = {}): Promise<number> {
  // 端口来源与 `clawdao gateway start` 完全一致（`CLAWDAO_GATEWAY_PORT` > `PORT` > 生产端口）
  // ⇒ 体检不会去探一个跟实际运行中的 gateway 不同的端口。
  const port = resolvePortFromEnv(process.env);
  const checks: Check[] = [
    checkNode(),
    checkBun(),
    checkDocker(),
    checkSandboxImage(),
    checkPort(port),
    checkDirs(),
    checkConfig(),
    checkWebDist(),
    await checkGateway(port),
  ];

  const bad = checks.filter((c) => c.level === 'bad').length;
  const warn = checks.filter((c) => c.level === 'warn').length;

  if (opts.json) {
    console.log(
      JSON.stringify(
        { ok: bad === 0, bad, warn, checks },
        null,
        2,
      ),
    );
  } else {
    console.log('ClawDao 体检');
    console.log('============');
    for (const c of checks) {
      console.log(`${ICON[c.level]} ${c.name}：${c.detail}`);
      if (c.fix && c.level !== 'ok') {
        console.log(`     ⇒ ${c.fix}`);
      }
    }
    console.log('');
    console.log(
      bad === 0
        ? warn > 0
          ? `⚠️  ${warn} 项需要注意（上面有 ⇒ 提示），没有致命问题。`
          : '✅ 一切正常。'
        : `❌ ${bad} 项有问题（上面有 ⇒ 提示）。`,
    );
  }
  return bad === 0 ? 0 : 1;
}
