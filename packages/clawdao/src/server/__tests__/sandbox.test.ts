/**
 * plan 076 W2 —— 容器沙箱的**安全属性守卫**。
 *
 * ⭐ 这份测试断言的是「**我们到底允许了什么**」，而不是「能不能跑通」。
 *   它**不需要 Docker** ⇒ CI 上永远能跑。
 *
 * 依据：plan 076 W2.1 的 flag 清单（对标 vendored openclaw 的 docker exec 硬化）。
 */

import { describe, expect, test } from 'bun:test';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildDockerExecArgv,
  buildDockerRunArgv,
  projectInWorkspace,
  readSandboxConfig,
  realpathOrResolve,
  DOCKER_EXEC_SUPPORTED_FLAGS,
  DEFAULT_SANDBOX_CONFIG,
  SANDBOX_DOCKERFILE,
} from '../sandbox/config';

const cfg = { ...DEFAULT_SANDBOX_CONFIG, mode: 'docker' as const };

/** 取 argv 里 `--flag` 后面那个值。 */
function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

describe('沙箱 exec 的 argv —— ⭐ 只允许 docker exec 真正支持的 flag', () => {
  const argv = buildDockerExecArgv(
    { command: ['bash', '-lc', 'ls -la'], cwd: '/projects/demo' },
    cfg,
    { uid: 1000, gid: 1000 },
  );

  test('① ⭐⭐ exec 的 argv 里**没有**任何 docker exec 不认识的 flag', () => {
    // ⭐ 这条断言是 2026-10-21 实跑抓 bug 之后补的：
    //   `--cap-drop` / `--memory` / `--read-only` / `-v` 都是 **`docker run`** 的 flag，
    //   `docker exec` 一律 `unknown flag` ⇒ 命令根本执行不了（实测 exit 125）。
    //   ⇒ exec 的 flag 必须**全部**落在 DOCKER_EXEC_SUPPORTED_FLAGS 里。
    // ⭐ 只看**容器名之前**的部分 —— 容器名之后是命令本身
    //   （`bash -lc '...'` 里的 `-lc` 是命令的参数，不是 docker 的 flag）。
    const beforeContainer = argv.slice(0, argv.indexOf(cfg.container));
    const flags = beforeContainer.filter((a) => a.startsWith('-'));
    for (const f of flags) {
      expect(
        DOCKER_EXEC_SUPPORTED_FLAGS.has(f),
        `docker exec 不支持 ${f}（硬化 flag 应该放在 docker run 那一步）`,
      ).toBe(true);
    }
  });

  test('② 以非 root 运行', () => {
    expect(flag(argv, '--user')).toBe('1000:1000');
  });

  test('③ 工作目录 = 项目目录', () => {
    expect(flag(argv, '--workdir')).toBe('/projects/demo');
  });

  test('④ 容器名在命令之前（argv 结构对）', () => {
    const idx = argv.indexOf(cfg.container);
    expect(idx).toBeGreaterThan(0);
    expect(argv.slice(idx + 1)).toEqual(['bash', '-lc', 'ls -la']);
  });

  test('⑤ ⭐ 切项目不新建容器 —— 只换 workdir', () => {
    const other = buildDockerExecArgv(
      { command: ['bash', '-lc', 'pwd'], cwd: '/projects/other' },
      cfg,
    );
    expect(other).toContain(cfg.container);
    expect(flag(other, '--workdir')).toBe('/projects/other');
    // 容器名**没变** ⇒ 没有新建容器
    expect(other.filter((a) => a === cfg.container)).toHaveLength(1);
  });

  test('⑥ 命令为空 / cwd 为空 ⇒ 直接报错（不构造出危险的 argv）', () => {
    expect(() => buildDockerExecArgv({ command: [], cwd: '/x' }, cfg)).toThrow();
    expect(() => buildDockerExecArgv({ command: ['ls'], cwd: '' }, cfg)).toThrow();
  });
});

