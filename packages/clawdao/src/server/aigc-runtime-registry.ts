/**
 * `src/server/aigc-runtime-registry.ts` —— 本地模型服务的**进程 / 端口台账**。
 *
 * ## 为什么需要它（用户 2026-11-26 报：「启动了一堆」「下次关闭或回收」）
 *
 * 真机现状（v1.0.37 / plan 150 修完端口之后）：
 *
 * 1. `aigcStartModel` 用 `detached: true` 起子进程 ⇒ **子进程不随 sidecar 退出而死**
 *    ⇒ 关掉应用后，那个本地语音服务**还在后台跑着**、**还占着端口**。
 * 2. sidecar 的实例表（`instances`）是**纯内存** ⇒ sidecar 重启后表是空的
 *    ⇒ 它完全不知道上一次的进程还活着 ⇒ 再点一次「启动」就**再起一个**
 *    ⇒ 用户看到的现象就是「启动了一堆」「端口一个一个往上跳」。
 * 3. `aigcStartModel` 里的 `if (instances.has(id)) return …` 只在**同一个 sidecar 生命周期内**
 *    才幂等 ⇒ 跨重启就不幂等了。
 *
 * ⇒ 解决办法：**把「谁在跑、跑在哪个端口」落盘**。
 *   - 启动前：读台账 ⇒ 上次的 pid 还活着 ⇒ **先杀掉再起**（同 id ⇒ 换新实例）
 *   - 退出时：sidecar 把**自己起的每个进程组**都杀干净（`detached` 的必须显式杀）
 *   - 台账文件在进程退出时删除 ⇒ 残留的台账就是「上次没清干净」的证据
 *
 * ## ⭐ 为什么不靠「端口占用探测」判归属
 *
 * `port-probe.ts` 的 `isOwnProcess()` 靠可执行路径特征
 * （`/ClawDao.app/` / `/.clawdao/` / `/clawdao/`）判断归属，
 * 而本地语音服务跑的是**模型包自带的 python**
 * （`<模型包>/_aienv/bin/python`）⇒ **不匹配** ⇒ 不能用它当「可以杀」的闸门。
 * ⇒ 本模块只杀**自己写进台账的 pid** ⇒ 天然安全（不会误杀用户的进程）。
 *
 * ## 落盘位置
 *
 * `<appDataDir>/models-runtime/<id>.json`（一个实例一个文件）。
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';

import { getClawdaoAppDataDir } from './paths';
import { isProcessAlive, killProcessGroup, waitProcessGone } from './process-group';

/**
 * ⭐ 进程组原语的**唯一实现**在 `process-group.ts`（§10）——
 *   这里只做 re-export，保持既有 import 路径（`commands/aigc.ts`）不变。
 */
export { isProcessAlive, killProcessGroup, waitProcessGone };

/* ------------------------------------------------------------------ 类型 */

/** 一个本地模型服务进程的台账条目。 */
export interface RuntimeRecord {
  /** 模型 id（= aigc 实例 id）。 */
  id: string;
  /** 进程 pid。 */
  pid: number;
  /** 端口（`null` = 进程自选端口，尚未发现）。 */
  port: number | null;
  /** 启动时间（RFC3339）。 */
  startedAt: string;
  /** 可执行文件路径（诊断用；也是「这个 pid 确实是我们的」的第二道证据）。 */
  exePath: string;
}

/* ------------------------------------------------------------ 路径与读写 */

/** 台账目录（`<appDataDir>/models-runtime`）。 */
export function runtimeRegistryDir(): string {
  return join(getClawdaoAppDataDir(), 'models-runtime');
}

/**
 * 台账文件名（按 id 归一化）。
 *
 * ⭐ id 里可能有 `/`（模型包目录名）⇒ 必须归一化，否则会写到子目录里去。
 */
function recordFileName(id: string): string {
  return `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
}

function recordPath(id: string): string {
  return join(runtimeRegistryDir(), recordFileName(id));
}

/** 写一条台账（进程起来了就写）。 */
export function writeRuntimeRecord(rec: RuntimeRecord): void {
  try {
    const dir = runtimeRegistryDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(recordPath(rec.id), JSON.stringify(rec), { mode: 0o600 });
  } catch {
    /* 台账写不了不该拖垮启动（最坏情况：退化成「不能跨重启回收」） */
  }
}

/** 删一条台账（进程停了 / 已经是我们了）。 */
export function removeRuntimeRecord(id: string): void {
  try {
    rmSync(recordPath(id), { force: true });
  } catch {
    /* ignore */
  }
}

/** 读全部台账（台账文件损坏就当没有）。 */
export function readRuntimeRecords(): RuntimeRecord[] {
  const dir = runtimeRegistryDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: RuntimeRecord[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as RuntimeRecord;
      if (typeof parsed?.id === 'string' && typeof parsed?.pid === 'number') {
        out.push(parsed);
      }
    } catch {
      /* 坏文件：顺手清掉（它是残留） */
      try {
        rmSync(join(dir, name), { force: true });
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------ 进程操作 */

/* ⭐ `isProcessAlive` / `killProcessGroup` / `waitProcessGone` 已上移到
 *   `process-group.ts`（唯一实现），本模块在文件头 re-export。 */

/**
 * 回收**残留**的本地模型服务进程（sidecar 重启后调用）。
 *
 * 流程：读台账 ⇒ pid 还活着 ⇒ **杀掉它**（它是上一个 sidecar 留下的孤儿）
 *      ⇒ 删台账。
 *
 * ⭐ 只杀**台账里有的** pid ⇒ 不会误杀用户的进程。
 *
 * @param onlyId 只回收这个 id（不传 = 回收全部）。
 * @returns 被回收的条目（pid 已死的不算）。
 */
export function reapRuntimeRecords(onlyId?: string): RuntimeRecord[] {
  const reaped: RuntimeRecord[] = [];
  for (const rec of readRuntimeRecords()) {
    if (onlyId && rec.id !== onlyId) continue;
    if (isProcessAlive(rec.pid)) {
      killProcessGroup(rec.pid);
      reaped.push(rec);
    }
    removeRuntimeRecord(rec.id);
  }
  return reaped;
}

/**
 * 回收**残留**的本地模型服务进程并**等它真的死**（启动前用）。
 *
 * @returns 被回收的条目（pid 已死的不算）。
 */
export async function reapRuntimeRecordsAndWait(onlyId?: string): Promise<RuntimeRecord[]> {
  const reaped = reapRuntimeRecords(onlyId);
  for (const rec of reaped) {
    await waitProcessGone(rec.pid);
  }
  return reaped;
}

/** 往模型日志里追加一行（台账模块自己不打日志 ⇒ 由调用方转写）。 */
export function describeReaped(rec: RuntimeRecord): string {
  return `回收残留服务进程：${rec.id}（pid ${rec.pid}${rec.port ? `, port ${rec.port}` : ''}）`;
}
