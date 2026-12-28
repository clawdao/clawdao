/**
 * plan 076 W3 —— **项目运行时族**（5 条）+ **端点族**（3 条）的守卫。
 *
 * ⭐ 重点断言那些「写错了不会报错、只会静默失效」的地方：
 *   ① shell 注入校验：`;` / 换行 / 反引号 / `$(` 必须被拒（照搬 Rust）
 *   ② `project_stop` 对**未运行**的项目是**幂等成功**（前端依赖这一点）
 *   ③ `project_status` 未运行时返回 **null**（不是 stopped 对象）
 *   ④ `classifyEndpoint` 的 5 个分支（逐字照搬 Rust `snapshot.rs` 的单测）
 *   ⑤ `endpoints_clean_orphan` 对**空闲端口**是幂等成功
 *   ⑥ `endpoints_probe` 对非法端口号必须报错（不能默默探 0 号端口）
 */

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';

import {
  projectStart,
  projectStop,
  projectStatus,
  projectListRunning,
  validateNoInjection,
  __resetProjectRuntimeForTests,
} from '../commands/project-runtime';
import { buildPortConflictMessage, isPathInside } from '../project-port-conflict';
import {
  endpointsProbe,
  endpointsCleanOrphan,
  classifyEndpoint,
} from '../commands/endpoints';
import { getProcessExePath, isOwnPath, isPortListening } from '../port-probe';
import { isProcessAlive, killProcessGroup } from '../process-group';
import {
  readProjectRecord,
  writeProjectRecord,
} from '../project-runtime-registry';

const tmpDirs: string[] = [];

// ⭐ 台账必须落在临时目录 —— 绝不能碰用户真实的 appDataDir。
const ledgerDataDir = mkdtempSync(join(tmpdir(), 'clawdao-ledger-'));
tmpDirs.push(ledgerDataDir);
process.env.CLAWDAO_APP_DATA_DIR = ledgerDataDir;

function makeProjectDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  __resetProjectRuntimeForTests();
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
  // afterEach 会清空 tmpDirs ⇒ 每次都补回台账目录（下一条用例还要用）。
  tmpDirs.push(ledgerDataDir);
});

describe('shell 注入校验（照搬 Rust validate_no_injection）', () => {
  test('⭐ 分号 ⇒ 拒绝', () => {
    expect(validateNoInjection('bun run dev; rm -rf /')).toContain('forbidden shell character');
  });

  test('⭐ 换行 ⇒ 拒绝', () => {
    expect(validateNoInjection('bun run dev\nwhoami')).toContain('forbidden shell character');
  });

  test('⭐ 反引号 ⇒ 拒绝', () => {
    expect(validateNoInjection('echo `whoami`')).toContain('forbidden shell character');
  });

  test('⭐ 命令替换 $( ) ⇒ 拒绝', () => {
    expect(validateNoInjection('echo $(whoami)')).toContain('forbidden shell substitution');
  });

  test('合法命令（含 && 与管道）⇒ 放行（与 Rust 一致）', () => {
    expect(validateNoInjection('bun run dev && bun run build')).toBeNull();
    expect(validateNoInjection('bun run dev | tee log.txt')).toBeNull();
  });
});

describe('project 族 —— 启动', () => {
  test('⭐ 注入命令 ⇒ 报错且**不启动**', async () => {
    const dir = makeProjectDir();
    await expect(
      projectStart({ projectPath: dir, command: 'sleep 5; echo bad', declaredPorts: [] }),
    ).rejects.toThrow(/禁止的 shell 语法/);
    expect(projectListRunning()).toHaveLength(0);
  });

  test('目录不存在 ⇒ 报错', async () => {
    await expect(
      projectStart({ projectPath: '/definitely/not/here', command: 'sleep 1', declaredPorts: [] }),
    ).rejects.toThrow(/项目目录不存在/);
  });

  test('⭐ 启动后：status 有值、list_running 有一条', async () => {
    const dir = makeProjectDir();
    const dto = await projectStart({ projectPath: dir, command: 'sleep 30', declaredPorts: [] });
    expect(dto.path).toBe(dir);
    expect(['starting', 'running']).toContain(dto.state);
    expect(dto.startedAt).toBeTruthy();

    const st = projectStatus({ projectPath: dir });
    expect(st).not.toBeNull();
    expect(st!.path).toBe(dir);

    expect(projectListRunning().length).toBe(1);
  }, 15000);

  test('⭐ 已运行时再 start ⇒ 幂等（回现状，不重复起）', async () => {
    const dir = makeProjectDir();
    const a = await projectStart({ projectPath: dir, command: 'sleep 30', declaredPorts: [] });
    const b = await projectStart({ projectPath: dir, command: 'sleep 30', declaredPorts: [] });
    expect(b.pid).toBe(a.pid);
    expect(projectListRunning().length).toBe(1);
  }, 15000);
});

