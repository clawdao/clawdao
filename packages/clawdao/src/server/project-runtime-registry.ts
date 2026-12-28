/**
 * `src/server/project-runtime-registry.ts` —— 用户项目进程的**台账**。
 *
 * ## 为什么需要它（2026-12-07 实测）
 *
 * 真机现象：点「启动」→ `project_start` 回 HTTP 400
 * 「端口 8787（被 node 占用）已被其它程序占用」。
 *
 * 取证：8787 的占用者是 `node tsx scripts/start.ts`，cwd = 该项目目录，
 * 命令与 `.clawdao/project.json` 的 `lifecycle.start` 逐字一致，父进程 `npm run start`
 * 的 ppid 已经是 **1**（父死了，被 launchd 收养）⇒ 它就是**上一次 ClawDao 启动留下的孤儿**。
 *
 * 为什么孤儿会留下来、且下次认不出来：
 *
 * 1. `projectStart` 用 `detached: true` 起进程 ⇒ **不随 sidecar 退出而死**；
 * 2. 进程表 `processes` 是**纯内存** ⇒ sidecar 重启后是空的 ⇒ 完全不知道上次还活着；
 * 3. `project-runtime.ts` **没有退出钩子**（对比 `commands/aigc.ts` 给本地模型服务装了）；
 * 4. 端口预检的「自家僵尸 ⇒ 回收」分支判据是 `isOwnProcess()`（**可执行文件路径**白名单）
 *    ⇒ 用户项目跑的是**用户自己的 node / python** ⇒ **永远不匹配**
 *    ⇒ 那一段对任何用户项目都**不可能命中**，孤儿被判成「外人」⇒ 硬报错。
 *
 * ⇒ 解决办法与 `aigc-runtime-registry.ts` **同款**（§10 单一机制，不新造概念）：
 *   把「谁在跑、跑在哪个端口」落盘 ⇒ 只杀**自己写进台账的 pid** ⇒ 天然不会误杀。
 *
 * ## ⭐ 为什么不靠「cwd 落在项目目录」当 kill 闸门
 *
 * cwd 只能证明「这个进程属于这个项目」，**不能**证明「它是 ClawDao 起的」
 * —— 用户完全可能自己在终端里 `npm run start`。杀掉它就是毁掉用户正在用的服务。
 * ⇒ cwd 只用于**分类与报错文案**（`project-runtime.ts`），kill 一律走台账。
 *
 * ## 落盘位置
 *
 * `<appDataDir>/projects-runtime/<sha256(projectPath)>.json`（一个项目一个文件）。
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoAppDataDir } from './paths';
import { getProcessCwd, getProcessExePath } from './port-probe';
import { isPathInside } from './project-port-conflict';
import { isProcessAlive, killProcessGroup, waitProcessGone } from './process-group';

/* ------------------------------------------------------------------ 类型 */

/** 一个项目进程的台账条目。 */
export interface ProjectRuntimeRecord {
  /** 项目绝对路径（= `processes` 表的 key）。 */
  projectPath: string;
  /** 进程 pid（`detached` ⇒ 进程组组长）。 */
  pid: number;
  /** 声明端口（诊断用）。 */
  port: number | null;
  /** 启动时间（RFC3339）。 */
  startedAt: string;
  /**
   * 记录时的可执行文件路径 —— 回收前的**第二道证据**（pid 可能被系统复用）。
   * `null` = 当时没查到。
   */
  exePath: string | null;
}

/**
 * 这个 pid **现在**还是我们记录的那个进程吗？
 *
 * ⭐ 为什么必须验：sidecar 崩了之后 pid 可能被系统**复用**给别的程序
 *   ⇒ 盲目 `kill(-pid)` 会误杀用户的东西（仓库一贯姿态：宁可留着也不误杀）。
 *
 * ⭐ 两条证据任一成立即可：
 *   ① **cwd 落在记录的项目目录内** —— `sh -c` 会 exec 成 node / python，
 *      exe 会变但 cwd 不变 ⇒ 这条是主判据；
 *   ② 当前 exe 与记录时**逐字相同**（没 exec 过的形态）。
 *
 * 两条都证不出来 ⇒ **不杀**（记为 skipped），只删台账。
 */
