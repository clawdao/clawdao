/**
 * plan 166 W1-2 —— **空间索引调度与变更监听**守卫。
 *
 * ## 它守的是四件事
 *
 * 1. **监听真的挂上、且真的能推动索引**（不是「代码写了但没生效」）；
 * 2. **防抖 + 单飞**：连续事件合并成一次扫描；扫描进行中再请求**不嵌套事务**；
 * 3. **失败不许拖垮任何东西**：根不存在 / 平台不支持 ⇒ 不抛、不重试刷屏；
 *    扫描抛错 ⇒ 监听还在（cron 兜底）；
 * 4. **没启动过就是 no-op**（测试里调 `space_set_root` 不许漏出监听句柄）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`），
 * 且 `afterEach` **必须** `stopSpaceIndexWatcher()` —— 否则监听句柄会把测试进程挂住。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan, spaceIndexStatus, __spaceIndexTestHooks } from '../commands/space-index';
import { listMemoryCrons } from '../memory-cron';
import {
  SPACE_WATCH_DEBOUNCE_MS,
  ensureSpaceWatcherOnCurrentRoot,
  restartSpaceIndexWatcher,
  spaceWatcherStatus,
  startSpaceIndexWatcher,
  stopSpaceIndexWatcher,
  triggerSpaceIndexScan,
} from '../space-watcher';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

/** 轮询直到条件成立（监听是异步的）；超时返回 false。 */
async function waitFor(
  cond: () => boolean,
  timeoutMs = SPACE_WATCH_DEBOUNCE_MS * 4 + 2500,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-watcher-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
  stopSpaceIndexWatcher(); // space_set_root 会异步重挂；测试自己显式控制
});

