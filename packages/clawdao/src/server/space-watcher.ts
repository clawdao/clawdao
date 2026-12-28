/**
 * `space-watcher` —— **空间索引的变更监听**（plan 166 W1-2）。
 *
 * ## 为什么在 sidecar 里监听（而不是扩 Rust 的 watcher）
 *
 * plan W1-2 原文写「watcher 扩到空间根并补 `Modify / Rename / Remove`」。取证结果：
 *
 * - Rust 的 `start_file_watcher`（`apps/desktop/src-tauri/src/commands/watcher.rs:44-53`）
 *   只监听 `{root}/sessions` 与 `{root}/agents` **两个子目录**，且**只认 `EventKind::Create`**；
 * - 它的事件经 Tauri 事件回传**渲染进程**（`fileWatcherBridge.ts`）⇒ **到不了 sidecar**
 *   ⇒ 要让索引用上它，得改 Rust + 渲染进程转发 + sidecar 三处；
 * - D3 已裁决「索引执行在 sidecar，渲染进程只触发/展示」。
 *
 * ⇒ 这里在 sidecar 直接用 `fs.watch(recursive)`：事件**只当触发器**，
 *   真正的更新仍然是一次**增量扫描**（`(size, mtime)` 先筛 ⇒ 没变的文件连读都不读）。
 *   ⇒ `created / modified / renamed / removed` **四种变更被同一条路径覆盖**，
 *   不需要逐事件类型写处理逻辑（也就不会有「漏了一种事件类型」的洞）。
 *
 * ## 三条硬纪律
 *
 * 1. **监听失败不许影响任何东西**：平台不支持递归监听（Linux 旧运行时）/ 根不存在
 *    ⇒ 记一次日志、不抛、不重试刷屏；**cron（每 10 分钟）与检索时的增量刷新兜底**。
 * 2. **防抖 + 单飞**：800 ms 内的连续事件合并成一次扫描；扫描进行中再来事件
 *    只记「待重扫」，扫完补一次（`spaceIndexScan` 自身也有单飞保护）。
 * 3. **不在启动时立刻全量扫**：启动只挂监听，不扫（首扫可能读整个空间 ⇒ 拖慢启动）；
 *   需要新鲜索引的路径（内容检索 / W1-3 的面板）自己会触发增量刷新。
 *
 * @module server/space-watcher
 */

import { existsSync, watch, type FSWatcher } from 'fs';

import { resolveSpaceRoot } from './commands/space';
import { spaceIndexScan } from './commands/space-index';

/** 连续事件合并窗口（毫秒）。 */
export const SPACE_WATCH_DEBOUNCE_MS = 800;

let watcher: FSWatcher | null = null;
let watchedRoot: string | null = null;
/**
 * ⭐ 只有**显式启动过**（boot 时 `startSpaceIndexWatcher()`）才允许重挂 / 自愈。
 * 否则测试里调一次 `space_set_root` 就会挂上一个没人关的监听句柄（把进程挂住）。
 */
let enabled = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let scanRunning = false;
let rescanAfterCurrent = false;
/** 实际跑过多少次扫描（排障 + 守卫用：验证防抖真的把事件合并了）。 */
let scanCount = 0;
/** 平台不支持 / 根不存在时只记一次日志，避免刷屏。 */
let warnedUnsupported = false;

/** 跑一次增量扫描；失败只记日志（监听与 cron 都不能被一次 IO 错误打死）。 */
function runScan(reason: string): void {
  if (scanRunning) {
    rescanAfterCurrent = true;
    return;
  }
  scanRunning = true;
  try {
    do {
      rescanAfterCurrent = false;
      scanCount++;
      const r = spaceIndexScan();
      // 只有真的动了东西才记日志（否则每 10 分钟刷一行噪音）
      if (r.indexed > 0 || r.removed > 0) {
        console.log(
          `[space-watcher] ${reason}: 索引 ${r.indexed} 个 / 清理 ${r.removed} 个（${r.durationMs}ms）`,
        );
      }
    } while (rescanAfterCurrent);
  } catch (err) {
    console.warn('[space-watcher] 增量扫描失败（本轮跳过，下一次事件 / cron 会重试）：', err);
  } finally {
    scanRunning = false;
  }
}

/** 事件回调 —— 只做防抖，不解析事件类型（增量扫描对四种变更一视同仁）。 */
function onFsEvent(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runScan('watcher');
  }, SPACE_WATCH_DEBOUNCE_MS);
  // 定时器不该拖住进程退出（测试 / CLI 形态）
  debounceTimer.unref?.();
}

