/**
 * issue-agent/lease.ts —— 设备侧租约登记表（plan 099 / §22 W-B · v1.0.35 plan 126 W1）
 *
 * ## 为什么需要这一层
 *
 * 租约令牌 `lt_…` 是**认领方的一次性明文**：
 * - 服务端只存 `sha256(token)`，明文只在 claim 的响应里出现一次；
 * - 渲染进程（webview）**不应该**拿到它 —— plan §9.6「凭据只有一处保管」+ ADR-045。
 *
 * ⇒ 租约由 **sidecar** 持有：前端只用 `publicNo` 指代「我当前持有的租约」，
 *   租约内的写操作（评论 / 进展 / 反问 / 结案申请 / 分诊）由 sidecar 自己注入 `leaseToken`。
 *
 * ⭐ 这条边界不能松：一旦 `leaseToken` 或设备令牌明文流进渲染进程，
 *   就等于把「可提权到 issue 写操作」的凭据交给前端 ⇒ G6 守卫盯着。
 *
 * ## ⭐ v1.0.35 / plan 126 W1 —— 登记表**落盘**（C5）
 *
 * 取证（plan 126 E8）：旧实现是**纯内存 `Map`** ⇒ sidecar 重启后租约全丢
 *   ⇒ 心跳发不出去 ⇒ 服务端那边租约到期 ⇒ 这台机器既不能续租、也不能继续用租约写操作。
 *
 * ⇒ 现在登记表持久化到 `~/.clawdao/issue-agent/leases.json`（**0600**，与
 *   `credentials.json` **同目录同权限**），**启动时恢复** ⇒ 重启后：
 *   - 租约仍在（租约内写操作继续可用）；
 *   - 心跳继续（`startLeaseKeepalive` 续租，别让服务端那边过期）；
 *   - **不重复领单**（编排器侧的 `polled_at` / 服务端 `dispatchedAt` 原子占位保证）。
 *
 * ⚠️ **渲染进程仍只见掩码**：`listLeaseViews()` 只给 `leaseTokenMasked`，
 *   明文**绝不出 sidecar**（守卫 S2）。
 *
 * ## 与 runner 的关系（单一真相源）
 *
 * 自动 runner（`runner.ts`）领到的租约**也**登记在这里 ⇒
 * 「当前这台设备持有哪条租约」只有一份答案，UI 与 runner 不会各说各话。
 *
 * @module server/issue-agent/lease
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import { IssueAgentApiError, IssueAgentClient } from './client';
import { issueAgentDir, loadCredentials } from './credentials';

export interface ActiveLease {
  /** 公开编号（CL-xxxx）。 */
  publicNo: string;
  /** 租约令牌明文 —— **只存在 sidecar 内存/磁盘里**，永不出现在命令返回值中。 */
  leaseToken: string;
  /** 租约到期时刻（ISO 字符串）。 */
  leaseExpiresAt: string;
  /** 认领时刻（ISO 字符串）。 */
  claimedAt: string;
}

/** 对外视图：**不含** `leaseToken`，只给掩码。 */
export interface LeaseView {
  publicNo: string;
  leaseExpiresAt: string;
  claimedAt: string;
  remainingMs: number;
  leaseTokenMasked: string;
}

/**
 * ⭐ 租约 TTL（服务端签发的有效期）。
 *
 * 单一来源：心跳续租时用它刷新本地到期时刻，`issue_agent_heartbeat` 命令也用它
 *   ⇒ 不再各处写死 `120_000`（两处各写一个魔数 = 同一份真相源漏掉一处）。
 */
export const LEASE_TTL_MS = 120_000;

/** 登记表落盘文件（与 `credentials.json` 同目录；**0600**）。 */
export function leasesFilePath(): string {
  return join(issueAgentDir(), 'leases.json');
}

/** 落盘文件的形状（**带版本号** ⇒ 将来改结构能判旧）。 */
interface LeasesFile {
  schemaVersion: 1;
  leases: ActiveLease[];
}

const leases = new Map<string, ActiveLease>();
/** 是否已经从磁盘恢复过（恢复只做一次 ⇒ 不会把内存态覆盖回去）。 */
let restored = false;

/** 租约令牌掩码：`lt_****7f3a`（与设计稿一致；明文永不外泄）。 */
export function maskLeaseToken(token: string): string {
  const raw = String(token || '');
  if (!raw) return '';
  if (raw.length <= 4) return '****';
  return `****${raw.slice(-4)}`;
}