afterEach(() => {
  stopSpaceIndexWatcher();
  __spaceIndexTestHooks.onDuringScan = null;
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* ───────────────────────────── 监听 ───────────────────────────── */

describe('⭐ 监听真的在工作', () => {
  test('① 挂上后状态如实回报根；新建 / 修改 / 删除都会被索引追上', async () => {
    write('a.md', '初始内容');
    expect(startSpaceIndexWatcher()).toBe(true);
    expect(spaceWatcherStatus()).toMatchObject({ watching: true });

    // 新建
    write('b.md', '空间索引笔记');
    expect(await waitFor(() => spaceIndexStatus().fileCount === 2)).toBe(true);

    // 修改（内容变 ⇒ hash 变）
    write('a.md', '改过的内容');
    expect(await waitFor(() => {
      const row = _rowHash('a.md');
      return row !== null && row !== hashOf('初始内容');
    })).toBe(true);

    // 删除
    rmSync(join(root, 'b.md'));
    expect(await waitFor(() => spaceIndexStatus().fileCount === 1)).toBe(true);
  });

  test('② 连续事件被防抖合并成一次扫描', async () => {
    startSpaceIndexWatcher();
    const before = spaceWatcherStatus().scanCount;
    for (let i = 0; i < 6; i++) write(`n${i}.md`, `内容 ${i}`);
    expect(await waitFor(() => spaceIndexStatus().fileCount === 6)).toBe(true);
    const ran = spaceWatcherStatus().scanCount - before;
    // 6 次写入绝不该跑 6 次扫描；防抖窗口内合并（允许尾部再补一次）
    expect(ran).toBeGreaterThanOrEqual(1);
    expect(ran).toBeLessThanOrEqual(2);
  });

  test('③ 停掉之后不再扫描（不漏句柄、不偷偷干活）', async () => {
    startSpaceIndexWatcher();
    stopSpaceIndexWatcher();
    expect(spaceWatcherStatus().watching).toBe(false);
    const before = spaceWatcherStatus().scanCount;
    write('late.md', '停掉之后写的');
    await new Promise((r) => setTimeout(r, SPACE_WATCH_DEBOUNCE_MS * 2));
    expect(spaceWatcherStatus().scanCount).toBe(before);
    expect(spaceIndexStatus().fileCount).toBe(0);
  });

  test('④ 空间根不存在 ⇒ 不抛、不挂监听', () => {
    rmSync(root, { recursive: true, force: true });
    expect(startSpaceIndexWatcher()).toBe(false);
    expect(spaceWatcherStatus().watching).toBe(false);
  });

  test('⑤ 换空间根 ⇒ 监听重挂到新根', async () => {
    write('old.md', '老根');
    startSpaceIndexWatcher();
    expect(spaceWatcherStatus().root).toBe(root);

    const root2 = join(base, 'space2');
    mkdirSync(root2, { recursive: true });
    spaceSetRoot({ rootPath: root2 }); // 异步重挂
    expect(await waitFor(() => spaceWatcherStatus().root === root2)).toBe(true);

    writeFileSync(join(root2, 'new.md'), '新根内容', 'utf-8');
    expect(await waitFor(() => spaceIndexStatus().fileCount === 1)).toBe(true);
    expect(spaceIndexStatus().rootPath).toBe(root2);
  });

  test('⑥ ⭐ 没启动过 ⇒ 重挂 / cron 触发 / 自愈都是 no-op（不漏句柄）', async () => {
    // beforeEach 里调过 space_set_root（会异步尝试重挂）—— 必须什么都不会发生
    await new Promise((r) => setTimeout(r, 50));
    const before = spaceWatcherStatus().scanCount;
    expect(spaceWatcherStatus().watching).toBe(false);
    expect(restartSpaceIndexWatcher()).toBe(false);
    triggerSpaceIndexScan('test');
    ensureSpaceWatcherOnCurrentRoot();
    expect(spaceWatcherStatus().watching).toBe(false);
    // 一次扫描都不许发生（scanCount 是模块级累计 ⇒ 比前后差值）
    expect(spaceWatcherStatus().scanCount).toBe(before);
  });

  test('⑦ ⭐ boot 时根读不出来（DB 打不开）⇒ 之后 cron 仍能自愈', async () => {
    // beforeEach 里 space_set_root 的异步重挂先落地（此时 enabled=false ⇒ no-op）
    await new Promise((r) => setTimeout(r, 50));

    // 让 getMainDb() 抛错：app data dir 指向一个**文件** ⇒ mkdirSync(recursive) 失败
    const blocker = join(base, 'not-a-dir');
    writeFileSync(blocker, 'x', 'utf-8');
    process.env.CLAWDAO_APP_DATA_DIR = blocker;
    _resetMainDbForTests();

    expect(startSpaceIndexWatcher()).toBe(false);
    expect(spaceWatcherStatus().watching).toBe(false);

    // 根恢复可用之后：cron 的自愈必须真的把监听挂上（不是永久 no-op）
    process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
    _resetMainDbForTests();
    ensureSpaceWatcherOnCurrentRoot();
    expect(spaceWatcherStatus().watching).toBe(true);
    expect(spaceWatcherStatus().root).toBe(root);

    // cron 触发也真的干活（不是 no-op）
    write('healed.md', '自愈之后');
    const before = spaceWatcherStatus().scanCount;
    triggerSpaceIndexScan('test');
    expect(spaceWatcherStatus().scanCount).toBe(before + 1);
    expect(spaceIndexStatus().fileCount).toBe(1);
  });
});

/* ───────────────────────────── 单飞 ───────────────────────────── */

describe('⭐ 单飞（不许嵌套事务）', () => {
  test('① 扫描进行中再请求 ⇒ 不抛、如实回报 skippedBusy，且结束后补扫一次', async () => {
    write('a.md', '内容');
    let busyResult: ReturnType<typeof spaceIndexScan> | null = null;
    let fired = false;

    __spaceIndexTestHooks.onDuringScan = () => {
      if (fired) return;
      fired = true;
      // ⭐ 事务进行中再要一次扫描 —— 旧实现会 `BEGIN` 嵌套并抛错
      write('during.md', '扫描期间新建的');
      busyResult = spaceIndexScan();
    };

    const outer = spaceIndexScan();
    __spaceIndexTestHooks.onDuringScan = null;

    expect(fired).toBe(true);
    expect(busyResult?.skippedBusy).toBe(true);
    expect(outer.skippedBusy).toBeUndefined();
    // 补扫把「扫描期间新建的文件」也收进来了
    expect(spaceIndexStatus().fileCount).toBe(2);
  });

  test('② 顺序多次调用互不影响（无残留事务）', () => {
    write('a.md', '内容');
    expect(spaceIndexScan().indexed).toBe(1);
    expect(spaceIndexScan().indexed).toBe(0);
    expect(spaceIndexScan().unchanged).toBe(1);
  });
});

/* ───────────────────────────── 调度 ───────────────────────────── */

describe('⭐ cron 兜底', () => {
  test('① memory-cron 里登记了 space-index-refresh（每 10 分钟）', () => {
    const jobs = listMemoryCrons();
    const job = jobs.find((j) => j.name === 'space-index-refresh');
    expect(job).toBeDefined();
    expect(job!.schedule).toBe('*/10 * * * *');
  });
});

/* ───────────────────────────── 接线守卫 ───────────────────────────── */

describe('⭐ 接线守卫（剥注释后扫源码）', () => {
  const serverDir = join(import.meta.dir, '..');
  const watcherSrc = stripComments(readFileSync(join(serverDir, 'space-watcher.ts'), 'utf-8'));
  const cronSrc = stripComments(readFileSync(join(serverDir, 'memory-cron.ts'), 'utf-8'));
  const launcherSrc = stripComments(readFileSync(join(serverDir, 'launcher.ts'), 'utf-8'));
  const spaceSrc = stripComments(readFileSync(join(serverDir, 'commands', 'space.ts'), 'utf-8'));

  test('① boot 时真的挂了监听（不是只写了模块）', () => {
    expect(launcherSrc).toContain("await import('./space-watcher')");
    expect(launcherSrc).toContain('startSpaceIndexWatcher()');
  });

  test('② cron job 用动态 import（不把命令链拖进启动路径）', () => {
    expect(cronSrc).toContain("await import('./space-watcher')");
    expect(cronSrc).not.toMatch(/^import .*space-watcher/m);
  });

  test('③ space_set_root 用动态 import 重挂（静态 import 会成环）', () => {
    expect(spaceSrc).toContain("import('../space-watcher')");
    expect(spaceSrc).not.toMatch(/^import .*space-watcher/m);
  });

  test('④ 事件只当触发器：不按事件类型分支（created/modified/renamed/removed 一视同仁）', () => {
    expect(watcherSrc).toContain('spaceIndexScan()');
    expect(watcherSrc).not.toContain('eventType');
    expect(watcherSrc).not.toContain("'rename'");
  });

  test('⑤ 没启动过就是 no-op（enabled 闸门）', () => {
    expect(watcherSrc).toContain('if (!enabled) return false;');
    expect(watcherSrc).toContain('if (!enabled) return;');
  });
});

/* ───────────────────────────── 小工具 ───────────────────────────── */

function hashOf(content: string): string {
  // 与实现一致：sha256(内容) 的 hex
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  return createHash('sha256').update(content).digest('hex');
}

function _rowHash(filePath: string): string | null {
  const db = (require('../db') as typeof import('../db')).getMainDb();
  const row = db
    .prepare('SELECT content_hash FROM kb_file_index WHERE file_path = ?')
    .get(filePath) as { content_hash?: string } | undefined;
  return row?.content_hash ?? null;
}
