/**
 * 容器沙箱的**执行层** —— plan 076 W2.1 / W2.2 / W2.7。
 *
 * ## 三条不可协商的语义
 *
 * 1. ⭐ **不静默降级**：模式是 `docker` 而 Docker 不可用 ⇒ **报错**，
 *    绝不悄悄改成本地执行（那等于「以为有沙箱，其实没有」）。
 * 2. ⭐ **整机一个常驻容器**：切项目 = 换 `--workdir` + 换 `-v` 挂载，
 *    **不新建容器**（plan W2.2）—— 容器启动开销大，且容器数爆炸很难排查。
 * 3. ⭐ **只挂当前项目目录**：容器里**看不见**宿主的其他路径
 *    （`~/.ssh`、其它项目、浏览器 profile……）。
 *
 * ## 与 W2.3~W2.5 的接线
 *
 * 本模块只提供「在沙箱里跑一条命令」的能力；
 * 把 Pi 的 `bash/read/write/edit`、MCP server、project 进程接过来，
 * 是调用方（`pi-runtime.ts` / `projectRunner.ts` / MCP 启动）的事。
 */

import { spawnSync } from 'node:child_process';

import {
  buildDockerExecArgv,
  buildDockerRunArgv,
  projectInWorkspace,
  readSandboxConfig,
  type SandboxConfig,
  type SandboxExecRequest,
} from './config';

/** Docker 是否可用。 */
export function dockerAvailable(): boolean {
  try {
    const r = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      encoding: 'utf8',
      timeout: 8000,
    });
    return r.status === 0 && !!(r.stdout ?? '').trim();
  } catch {
    return false;
  }
}

/** 常驻容器是否在跑。 */
export function containerRunning(cfg: SandboxConfig): boolean {
  try {
    const r = spawnSync(
      'docker',
      ['ps', '--filter', `name=^/${cfg.container}$`, '--format', '{{.Names}}'],
      { encoding: 'utf8', timeout: 8000 },
    );
    return r.status === 0 && (r.stdout ?? '').trim().includes(cfg.container);
  } catch {
    return false;
  }
}