function remainingMsOf(lease: ActiveLease, now: number): number {
  const expires = new Date(lease.leaseExpiresAt).getTime();
  if (!Number.isFinite(expires)) return 0;
  return Math.max(0, expires - now);
}

/** 本地到期时刻是否已过（**服务端签发时给的时间戳**，不是客户端推算的判据）。 */
function isExpiredAt(lease: ActiveLease, now: number): boolean {
  return remainingMsOf(lease, now) <= 0;
}

/* ------------------------------------------------------------------ 持久化 */

/**
 * 从磁盘恢复登记表。
 *
 * ⚠️ **恢复时丢掉已过期的租约**：到期时刻是**服务端签发时给的**事实 ⇒
 *   过了就是过了（服务端 `_requireRun` 也会拒）⇒ 留着只会在写操作时反复 409。
 *
 * @returns 恢复进来的租约条数。
 */
export function restoreLeases(): number {
  if (restored) return 0;
  restored = true;
  let parsed: LeasesFile | null = null;
  try {
    const file = leasesFilePath();
    if (!existsSync(file)) return 0;
    parsed = JSON.parse(readFileSync(file, 'utf-8')) as LeasesFile;
  } catch {
    // 坏文件 ⇒ 当作没有租约（不该让 sidecar 起不来）
    return 0;
  }
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.leases)) return 0;
  const now = Date.now();
  let restoredCount = 0;
  for (const entry of parsed.leases) {
    if (!entry || typeof entry.publicNo !== 'string' || !entry.publicNo) continue;
    if (typeof entry.leaseToken !== 'string' || !entry.leaseToken) continue;
    if (typeof entry.leaseExpiresAt !== 'string' || !entry.leaseExpiresAt) continue;
    const lease: ActiveLease = {
      publicNo: entry.publicNo,
      leaseToken: entry.leaseToken,
      leaseExpiresAt: entry.leaseExpiresAt,
      claimedAt: typeof entry.claimedAt === 'string' ? entry.claimedAt : entry.leaseExpiresAt,
    };
    if (isExpiredAt(lease, now)) continue;
    leases.set(lease.publicNo, lease);
    restoredCount += 1;
  }
  if (restoredCount > 0) startLeaseKeepalive();
  return restoredCount;
}

/** 把登记表写回磁盘（**0600**）。失败**不抛** —— 落盘失败不该让内存态崩掉。 */
export function persistLeases(): void {
  try {
    const dir = issueAgentDir();
    mkdirSync(dir, { recursive: true });
    const file = leasesFilePath();
    const payload: LeasesFile = {
      schemaVersion: 1,
      leases: Array.from(leases.values()),
    };
    writeFileSync(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // Windows 上可能失败；不阻断
    }
  } catch {
    // 落盘失败：内存态仍然可用（下次心跳/写操作照常）
  }
}

/** 确保登记表已从磁盘恢复（**懒恢复** ⇒ 不用改任何启动接线）。 */
function ensureRestored(): void {
  if (!restored) restoreLeases();
}

/* ------------------------------------------------------------------ 读 / 写 */

export function setLease(lease: ActiveLease): void {
  ensureRestored();
  leases.set(lease.publicNo, lease);
  persistLeases();
}

export function getLease(publicNo: string): ActiveLease | null {
  ensureRestored();
  return leases.get(publicNo) ?? null;
}

export function clearLease(publicNo: string): boolean {
  ensureRestored();
  const removed = leases.delete(publicNo);
  if (removed) persistLeases();
  return removed;
}

export function clearAllLeases(): void {
  ensureRestored();
  leases.clear();
  persistLeases();
}

/** 当前所有租约的对外视图（无明文）。 */
export function listLeaseViews(now: number = Date.now()): LeaseView[] {
  ensureRestored();
  return Array.from(leases.values()).map(lease => ({
    publicNo: lease.publicNo,
    leaseExpiresAt: lease.leaseExpiresAt,
    claimedAt: lease.claimedAt,
    remainingMs: remainingMsOf(lease, now),
    leaseTokenMasked: maskLeaseToken(lease.leaseToken),
  }));
}

/* ------------------------------------------------------------------ 心跳续租 */