describe('沙箱容器（docker run）的 argv', () => {
  const argv = buildDockerRunArgv(cfg, { uid: 501, gid: 20, workdir: '/projects/demo' });

  test('① 后台常驻 + 固定名字', () => {
    expect(argv).toContain('-d');
    expect(flag(argv, '--name')).toBe(cfg.container);
  });

  test('② 同样的能力/资源/网络硬化', () => {
    expect(flag(argv, '--cap-drop')).toBe('ALL');
    expect(flag(argv, '--memory')).toBe(String(cfg.memoryBytes));
    expect(flag(argv, '--memory-swap')).toBe(String(cfg.memoryBytes));
    expect(flag(argv, '--pids-limit')).toBe(String(cfg.pidsLimit));
    expect(flag(argv, '--network')).not.toBe('host');
    expect(flag(argv, '--user')).toBe('501:20');
    expect(argv).toContain('no-new-privileges:true');
  });

  test('③ 容器常驻靠 sleep infinity（不是跑完就退）', () => {
    expect(argv.slice(-2)).toEqual(['sleep', 'infinity']);
  });

  test('④ ⭐ 只挂**工作区根**（容器的挂载创建后固定 ⇒ 切项目只能换 workdir）', () => {
    const mounts = argv.filter((a) => a.endsWith(':rw'));
    expect(mounts).toHaveLength(1);
    expect(mounts[0]).toBe('/projects/demo:/projects/demo:rw');
  });

  test('⑤ 只读根文件系统 ⇒ 根**真的**只读 + /tmp 有 tmpfs 可写', () => {
    // ⭐⭐⭐ 2026-10-22 真机验收抓到：`buildDockerRunArgv` 之前**只**加了
    //   `--tmpfs /tmp`（"只读根下让 /tmp 可写"的配套），**从没加 `--read-only`**
    //   ⇒ 根文件系统其实可写（docker inspect: ReadonlyRootfs=false）。
    //   ⇒ 而且**看不出来**：容器以非 root 跑 ⇒ 写 /etc/passwd 一样
    //   "Permission denied" ⇒ 只读与权限不足症状一样、根因不同。
    // ⇒ 这条断言必须直接盯 `--read-only` 这个 flag 本身。
    expect(argv).toContain('--read-only');
    expect(flag(argv, '--tmpfs')).toContain('/tmp');
  });

  test('⑥ ⭐ 关掉只读 ⇒ 不带 --read-only（否则「配置说关、实际还开着」）', () => {
    const off = buildDockerRunArgv(
      { ...cfg, readOnlyRootfs: false },
      { uid: 501, gid: 20, workdir: '/projects/demo' },
    );
    expect(off).not.toContain('--read-only');
    expect(off).not.toContain('--tmpfs');
  });
});

describe('工作区判定 —— 容器只看得见工作区内的项目', () => {
  test('① 工作区内的项目 ⇒ 在', () => {
    expect(projectInWorkspace('/projects/demo', { ...cfg, workspaceRoot: '/projects' })).toBe(true);
  });

  test('② 工作区外的项目 ⇒ 不在（并且不能被前缀误判）', () => {
    expect(projectInWorkspace('/other/demo', { ...cfg, workspaceRoot: '/projects' })).toBe(false);
    // ⭐ 字符串前缀会把 `/projects-evil` 误判成在 `/projects` 内
    expect(projectInWorkspace('/projects-evil/demo', { ...cfg, workspaceRoot: '/projects' })).toBe(false);
  });

  test('③ ⭐⭐ 符号链接路径也算「在工作区内」（macOS 的 /tmp ⇒ /private/tmp）', () => {
    // ⭐⭐ 2026-10-22 端到端实测抓到的真缺陷：
    //   macOS 上 `/tmp` 是 `/private/tmp` 的符号链接
    //   ⇒ `process.cwd()` 返回**解析后**的 `/private/tmp/...`
    //   ⇒ 而 `CLAWDAO_SANDBOX_WORKSPACE=/tmp/...` 是**未解析**的
    //   ⇒ 字符串不等 ⇒ 工作区判定失败 ⇒ **沙箱在 macOS 上对 /tmp 下的项目完全不可用**
    //   ⇒ 而错误信息写得很像「你项目放错地方了」⇒ 极具误导性。
    const link = join(tmpdir(), 'clawdao-sandbox-link-probe');
    const real = join(link, 'real');
    mkdirSync(real, { recursive: true });
    try {
      symlinkSync(real, link, 'dir');
    } catch {
      // 环境不允许建符号链接 ⇒ 跳过（但下面的断言仍会跑）
    }
    const root = link;
    // 经符号链接进去的路径 ⇒ 判定必须仍然是「在」
    expect(projectInWorkspace(join(link, 'real'), { ...cfg, workspaceRoot: root })).toBe(true);
    // 解析后的路径 ⇒ 也必须判定为「在」（**这才是真实场景**）
    expect(projectInWorkspace(realpathSync(real), { ...cfg, workspaceRoot: root })).toBe(true);
  });
});

