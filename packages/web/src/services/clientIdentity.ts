/**
 * services/clientIdentity.ts —— **本机客户端身份（CID）**
 *
 * ── 这个 CID 是什么 ─────────────────────────────────────────────────────
 * 桌面端 / sidecar 在本地生成一枚随机 UUID 并持久化在 `~/.clawdao/identity.json`
 * （`packages/clawdao/src/server/telemetry/identity.ts` 的 `clientId`）。
 * ⇒ 它就是「这台机器这个安装」的稳定身份，**不采硬件指纹**、不随账号变化。
 *
 * ⭐ 服务端 ddn-hub 侧对应同一形态的身份：`client_installations` 表的
 *   **JS 属性 `clientId`**（DB 列名仍是 `install_id` —— plan 161 §7.5 裁决「列名不动」，
 *   零 DDL；见 ddn-hub `server/app/model/client_installation.js`）
 *   ⇒ 运营侧按 CID 定向投放通知 / 灰度白名单时，用的就是这张表里的安装记录。
 *
 * ── 命名（v1.0.37 / plan 161 §7.5）─────────────────────────────────────
 * `installId` → **`clientId`**（界面简称 **CID**）。
 * ⚠️ 用户拍板「要干净、不留兼容」⇒ 这里**只有** `getClientId()` /
 *   `resetClientIdCache()`，**没有** deprecated 别名。
 *
 * ── 为什么这里只做「取」，不做「判」────────────────────────────────────
 * CID 的**形态校验**与「这条通知是不是发给我的」不在同一层：
 *   · 本文件只负责**拿到本机 CID**（取数）；
 *   · 形态校验与可见性判定在 `features/notifications/notificationTarget.ts`
 *     （契约镜像，**唯一一份**）。
 * ⇒ 避免「同一个正则散在两个文件里」（单一机制）。
 *
 * ── 缓存策略 ─────────────────────────────────────────────────────────────
 * CID 在一次运行期间**不变** ⇒ 缓存那个 Promise（并发调用也只打一次 sidecar）。
 * `telemetry_reset_identity` 会换新 CID ⇒ 需要时用 `resetClientIdCache()` 失效缓存
 * （当前没有 UI 触发它；留着是为了将来「重置身份 ⇒ 重新定向」时不必改结构）。
 *
 * @module services/clientIdentity
 */

import { invoke } from './tauri';

/** sidecar `telemetry_status` 的返回形状（只取我们要的字段）。 */
interface TelemetryStatusLike {
  clientId?: string | null;
}

let cached: Promise<string | null> | null = null;

async function loadClientId(): Promise<string | null> {
  try {
    const status = await invoke<TelemetryStatusLike>('telemetry_status');
    const clientId = String(status?.clientId ?? '').trim();
    return clientId || null;
  } catch (error) {
    // ⚠️ 拿不到 CID ⇒ 上层按「无法确认身份」处理（fail-closed）⇒
    //   这里**不抛**，只如实返回 null（抛会把整个通知中心带崩）。
    console.warn('[clientIdentity] 读取本机客户端标识失败:', error);
    return null;
  }
}

/**
 * 取本机客户端标识（CID）。
 *
 * @returns UUID 字符串；读不到时为 `null`（调用方必须按「无身份」处理）
 */
export function getClientId(): Promise<string | null> {
  if (!cached) {
    cached = loadClientId();
  }
  return cached;
}

/** 失效缓存（`telemetry_reset_identity` 之后需要重新取）。 */
export function resetClientIdCache(): void {
  cached = null;
}