/** 容器镜像是否已经构建。 */
export function imageExists(cfg: SandboxConfig): boolean {
  try {
    const r = spawnSync('docker', ['image', 'inspect', cfg.image], {
      encoding: 'utf8',
      timeout: 8000,
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/** 沙箱状态（给 `clawdao sandbox status` 与 doctor 用）。 */
export interface SandboxStatus {
  mode: SandboxConfig['mode'];
  dockerAvailable: boolean;
  containerRunning: boolean;
  imageExists: boolean;
  image: string;
  container: string;
  /** 人话结论 + 怎么办。 */
  advice?: string;
}

export function sandboxStatus(
  cfg: SandboxConfig = readSandboxConfig(),
): SandboxStatus {
  const docker = dockerAvailable();
  const running = docker ? containerRunning(cfg) : false;
  const image = docker ? imageExists(cfg) : false;
  const status: SandboxStatus = {
    mode: cfg.mode,
    dockerAvailable: docker,
    containerRunning: running,
    imageExists: image,
    image: cfg.image,
    container: cfg.container,
  };
  if (cfg.mode === 'off') {
    status.advice =
      '沙箱当前是 **off**（agent 的命令直接在宿主上跑）。' +
      '要开：clawdao config set sandbox.mode docker（需要 Docker）。';
  } else if (!docker) {
    status.advice =
      '沙箱模式是 **docker**，但这台机器上没有可用的 Docker ⇒ ' +
      'agent 的命令**会直接报错**（不静默降级）。' +
      '装 Docker Desktop，或显式关掉沙箱：clawdao config set sandbox.mode off';
  } else if (!image) {
    status.advice = `沙箱镜像 ${cfg.image} 还没构建 ⇒ clawdao sandbox image build`;
  } else if (!running) {
    status.advice = `沙箱容器 ${cfg.container} 没在跑 ⇒ 第一次执行时会自动拉起`;
  }
  return status;
}

/** 确保常驻容器在跑；不在就建一个。 */
export function ensureSandboxContainer(
  cfg: SandboxConfig = readSandboxConfig(),
): { ok: true } | { ok: false; error: string } {
  if (!dockerAvailable()) {
    return {
      ok: false,
      error:
        'Docker 不可用，但沙箱模式是 docker ⇒ **不静默降级**。' +
        '请安装 Docker Desktop，或显式执行 `clawdao config set sandbox.mode off`。',
    };
  }
  if (!imageExists(cfg)) {
    return {
      ok: false,
      error: `沙箱镜像 ${cfg.image} 不存在 ⇒ 先跑 \`clawdao sandbox image build\`。`,
    };
  }
  if (containerRunning(cfg)) return { ok: true };

  // 容器可能以「已停止」状态存在 ⇒ 先删再建（同名冲突会让 docker run 失败）。
  try {
    spawnSync('docker', ['rm', '-f', cfg.container], { encoding: 'utf8', timeout: 15000 });
  } catch {
    /* 不存在也没关系 */
  }

  const argv = buildDockerRunArgv(cfg, { workdir: cfg.workspaceRoot });
  const r = spawnSync('docker', argv, { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) {
    return {
      ok: false,
      error: `创建沙箱容器失败：${(r.stderr || r.stdout || '').trim().slice(-500)}`,
    };
  }
  return { ok: true };
}

/** 沙箱里执行一条命令的结果。 */
export interface SandboxExecResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  /** 执行位置：`docker` = 沙箱内；`local` = 宿主直跑（沙箱关闭时）。 */
  ranIn: 'docker' | 'local';
}

/**
 * 在沙箱里执行一条命令。
 *
 * @param req  执行请求
 * @param cfg  沙箱配置（缺省读环境变量）
 */
export function execInSandbox(
  req: SandboxExecRequest,
  cfg: SandboxConfig = readSandboxConfig(),
): SandboxExecResult {
  if (cfg.mode === 'off') {
    // ⭐ 沙箱显式关闭 ⇒ 宿主直跑。**这是用户的明确选择**，不是降级。
    const r = spawnSync(req.command[0], req.command.slice(1), {
      cwd: req.cwd,
      encoding: 'utf8',
      env: { ...process.env, ...(req.env ?? {}) },
      input: req.stdin,
      timeout: cfg.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    return {
      ok: r.status === 0,
      code: r.status,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      ranIn: 'local',
    };
  }

  // ── 沙箱模式 ────────────────────────────────────────────────────────
  // ⭐ 项目必须在**工作区根**之内 —— 容器只挂了它（容器的挂载创建后固定，
  //   `docker exec` 改不了；要「切项目不新建容器」，挂载点只能是公共父目录）。
  if (!projectInWorkspace(req.cwd, cfg)) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr:
        `项目不在工作区内，沙箱看不到它：${req.cwd}\n` +
        `沙箱只挂载工作区根：${cfg.workspaceRoot}\n` +
        `⇒ 要么把项目放进工作区，要么显式关掉沙箱（clawdao config set sandbox.mode off）。`,
      ranIn: 'docker',
    };
  }

  const ensured = ensureSandboxContainer(cfg);
  if (!ensured.ok) {
    // ⭐ **不静默降级** —— 明确报错。
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: ensured.error,
      ranIn: 'docker',
    };
  }

  const argv = buildDockerExecArgv(req, cfg);
  // ⭐⭐⭐ **TTY 模式下 stdin 必须「继承」而不是「管道」**（2026-10-22 实测）：
  //   `docker exec -t`（不给 `-i`）⇒ docker 自己分配 pts ⇒ **可以**用管道 stdin。
  //   但 `docker exec -t -i` ⇒ `the input device is not a TTY` ⇒ 必炸。
  //   ⇒ 交互式命令（要读用户输入、要行编辑）⇒ stdin 得是**真 TTY** ⇒
  //   ⇒ 只能 `stdio: 'inherit'`（`input` 与 `inherit` 互斥，不能同时给）。
  //   ⇒ 非 TTY 模式保持管道 + `input`（内容可控、可断言）。
  const wantsTty = req.tty === true;
  // ⭐⭐ **两个分支各自调用**（而不是把 options 条件展开）：
  //   条件展开会让 TS 选到「更宽」的 spawnSync 重载 ⇒ `r.stdout` 变成
  //   `string | Buffer` ⇒ 类型失真（TS2322）。
  if (wantsTty) {
    const r = spawnSync('docker', argv, {
      stdio: 'inherit',
      timeout: cfg.timeoutMs,
    });
    if (r.error) {
      return {
        ok: false,
        code: null,
        stdout: '',
        stderr: `docker exec 失败：${r.error.message}`,
        ranIn: 'docker',
      };
    }
    // ⭐ TTY 模式下 stdout/stderr 直接去了终端 ⇒ 这里拿不到 ⇒ 如实说明，别装作有内容
    return {
      ok: r.status === 0,
      code: r.status,
      stdout: '',
      stderr: '',
      ranIn: 'docker',
    };
  }
  const r = spawnSync('docker', argv, {
    encoding: 'utf8',
    input: req.stdin,
    timeout: cfg.timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: `docker exec 失败：${r.error.message}`,
      ranIn: 'docker',
    };
  }
  return {
    ok: r.status === 0,
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    ranIn: 'docker',
  };
}

/** 导出配置层（CLI / doctor 用）。 */
export { readSandboxConfig, DEFAULT_SANDBOX_CONFIG, SANDBOX_DOCKERFILE } from './config';
export type { SandboxConfig, SandboxMode } from './config';