describe('project 族 —— 停止 / 状态', () => {
  test('⭐ stop 未运行的项目 ⇒ **幂等成功**（不是报错）', () => {
    const dir = makeProjectDir();
    const dto = projectStop({ projectPath: dir });
    expect(dto.state).toBe('stopped');
    expect(dto.pid).toBeNull();
  });

  test('⭐ status 未运行 ⇒ 返回 **null**（不是 stopped 对象）', () => {
    const dir = makeProjectDir();
    expect(projectStatus({ projectPath: dir })).toBeNull();
  });

  test('start ⇒ stop ⇒ 从登记表移除', async () => {
    const dir = makeProjectDir();
    await projectStart({ projectPath: dir, command: 'sleep 30', declaredPorts: [] });
    expect(projectListRunning().length).toBe(1);
    projectStop({ projectPath: dir });
    expect(projectListRunning()).toHaveLength(0);
    expect(projectStatus({ projectPath: dir })).toBeNull();
  }, 15000);
});

describe('classifyEndpoint（逐字照搬 Rust snapshot.rs 的 5 条单测）', () => {
  test('在听 + pid 一致 ⇒ running', () => {
    expect(classifyEndpoint(true, true, 42, 42)).toBe('running');
  });

  test('⭐ 在听 + pid 不一致 ⇒ conflict（「端口被占用」）', () => {
    expect(classifyEndpoint(true, false, 42, 9)).toBe('conflict');
    expect(classifyEndpoint(true, true, 42, 9)).toBe('conflict');
  });

  test('在听但没记 pid ⇒ running（adopt 路径）', () => {
    expect(classifyEndpoint(true, true, null, 9)).toBe('running');
    expect(classifyEndpoint(true, true, 42, null)).toBe('running');
  });

  test('进程活着但没监听 ⇒ starting', () => {
    expect(classifyEndpoint(false, true, 42, null)).toBe('starting');
  });

  test('进程死了也没监听 ⇒ stopped', () => {
    expect(classifyEndpoint(false, false, 42, null)).toBe('stopped');
  });
});

describe('endpoints 族', () => {
  test('⭐ probe 非法端口号 ⇒ 报错（不能默默探 0 号端口）', async () => {
    await expect(endpointsProbe({ port: 0 })).rejects.toThrow(/端口号非法/);
    await expect(endpointsProbe({ port: 99999 })).rejects.toThrow(/端口号非法/);
    await expect(endpointsProbe({ port: 'abc' })).rejects.toThrow(/端口号非法/);
  });

  test('probe 合法端口 ⇒ 返回完整形状', async () => {
    const r = await endpointsProbe({ port: 5291 });
    expect(r.port).toBe(5291);
    expect(typeof r.listening).toBe('boolean');
    expect(typeof r.owned).toBe('boolean');
  });

  test('⭐ clean_orphan 空闲端口 ⇒ 幂等成功', async () => {
    // 找一个确定没人听的端口
    const r = await endpointsCleanOrphan({ port: 59999 });
    expect(r).toMatch(/已空闲|已被/);
  });

  test('clean_orphan 非法端口号 ⇒ 报错', async () => {
    await expect(endpointsCleanOrphan({ port: -1 })).rejects.toThrow(/端口号非法/);
  });
});

/* ------------------------------------------------------------ 端口预检（2026-12-07） */

