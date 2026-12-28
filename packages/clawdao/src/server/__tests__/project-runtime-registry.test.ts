/**
 * `project-runtime-registry.ts` 的守卫 —— 项目进程台账。
 *
 * ⭐ 钉的是「只杀自己写进台账的 pid」这条安全边界，以及跨重启的认领能力
 *   （2026-12-07 实测：没有台账时，上次留下的孤儿会被判成「其它程序占用」）。
 */

import { describe, expect, test, afterAll } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';

// ⭐ 台账必须落在临时目录，绝不能碰用户真实的 appDataDir。
const dataDir = mkdtempSync(join(tmpdir(), 'clawdao-projreg-'));
process.env.CLAWDAO_APP_DATA_DIR = dataDir;

import {
  projectRegistryDir,
  readProjectRecord,
  readProjectRecords,
  reapProjectRecords,
  reapProjectRecordsAndWait,
  removeProjectRecord,
  writeProjectRecord,
} from '../project-runtime-registry';
import { getProcessExePath } from '../port-probe';
import { isProcessAlive, killProcessGroup } from '../process-group';

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function rec(projectPath: string, pid: number) {
  return {
    projectPath,
    pid,
    port: null,
    startedAt: new Date().toISOString(),
    // 真实 pid 记真实 exe；假 pid（已死 / 不存在）记 null
    exePath: isProcessAlive(pid) ? getProcessExePath(pid) : null,
  };
}

function spawnDetachedSleep(): number {
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid ?? -1;
}

describe('台账读写', () => {
  test('⭐ 写 ⇒ 读 ⇒ 删 往返；文件名不把路径当目录用', () => {
    const p = '/Users/me/proj with space/and:colon';
    writeProjectRecord(rec(p, 4242));
    expect(readProjectRecord(p)?.pid).toBe(4242);

    const names = readdirSync(projectRegistryDir());
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{32}\.json$/);

    removeProjectRecord(p);
    expect(readProjectRecord(p)).toBeNull();
  });

  test('⭐ 不同项目路径互不覆盖（哈希文件名）', () => {
    writeProjectRecord(rec('/a', 1));
    writeProjectRecord(rec('/b', 2));
    expect(readProjectRecord('/a')?.pid).toBe(1);
    expect(readProjectRecord('/b')?.pid).toBe(2);
    expect(readProjectRecords()).toHaveLength(2);
    removeProjectRecord('/a');
    removeProjectRecord('/b');
  });

  test('没写过 / 坏文件 ⇒ null，且坏文件被顺手清掉', () => {
    expect(readProjectRecord('/never/written')).toBeNull();

    writeFileSync(join(projectRegistryDir(), 'broken.json'), '{not json', 'utf8');
    expect(readProjectRecords()).toHaveLength(0);
    expect(readdirSync(projectRegistryDir())).not.toContain('broken.json');
  });
});

describe('回收（reap）', () => {
  test('⭐ 台账里 pid 还活着 ⇒ 杀掉并返回；只杀台账里的', async () => {
    const pid = spawnDetachedSleep();
    writeProjectRecord(rec('/proj/alive', pid));

    const reaped = await reapProjectRecordsAndWait('/proj/alive');
    expect(reaped).toHaveLength(1);
    expect(reaped[0].pid).toBe(pid);
    expect(isProcessAlive(pid)).toBe(false);
    expect(readProjectRecord('/proj/alive')).toBeNull();
  }, 10000);

  test('⭐ 台账里 pid 已经死了 ⇒ 不算回收，但记录照样清掉', () => {
    writeProjectRecord(rec('/proj/dead', 2 ** 30));
    const reaped = reapProjectRecords('/proj/dead');
    expect(reaped).toHaveLength(0);
    expect(readProjectRecord('/proj/dead')).toBeNull();
  });

  test('不带参数 ⇒ 回收全部（同步版只投递信号 ⇒ 要用 AndWait 才等得到它死）', async () => {
    const pid = spawnDetachedSleep();
    writeProjectRecord(rec('/proj/all-1', pid));
    writeProjectRecord(rec('/proj/all-2', 2 ** 30));

    const reaped = await reapProjectRecordsAndWait();
    expect(reaped.map((r) => r.projectPath)).toEqual(['/proj/all-1']);
    expect(readProjectRecords()).toHaveLength(0);
    expect(isProcessAlive(pid)).toBe(false);
  }, 10000);

  test('⭐⭐ pid 被别的程序复用了 ⇒ **绝不杀**（第二道证据）', () => {
    // 一个活着的进程，但它的 cwd 不在记录的项目里、exe 也和记录的不一样
    // ⇒ 证不出「它还是我们那个」⇒ 宁可留着也不误杀。
    const pid = spawnDetachedSleep();
    writeProjectRecord({
      projectPath: '/some/other/project',
      pid,
      port: null,
      startedAt: new Date().toISOString(),
      exePath: '/definitely/not/the/recorded/exe',
    });

    const reaped = reapProjectRecords('/some/other/project');
    expect(reaped).toHaveLength(0);
    expect(isProcessAlive(pid)).toBe(true); // ⭐ 别人的进程必须还活着
    expect(readProjectRecord('/some/other/project')).toBeNull(); // 台账照样清掉

    killProcessGroup(pid);
  }, 10000);
});
