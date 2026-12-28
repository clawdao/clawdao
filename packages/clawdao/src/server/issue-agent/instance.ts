/**
 * issue-agent/instance.ts —— ⭐ **本机 instanceId** 的唯一持久化点
 * （v1.0.35 / plan 122 W7）。
 *
 * ## 它回答什么问题
 *
 * 「服务端把托管单 / 私有 issue 定向下发给**哪台机器**」需要一个**稳定、不伪造**的
 * 机器标识：`auto_manage.instanceId`（11 键冻结契约）与 `user_instances.instance_id`
 * 都指向它。要求（Lead 裁决 5）：
 *   - **首次启动生成**（`uuid` 或 `cli-<hostname>-<rand>`），**重启不变**；
 *   - **不写死、不伪造**；
 *   - 落在 `~/.clawdao/` 的凭据/配置域（与 `issue-agent/credentials.ts` 同域），
 *     但**不是凭据**：它会被下发给渲染进程（`managed_issue_list.instanceId`），
 *     用来打账号 API 的 `X-Instance-Id` 头 ⇒ 单独一个文件，**不与设备令牌混存**。
 *
 * ## 为什么单独文件（而不是塞进 credentials.json）
 *
 * credential 是 `cld_…` 设备令牌的容器，守卫 G6 盯着「明文不得进渲染进程」；
 * `instanceId` 相反，**本来就要给前端**。混在一个文件里，往后谁读这个文件都
 * 说不清「我读到的是不是凭据」⇒ 两个文件、两种敏感级，边界一眼可见。
 *
 * 文件：`<configHome>/issue-agent/instance.json`，权限 `0600`。
 *
 * @module server/issue-agent/instance
 */
import { randomBytes } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { hostname } from 'os';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';
import { issueAgentDir } from './credentials';

export interface InstanceIdentity {
  instanceId: string;
  deviceName: string;
  createdAt: string;
}

interface InstanceFile extends InstanceIdentity {
  schemaVersion: 1;
}

export function instanceFilePath(): string {
  return join(issueAgentDir(), 'instance.json');
}

/** `cli-<hostname 片段>-<8 位随机>` —— 可读、不含凭据、冲突概率可忽略。 */
export function generateInstanceId(host: string = hostname()): string {
  const slug = String(host || 'host')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'host';
  return `cli-${slug}-${randomBytes(4).toString('hex')}`;
}

function readFileRaw(): InstanceFile | null {
  try {
    const file = instanceFilePath();
    if (!existsSync(file)) return null;
    const rec = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    const instanceId = String(rec.instanceId || '').trim();
    if (rec.schemaVersion !== 1 || !instanceId) return null;
    return {
      schemaVersion: 1,
      instanceId,
      deviceName: String(rec.deviceName || hostname()).slice(0, 120),
      createdAt: String(rec.createdAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

function writeFile(identity: InstanceIdentity): void {
  mkdirSync(issueAgentDir(), { recursive: true, mode: 0o700 });
  const payload: InstanceFile = { schemaVersion: 1, ...identity };
  writeFileSync(instanceFilePath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    chmodSync(instanceFilePath(), 0o600);
  } catch {
    // Windows 上可能失败；不阻断
  }
}

/** 只读：已持久化的 instanceId（**不生成**）。未初始化 ⇒ `null`。 */
export function loadInstanceIdentity(): InstanceIdentity | null {
  const rec = readFileRaw();
  if (!rec) return null;
  return { instanceId: rec.instanceId, deviceName: rec.deviceName, createdAt: rec.createdAt };
}

/**
 * ⭐ 确保有 instanceId：**首次生成并持久化，之后永远返回同一个**。
 *
 * @param deviceName 注册用的机器名（默认取 `hostname()`）；已存在则**不覆盖**
 */
export function ensureInstanceIdentity(deviceName?: string): InstanceIdentity {
  const existing = readFileRaw();
  if (existing) {
    return { instanceId: existing.instanceId, deviceName: existing.deviceName, createdAt: existing.createdAt };
  }
  const identity: InstanceIdentity = {
    instanceId: generateInstanceId(),
    deviceName: String(deviceName || hostname()).slice(0, 120),
    createdAt: new Date().toISOString(),
  };
  writeFile(identity);
  return identity;
}

/**
 * ⭐ 换绑当前账号：**轮换 instanceId 并落盘**（plan 179）。
 *
 * 为什么需要它：服务端 `user_instances.instanceId` 是**全局唯一**且绑在首次
 * 注册它的账号上（`ddn-hub/server/app/service/issueManaged.js` 的 `registerInstance`）：
 * 同一 `instanceId` 换个账号的设备令牌再去注册 ⇒ 永远 409「这台机器已经注册到另一个账号」。
 * 旧实现把「重新连接」做成 force 重新签发设备令牌 —— 令牌换了、`instanceId` 没换 ⇒
 * 服务端仍判「另一个账号」⇒ 用户点多少次都解不开（plan 178 的出口其实是死胡同）。
 *
 * 只有**用户显式换绑**才调用（不是自动重试）：旧账号名下这台机器的托管单**不会迁移**，
 * 当前账号需要重新给该机器下发托管。
 */
export function rotateInstanceIdentity(): InstanceIdentity {
  const existing = readFileRaw();
  const identity: InstanceIdentity = {
    instanceId: generateInstanceId(),
    deviceName: existing?.deviceName ?? hostname(),
    createdAt: new Date().toISOString(),
  };
  writeFile(identity);
  return identity;
}

/** 测试用：清掉持久化（**只删这个文件**，不碰设备令牌）。 */
export function clearInstanceIdentityForTests(): void {
  try {
    if (existsSync(instanceFilePath())) unlinkSync(instanceFilePath());
  } catch {
    // ignore
  }
}

/** 展示状态（instanceId **不是**凭据，可给前端；文件里也没有任何令牌）。 */
export function instanceStatus(): { instanceId: string | null; deviceName: string | null; createdAt: string | null; configHome: string } {
  const identity = loadInstanceIdentity();
  return {
    instanceId: identity?.instanceId ?? null,
    deviceName: identity?.deviceName ?? null,
    createdAt: identity?.createdAt ?? null,
    configHome: getClawdaoConfigHome(),
  };
}
