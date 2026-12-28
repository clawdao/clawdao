/**
 * services/appUpdateState.ts —— 更新状态机的**纯规则**。
 *
 * ── 为什么单独一个模块 ────────────────────────────────────────────────────
 *
 * 真实现场（2026-11-13，用户实测截图）：
 *   ① 点「检查更新」⇒ 弹窗 ⇒ 开始下载（4%）；
 *   ② 点空白 ⇒ **弹窗关了，下载还在后台跑**（界面毫无提示）；
 *   ③ 再点「检查更新」⇒ **又发起一次下载**；
 *   ④ ⇒ **两个真实下载流**同时发进度事件，而界面只有**一个**进度条
 *      ⇒ 百分比与进度条**互相踩**（数字乱跳）。
 *
 * 根因有两处，都在这里被收敛成**纯函数**：
 *   · 「在途下载不被任何检查结果覆盖」—— 原来 `runCheck` 开头那句
 *     「don't interrupt an in-flight download」被**后面无条件的
 *     `setUpdateStatus` 覆盖** ⇒ 保护形同虚设；
 *   · 「菜单项此刻该显示什么 / 该做什么」—— 原来只有 `available` 一种
 *     特判，下载中仍显示「检查更新」⇒ 用户以为没在下载 ⇒ 又点一次。
 *
 * ⚠️ 这些规则**必须可单独测**：它们是「一次只能有一个下载」这个
 *   不变量的**前端那一半**（Rust 侧有物理闩锁兜底）。
 */
import type { UpdateErrorKind, UpdateStatus } from './appUpdate';

/**
 * 这一轮更新**还没完**（正在下载，或已下载待重启）。
 *
 * ⚠️ `downloaded` 也算 —— 它表示「产物已就绪，等用户重启」，
 *   此刻**不该**被一次新的检查结果冲成 `available`（那会让用户
 *   以为还没下载，又点一次「立即更新」）。
 */
export function isUpdateDownloadActive(status: UpdateStatus): boolean {
  return status.state === 'downloading' || status.state === 'downloaded';
}

/**
 * ⭐⭐⭐ **在途下载优先** —— 状态机里唯一的一条「不许倒退」规则。
 *
 * 在途下载（`downloading` / `downloaded`）期间，任何**检查结果**
 * （`checking` / `upToDate` / `skipped` / `available` / `unavailable` /
 * `error`）都**不得**覆盖当前状态。
 *
 * 背景：`runCheck` 开头本来就有这句保护
 * ```ts
 * prev.state === 'downloading' || prev.state === 'downloaded' ? prev : { state: 'checking' }
 * ```
 * 但它**只保护了那一句** ⇒ 后面几处无条件的 `setUpdateStatus` 照样把
 * 状态冲掉 ⇒ 保护形同虚设 ⇒ 于是「立即更新」按钮又出现 ⇒ 用户又点一次
 * ⇒ 两个下载。
 *
 * ⇒ 现在**每一处**状态写入都走这个函数 ⇒ 一份真相源。
 */
export function preserveInFlightDownload(
  current: UpdateStatus,
  next: UpdateStatus,
): UpdateStatus {
  return isUpdateDownloadActive(current) ? current : next;
}

/**
 * 一次「更新检查」可能得出的结论。
 *
 * ⚠️ 刻意把 `checking` 也算成一个结论 —— 它同样**不得**覆盖在途下载
 *   （否则用户点「检查更新」的瞬间，正在跑的下载就被冲掉了）。
 */
export type UpdateCheckOutcome =
  | { type: 'checking' }
  | { type: 'unavailable'; message?: string }
  | { type: 'error'; kind: UpdateErrorKind; message: string }
  | { type: 'upToDate' }
  /**
   * ⭐ v1.0.37 / plan 161 —— **控制面裁决「这台设备现在不用更新」**。
   *
   * ⚠️ 界面文案与 `upToDate` **相同**（「已是最新版本」）——
   *   灰度未命中 / 官网还没发版这些**运营侧概念**不暴露给用户
   *   （plan 161 §5.4）；但状态机要能区分，才不会把「被门挡住」记成
   *   「查过了、确实最新」。
   */
  | { type: 'gated' }
  | { type: 'skipped'; version: string }
  | { type: 'available'; version: string; notes?: string; pubDate?: string };