describe('⭐⭐⭐ 挂载源与 workdir 必须是**同一个 realpath**（否则容器里路径不存在）', () => {
  const cfg = {
    ...DEFAULT_SANDBOX_CONFIG,
    workspaceRoot: join(tmpdir(), 'clawdao-sandbox-mount-probe'),
  };

  test('① docker run 的挂载源是 realpath 后的工作区根', () => {
    const argv = buildDockerRunArgv(cfg, { uid: 501, gid: 20 });
    const bind = argv.find((a) => a.endsWith(':rw')) ?? '';
    const [src, dst] = bind.split(':');
    expect(src).toBe(dst);
    // ⭐ 源与目标必须是**同一个** realpath 形式
    expect(src).toBe(realpathOrResolve(cfg.workspaceRoot));
  });

  test('② exec 的 --workdir 也是 realpath 后的（与挂载点对得上）', () => {
    const dir = join(cfg.workspaceRoot, 'proj');
    const argv = buildDockerExecArgv({ command: ['ls'], cwd: dir }, cfg, { uid: 501, gid: 20 });
    const wd = argv[argv.indexOf('--workdir') + 1];
    expect(wd).toBe(realpathOrResolve(dir));
  });
});

describe('沙箱配置 —— 默认关、且不静默降级', () => {
  test('① 默认 mode = off', () => {
    expect(readSandboxConfig({}).mode).toBe('off');
    expect(DEFAULT_SANDBOX_CONFIG.mode).toBe('off');
  });

  test('② 只有显式写 docker 才开沙箱', () => {
    expect(readSandboxConfig({ CLAWDAO_SANDBOX: 'docker' }).mode).toBe('docker');
    // 任何别的值都当 off（不猜）
    expect(readSandboxConfig({ CLAWDAO_SANDBOX: 'yes' }).mode).toBe('off');
    expect(readSandboxConfig({ CLAWDAO_SANDBOX: '1' }).mode).toBe('off');
  });

  test('③ 网络模式只认 none/bridge/host', () => {
    expect(readSandboxConfig({ CLAWDAO_SANDBOX_NETWORK: 'none' }).network).toBe('none');
    expect(readSandboxConfig({ CLAWDAO_SANDBOX_NETWORK: 'bogus' }).network).toBe('bridge');
  });
});

describe('沙箱镜像定义', () => {
  test('① 基线是 debian bookworm-slim（不是 alpine：musl 会让 Node/Python 预编译二进制跑不起来）', () => {
    const fromLine = SANDBOX_DOCKERFILE.split('\n').find((l) => l.startsWith('FROM '));
    expect(fromLine).toBe('FROM debian:bookworm-slim');
    // 只看 FROM 行 —— 注释里提到 alpine 是为了解释「为什么不用它」。
    expect(fromLine).not.toContain('alpine');
  });

  test('② 装了 agent 常用的那一小撮', () => {
    for (const pkg of ['ca-certificates', 'curl', 'git', 'python3', 'ripgrep', 'jq']) {
      expect(SANDBOX_DOCKERFILE).toContain(pkg);
    }
  });

  test('③ 用 tini 收尸（否则被 kill 的子进程会变僵尸）', () => {
    expect(SANDBOX_DOCKERFILE).toContain('tini');
  });
});