/** 心跳依赖（测试可注入 ⇒ 不打真实网络）。 */
export interface LeaseKeepaliveDeps {
  /** 续租一次；返回 `cancel: true` 表示服务端要求停下。 */
  heartbeat(publicNo: string, leaseToken: string): Promise<{ cancel?: boolean }>;
  /** 间隔（默认 60s —— 服务端 TTL 120s ⇒ 留一半余量）。 */
  intervalMs?: number;
  /** 出错回调（给日志用；不抛）。 */
  onError?: (publicNo: string, error: unknown) => void;
}

let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
let keepaliveDeps: LeaseKeepaliveDeps | null = null;
let keepaliveClient: IssueAgentClient | null = null;

/** 用本机凭据构造心跳客户端（**没配对 ⇒ 没有心跳**）。 */
async function credentialHeartbeat(
  publicNo: string,
  leaseToken: string,
): Promise<{ cancel?: boolean }> {
  if (!keepaliveClient) {
    const cred = loadCredentials();
    if (!cred) throw new Error('修复终端未连接：登录亿检链账号后会自动连接');
    keepaliveClient = new IssueAgentClient({ baseUrl: cred.serverUrl, token: cred.deviceToken });
  }
  return keepaliveClient.heartbeat(publicNo, leaseToken);
}

/**
 * ⭐ 续租心跳（**持有租约期间**保活服务端那边的租约）。
 *
 * 为什么需要它：租约 TTL 只有 120s ⇒ sidecar 重启 / 机器空闲久了，服务端那边的租约
 *   会过期 ⇒ 这台机器既不能写操作、也会被别的设备抢走。⇒ 恢复出来的租约要**继续心跳**。
 *
 * ⚠️ **判据仍在服务端**：这里只在服务端**明确**说「这条租约没了」（404/409）时
 *   把本地条目清掉；网络抖动**不清**（不清才是对的 —— 否则一次断网就丢租约）。
 */
export function startLeaseKeepalive(deps?: LeaseKeepaliveDeps): void {
  stopLeaseKeepalive();
  keepaliveDeps = deps ?? { heartbeat: credentialHeartbeat };
  const interval = keepaliveDeps.intervalMs ?? 60_000;
  keepaliveTimer = setInterval(() => {
    void tickLeaseKeepalive();
  }, interval);
  keepaliveTimer.unref?.();
}

export function stopLeaseKeepalive(): void {
  if (keepaliveTimer) clearInterval(keepaliveTimer);
  keepaliveTimer = null;
  keepaliveDeps = null;
}

/** 跑一轮心跳（**公开出来** ⇒ 测试可确定性地推进，不依赖定时器）。 */
export async function tickLeaseKeepalive(now: number = Date.now()): Promise<void> {
  const deps = keepaliveDeps;
  if (!deps) return;
  ensureRestored();
  for (const lease of Array.from(leases.values())) {
    if (isExpiredAt(lease, now)) {
      // 到期时刻是服务端给的 ⇒ 过期即过期，清掉（别让写操作反复 409）。
      clearLease(lease.publicNo);
      continue;
    }
    try {
      const result = await deps.heartbeat(lease.publicNo, lease.leaseToken);
      if (result?.cancel) {
        // 服务端要求停下 ⇒ 本机不再续租。
        clearLease(lease.publicNo);
        continue;
      }
      const refreshed: ActiveLease = {
        ...lease,
        leaseExpiresAt: new Date(now + LEASE_TTL_MS).toISOString(),
      };
      leases.set(refreshed.publicNo, refreshed);
      persistLeases();
    } catch (error) {
      // 服务端明确说「这条租约没了」⇒ 本地条目作废（服务端是判据的唯一来源）。
      if (error instanceof IssueAgentApiError && (error.status === 404 || error.status === 409)) {
        clearLease(lease.publicNo);
        continue;
      }
      // 网络抖动 ⇒ 保留租约（不清才是对的）。
      try {
        deps.onError?.(lease.publicNo, error);
      } catch {
        // 回调出错不影响其它租约
      }
    }
  }
}

/** 测试用：清空内存态（**不碰真实用户目录**）。下一次访问会重新从磁盘恢复。 */
export function _resetLeaseRegistryForTests(): void {
  leases.clear();
  // ⚠️ 复位成「未恢复」⇒ 下一次访问会**重新读盘** ⇒ 这才模拟得出「重启后恢复」。
  restored = false;
  keepaliveTimer = null;
  keepaliveDeps = null;
  keepaliveClient = null;
}
