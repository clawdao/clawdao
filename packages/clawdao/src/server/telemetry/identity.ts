/**
 * telemetry/identity.ts —— 客户端匿名身份（plan 099 / Phase 1）
 *
 * ⭐ 身份 = 随机 UUID，**不采硬件指纹**；登录关联在服务端做，历史事件不追溯。
 * ⭐ `identity.json` 0600；`ingestToken` 由 `/api/v1/public/client/hello` 签发。
 *
 * @module server/telemetry/identity
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';

export interface TelemetryIdentity {
  schemaVersion: 1;
  /**
   * ⭐ v1.0.37 / plan 161 —— **客户端标识（CID）**。
   *
   * ⚠️ 2026-11-29 用户拍板：`installId` 改名 `clientId`（界面简称 CID），
   *   **不留兼容 shim** ⇒ 本地文件也**只**写 `clientId`。
   *   唯一例外：`~/.clawdao/identity.json` 的**一次性文件格式迁移**
   *   （旧文件只有 `installId` ⇒ 读出来当 `clientId`，并**立刻写回新格式**）——
   *   否则用户一升级就丢身份、灰度重新分桶（见 `readClientId`）。
   */
  clientId: string;
  alias: string;
  createdAt: string;
  ingestToken?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** `~/.clawdao/identity.json` */
export function identityPath(): string {
  return join(getClawdaoConfigHome(), 'identity.json');
}

/** 公开匿名别名：取 clientId 末 4 位十六进制，稳定且不暴露全量 id。 */
export function aliasOf(clientId: string): string {
  const clean = String(clientId).replace(/[^0-9a-f]/gi, '');
  return (clean.slice(-4) || '0000').toUpperCase();
}

function createIdentity(): TelemetryIdentity {
  const clientId = randomUUID();
  return {
    schemaVersion: 1,
    clientId,
    alias: aliasOf(clientId),
    createdAt: new Date().toISOString(),
  };
}

/**
 * 从原始 JSON 里取客户端标识。
 *
 * ⚠️ `legacy = true` ⇒ 这是**旧格式文件**（只有 `installId`）
 *   ⇒ 调用方必须**立刻写回新格式**（一次性文件格式迁移，不是「双收兼容」）。
 */
function readClientId(rec: Record<string, unknown>): { clientId: string; legacy: boolean } {
  const modern = String(rec.clientId || '').trim().toLowerCase();
  if (UUID_RE.test(modern)) {
    return { clientId: modern, legacy: false };
  }
  // ⭐ **兼容旧文件的一次性迁移**：读到即写回新格式（`installId` 不再保留）。
  const legacy = String(rec.installId || '').trim().toLowerCase();
  if (UUID_RE.test(legacy)) {
    return { clientId: legacy, legacy: true };
  }
  return { clientId: '', legacy: false };
}

function normalize(value: unknown): { identity: TelemetryIdentity; legacy: boolean } | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  if (rec.schemaVersion !== 1) return null;
  const { clientId, legacy } = readClientId(rec);
  if (!clientId) return null;
  return {
    legacy,
    identity: {
      schemaVersion: 1,
      clientId,
      alias: String(rec.alias || aliasOf(clientId)).slice(0, 8),
      createdAt: String(rec.createdAt || new Date().toISOString()),
      ...(typeof rec.ingestToken === 'string' && rec.ingestToken
        ? { ingestToken: rec.ingestToken }
        : {}),
    },
  };
}

/** 读身份；不存在/损坏 ⇒ 生成并落盘。 */
export function loadIdentity(): TelemetryIdentity {
  const file = identityPath();
  try {
    if (existsSync(file)) {
      const parsed = normalize(JSON.parse(readFileSync(file, 'utf-8')));
      if (parsed) {
        // ⭐ 旧格式文件（只有 `installId`）⇒ **立刻写回新格式**。
        //   否则每次读都靠 fallback ⇒ 文件永远停在旧格式 ⇒ 改名只做了一半。
        if (parsed.legacy) {
          saveIdentity(parsed.identity);
        }
        return parsed.identity;
      }
    }
  } catch {
    // 损坏 ⇒ 重新生成（不阻断启动）
  }
  const next = createIdentity();
  saveIdentity(next);
  return next;
}

/** 写身份（0600）。 */
export function saveIdentity(identity: TelemetryIdentity): void {
  const file = identityPath();
  mkdirSync(getClawdaoConfigHome(), { recursive: true });
  writeFileSync(file, JSON.stringify(identity, null, 2), { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows 上 chmod 可能失败；不阻断
  }
}

/** 重置匿名身份（新 clientId，旧数据不再关联）。 */
export function resetIdentity(): TelemetryIdentity {
  const next = createIdentity();
  saveIdentity(next);
  return next;
}

/** 测试/命令：仅更新 token。 */
export function setIngestToken(token: string | null): TelemetryIdentity {
  const identity = loadIdentity();
  if (token) identity.ingestToken = token;
  else delete identity.ingestToken;
  saveIdentity(identity);
  return identity;
}