/** 找一个当前没人听的端口。 */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** 在 `cwd` 里起一个 detached 的监听进程（模拟「占用端口的进程」），返回 pid。 */
function spawnListener(cwd: string, port: number): number {
  const script = join(cwd, 'listener.mjs');
  writeFileSync(
    script,
    `import { createServer } from 'node:net';\ncreateServer().listen(${port}, '127.0.0.1');\nsetInterval(() => {}, 1000);\n`,
    'utf8',
  );
  const child = spawn(process.execPath, [script], { cwd, detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid ?? -1;
}

async function waitPortListening(port: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortListening(port)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`端口 ${port} 迟迟没有监听`);
}

describe('isPathInside / buildPortConflictMessage（纯函数）', () => {
  test('⭐ 目录内 / 相等 / 同名前缀（不算）', () => {
    expect(isPathInside('/a/b', '/a/b')).toBe(true);
    expect(isPathInside('/a/b/c', '/a/b')).toBe(true);
    // ⚠️ 前缀相同但不是子目录 —— 少了分隔符这一判就会误判
    expect(isPathInside('/a/bc', '/a/b')).toBe(false);
    expect(isPathInside('/a', '/a/b')).toBe(false);
  });

  test('⭐ 两类冲突文案分开说，且明说「不会替你结束它」', () => {
    const foreign = buildPortConflictMessage(['8787（被 node 占用）'], []);
    expect(foreign).toContain('已被其它程序占用');
    expect(foreign).not.toContain('本项目目录下');

    const inProject = buildPortConflictMessage([], ['8787（node，pid 1，工作目录在本项目内）']);
    expect(inProject).toContain('被本项目目录下的进程占用');
    expect(inProject).toContain('ClawDao 不会替你结束它');
    expect(inProject).not.toContain('已被其它程序占用');
  });
});

describe('project_start 端口预检（2026-12-07 真 bug 的回归点）', () => {
  test('⭐ 端口被**外人**占 ⇒ 报错且**不启动**', async () => {
    const dir = makeProjectDir();
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(
        projectStart({
          projectPath: dir,
          command: 'sleep 30',
          declaredPort: port,
          declaredPorts: [],
        }),
      ).rejects.toThrow(/已被其它程序占用/);
      expect(projectListRunning()).toHaveLength(0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 20000);

  test('⭐ 端口被**本项目目录下**的进程占 ⇒ 说清是谁，且**绝不杀它**', async () => {
    const dir = makeProjectDir();
    const port = await freePort();
    const pid = spawnListener(dir, port);
    try {
      await waitPortListening(port);
      // 前提：占用者跑的是**用户自己的运行时**（不是 ClawDao 自带的）
      expect(isOwnPath(getProcessExePath(pid) ?? '')).toBe(false);

      await expect(
        projectStart({
          projectPath: dir,
          command: 'sleep 30',
          declaredPort: port,
          declaredPorts: [],
        }),
      ).rejects.toThrow(/被本项目目录下的进程占用/);

      // ⭐ 用户的进程必须还活着 —— 我们只认台账，不认 cwd
      expect(isProcessAlive(pid)).toBe(true);
      expect(projectListRunning()).toHaveLength(0);
    } finally {
      killProcessGroup(pid);
    }
  }, 30000);

  test('⭐⭐ 台账里的**自家孤儿**占着端口 ⇒ 回收后正常启动（旧实现会硬报「其它程序占用」）', async () => {
    const dir = makeProjectDir();
    const port = await freePort();
    const orphanPid = spawnListener(dir, port);
    await waitPortListening(port);
    writeProjectRecord({
      projectPath: dir,
      pid: orphanPid,
      port,
      startedAt: new Date().toISOString(),
      exePath: getProcessExePath(orphanPid),
    });

    const dto = await projectStart({
      projectPath: dir,
      command: 'sleep 30',
      declaredPort: port,
      declaredPorts: [],
    });

    expect(['starting', 'running']).toContain(dto.state);
    expect(isProcessAlive(orphanPid)).toBe(false); // 孤儿被回收
    // 新进程写了台账（跨重启能认领）
    const rec = readProjectRecord(dir);
    expect(rec).not.toBeNull();
    expect(rec!.pid).toBe(dto.pid ?? -1);
  }, 30000);

  test('空闲端口 ⇒ 正常启动（回归：预检不该误伤）', async () => {
    const dir = makeProjectDir();
    const port = await freePort();
    const dto = await projectStart({
      projectPath: dir,
      command: 'sleep 30',
      declaredPort: port,
      declaredPorts: [],
    });
    expect(['starting', 'running']).toContain(dto.state);
  }, 20000);
});