/**
 * ⭐⭐⭐ **把一次检查结论应用到当前状态** —— 状态机的**唯一**入口。
 *
 * 这是「一次只能有一个下载」这个不变量的**前端那一半**：
 * 在途下载（`downloading` / `downloaded`）期间，任何检查结论都
 * **不得**覆盖当前状态。
 *
 * ⚠️ 为什么要抽成纯函数：`runCheck` 里有**六处**状态写入
 *   （checking / unavailable / error / upToDate / skipped / available）。
 *   原来只有第一处写了「不打断在途下载」的判断，其余五处是**无条件**写入
 *   ⇒ 保护形同虚设。
 *   ⇒ 散写六次 = 迟早漏一处 = 又一次「同一份真相源被漏掉一处」。
 *   ⇒ 现在六处**全部**走这个函数 ⇒ 规则只有一份，且**行为级可测**。
 */
export function applyUpdateCheckOutcome(
  current: UpdateStatus,
  outcome: UpdateCheckOutcome,
): UpdateStatus {
  if (isUpdateDownloadActive(current)) return current;
  switch (outcome.type) {
    case 'checking':
      return { state: 'checking' };
    case 'unavailable':
      return { state: 'unavailable', message: outcome.message };
    case 'error':
      return { state: 'error', kind: outcome.kind, message: outcome.message };
    case 'upToDate':
      return { state: 'upToDate' };
    case 'gated':
      return { state: 'gated' };
    case 'skipped':
      return { state: 'skipped', version: outcome.version };
    case 'available':
      return {
        state: 'available',
        version: outcome.version,
        notes: outcome.notes,
        pubDate: outcome.pubDate,
      };
  }
}

/**
 * ⭐ 开始下载：**只**从 `available` 态进入 `downloading`。
 *
 * ⚠️ 其它状态一律**不动** —— 尤其是在途下载（那会让进度条被重置到 0%）
 *   与「已下载待重启」（那会让用户以为要重下）。
 *
 * 这是「一次只能有一个下载」不变量的**另一半**：下载**入口**只有一个，
 * 而且入口只在「有更新、且当前没在下载」时才开。
 */
export function beginDownload(current: UpdateStatus): UpdateStatus {
  if (current.state !== 'available') return current;
  return { state: 'downloading', version: current.version, percent: 0 };
}

/** 菜单项的呈现（下载中也要有提示，否则用户以为没在下载）。 */
export interface UpdateMenuPresentation {
  /** 菜单项文字。 */
  label: string;
  /** 是否处于「这轮更新还没完」的状态。 */
  busy: boolean;
  /** 是否有一个新版本可下载。 */
  hasUpdate: boolean;
  /**
   * 点击菜单项时该做什么：
   * - `check` —— 发起一次检查（并打开弹窗）；
   * - `open-progress` —— **只打开弹窗看进度**，**不**发起检查。
   *   ⚠️ 这一条就是用户报的那个坑：下载中再点「检查更新」，
   *     若仍然发起检查 ⇒ 状态被冲回 `available` ⇒ 用户再点「立即更新」
   *     ⇒ 第二个下载。
   */
  action: 'check' | 'open-progress';
}

/** 菜单项此刻该显示什么 / 该做什么（**唯一**判定处）。 */
export function updateMenuPresentation(status: UpdateStatus): UpdateMenuPresentation {
  if (status.state === 'downloading') {
    const percent = Math.max(0, Math.min(100, Math.round(status.percent)));
    return {
      label: `正在下载 ${percent}%`,
      busy: true,
      hasUpdate: false,
      action: 'open-progress',
    };
  }
  if (status.state === 'downloaded') {
    return {
      label: '下载完成，待重启',
      busy: true,
      hasUpdate: false,
      action: 'open-progress',
    };
  }
  if (status.state === 'available') {
    return { label: '有新版本', busy: false, hasUpdate: true, action: 'check' };
  }
  return { label: '检查更新', busy: false, hasUpdate: false, action: 'check' };
}