/**
 * 启动监听（幂等；根没变且已在监听 ⇒ 什么都不做）。
 *
 * @returns 是否真的挂上了监听
 */
export function startSpaceIndexWatcher(): boolean {
  // ⭐ **意图先落，再去解析根**。`resolveSpaceRoot()` 会开主库（`getMainDb()`），
  //   boot 时 DB 打不开（权限 / 磁盘 / 迁移失败）会抛 —— 若此时直接 return，
  //   `enabled` 永远是 false ⇒ cron 的 `triggerSpaceIndexScan` 与
  //   `ensureSpaceWatcherOnCurrentRoot` **永久 no-op**，根恢复后也不会自愈
  //   （2026-12-05 复核指出的缺陷）。
  enabled = true;
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch {
    return false; // 根暂时读不出来 ⇒ 这次挂不上，但 cron 之后会自愈
  }
  if (watcher && watchedRoot === root) {
    return true;
  }

  // ⚠️ 必须用**内部** closeWatcher：公开的 stopSpaceIndexWatcher() 会把 `enabled`
  //   也关掉 ⇒ 「启动成功后 enabled=false」⇒ cron / 换根重挂 / 自愈全部变 no-op
  //   （2026-12-05 实测：换根后监听仍挂在老根上，5 秒超时才暴露）。
  closeWatcher();
  enabled = true;
  if (!existsSync(root)) {
    if (!warnedUnsupported) {
      warnedUnsupported = true;
      console.log('[space-watcher] 空间根不存在 ⇒ 暂不监听（cron 与检索时刷新兜底）');
    }
    return false;
  }

  try {
    watcher = watch(root, { recursive: true }, onFsEvent);
  } catch (err) {
    watcher = null;
    watchedRoot = null;
    if (!warnedUnsupported) {
      warnedUnsupported = true;
      console.warn(
        '[space-watcher] 当前运行时不支持递归监听 ⇒ 只靠 cron 与检索时刷新：',
        err instanceof Error ? err.message : String(err),
      );
    }
    return false;
  }

  watchedRoot = root;
  warnedUnsupported = false;
  watcher.on?.('error', (err: unknown) => {
    console.warn('[space-watcher] 监听出错（已停，cron 会自愈重挂）：', err);
    closeWatcher(); // ⚠️ 不用 stopSpaceIndexWatcher()：那会把 enabled 也关掉 ⇒ 自愈失效
  });
  return true;
}

/** 只关句柄、不动 `enabled`（start 内部重挂时用）。 */
function closeWatcher(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (watcher) {
    try {
      watcher.close();
    } catch {
      /* 已关闭 */
    }
  }
  watcher = null;
  watchedRoot = null;
}

/** 停掉监听并**禁用**（幂等）。测试 `afterEach` 必须调它，否则句柄会把进程挂住。 */
export function stopSpaceIndexWatcher(): void {
  enabled = false;
  closeWatcher();
}

/** 空间根变了（`space_set_root`）⇒ 重新挂监听。 */
export function restartSpaceIndexWatcher(): boolean {
  if (!enabled) return false; // 没启动过 ⇒ 不因为「根变了」就悄悄挂监听
  const previous = watchedRoot;
  closeWatcher();
  const ok = startSpaceIndexWatcher();
  if (!ok && previous) {
    console.log(`[space-watcher] 重新挂监听失败（原根 ${previous}）`);
  }
  return ok;
}

/**
 * cron 侧的自愈：监听的根与当前空间根不一致就重挂。
 * （`space_set_root` 也会主动调 `restartSpaceIndexWatcher`，这里是兜底。）
 */
export function ensureSpaceWatcherOnCurrentRoot(): void {
  if (!enabled) return;
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch {
    return;
  }
  if (watchedRoot !== root) startSpaceIndexWatcher();
}

/** 立即触发一次增量扫描（cron 用；与 watcher 共用单飞）。 */
export function triggerSpaceIndexScan(reason: string): void {
  if (!enabled) return; // 没启动过监听 ⇒ cron 也不该凭空扫（测试隔离）
  runScan(reason);
}

/** 监听现状（排障 / 守卫用）。 */
export function spaceWatcherStatus(): {
  watching: boolean;
  root: string | null;
  scanCount: number;
} {
  return { watching: watcher !== null, root: watchedRoot, scanCount };
}