export function isRecordStillOurs(rec: ProjectRuntimeRecord): boolean {
  if (!isProcessAlive(rec.pid)) return false;
  const cwd = getProcessCwd(rec.pid);
  if (cwd !== null && isPathInside(cwd, rec.projectPath)) return true;
  if (rec.exePath === null) return false;
  const exe = getProcessExePath(rec.pid);
  return exe !== null && exe === rec.exePath;
}

/* ------------------------------------------------------------ 路径与读写 */

/** 台账目录（`<appDataDir>/projects-runtime`）。 */
export function projectRegistryDir(): string {
  return join(getClawdaoAppDataDir(), 'projects-runtime');
}

/**
 * 台账文件名 = 项目路径的 sha256。
 *
 * ⭐ 不用路径本身：路径里有 `/` `:` `\`（Windows 还有盘符）⇒ 直接当文件名会写到子目录里，
 *   也会在 Windows 上直接失败。哈希同时避免「不同项目撞同名」。
 */
function recordFileName(projectPath: string): string {
  return `${createHash('sha256').update(projectPath).digest('hex').slice(0, 32)}.json`;
}

function recordPath(projectPath: string): string {
  return join(projectRegistryDir(), recordFileName(projectPath));
}

/** 写一条台账（进程起来了就写）。 */
export function writeProjectRecord(rec: ProjectRuntimeRecord): void {
  try {
    const dir = projectRegistryDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(recordPath(rec.projectPath), JSON.stringify(rec), { mode: 0o600 });
  } catch {
    /* 台账写不了不该拖垮启动（最坏情况：退化成「不能跨重启回收」） */
  }
}

/** 删一条台账（进程停了 / 已经回收了）。 */
export function removeProjectRecord(projectPath: string): void {
  try {
    rmSync(recordPath(projectPath), { force: true });
  } catch {
    /* ignore */
  }
}

/** 读一条台账（没有 / 损坏 ⇒ `null`）。 */
export function readProjectRecord(projectPath: string): ProjectRuntimeRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(recordPath(projectPath), 'utf8')) as ProjectRuntimeRecord;
    if (typeof parsed?.projectPath === 'string' && typeof parsed?.pid === 'number') {
      return { ...parsed, exePath: typeof parsed.exePath === 'string' ? parsed.exePath : null };
    }
    return null;
  } catch {
    return null;
  }
}

/** 读全部台账（台账文件损坏就当没有，并顺手清掉 —— 它是残留）。 */
export function readProjectRecords(): ProjectRuntimeRecord[] {
  const dir = projectRegistryDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: ProjectRuntimeRecord[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const full = join(dir, name);
    try {
      const parsed = JSON.parse(readFileSync(full, 'utf8')) as ProjectRuntimeRecord;
      if (typeof parsed?.projectPath === 'string' && typeof parsed?.pid === 'number') {
        out.push({ ...parsed, exePath: typeof parsed.exePath === 'string' ? parsed.exePath : null });
      }
    } catch {
      try {
        rmSync(full, { force: true });
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------ 进程操作 */

/**
 * 回收**残留**的项目进程（sidecar 重启后 / 启动前调用）。
 *
 * ⭐ 只杀**台账里有的** pid，且**还要证得出它现在还是我们那个进程**
 *   （`isRecordStillOurs`）⇒ 不会误杀用户的进程，也不会误杀被复用的 pid。
 *
 * @param onlyProjectPath 只回收这个项目（不传 = 全部）。
 * @returns 被回收的条目（pid 已死的不算）。
 */
export function reapProjectRecords(onlyProjectPath?: string): ProjectRuntimeRecord[] {
  const reaped: ProjectRuntimeRecord[] = [];
  const records = onlyProjectPath
    ? [readProjectRecord(onlyProjectPath)].filter((r): r is ProjectRuntimeRecord => r !== null)
    : readProjectRecords();
  for (const rec of records) {
    // ⭐ 只杀**证得出来还是我们**的（pid 复用 ⇒ 跳过，绝不误杀）
    if (isRecordStillOurs(rec)) {
      killProcessGroup(rec.pid);
      reaped.push(rec);
    }
    removeProjectRecord(rec.projectPath);
  }
  return reaped;
}

/** 回收残留项目进程并**等它真的死**（启动前用 —— 不等会两个实例短暂并存）。 */
export async function reapProjectRecordsAndWait(
  onlyProjectPath?: string,
): Promise<ProjectRuntimeRecord[]> {
  const reaped = reapProjectRecords(onlyProjectPath);
  for (const rec of reaped) {
    await waitProcessGone(rec.pid);
  }
  return reaped;
}
