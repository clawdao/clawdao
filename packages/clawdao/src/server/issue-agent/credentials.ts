/**
 * issue-agent/credentials.ts —— 修复终端设备令牌（plan 099 / Phase 3）
 *
 * ⚠️ 与用户登录态**分离**：这是 `cld_...` 设备令牌，scope 只有 issue 操作；
 *    用户 JWT 永不落到 sidecar 文件。文件 0600，可轮换/吊销。
 *
 * @module server/issue-agent/credentials
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';

export interface IssueAgentCredentials {
  schemaVersion: 1;
  serverUrl: string;
  deviceId: string;
  deviceName: string;
  deviceToken: string;
  agentRole: 'issue-triage' | 'issue-fixer' | 'both';
  capabilities: string[];
  repoScopes: string[];
  pairedAt: string;
}

export function issueAgentDir(): string {
  return join(getClawdaoConfigHome(), 'issue-agent');
}

export function credentialsPath(): string {
  return join(issueAgentDir(), 'credentials.json');
}

export function loadCredentials(): IssueAgentCredentials | null {
  try {
    const file = credentialsPath();
    if (!existsSync(file)) return null;
    const rec = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    if (rec.schemaVersion !== 1 || typeof rec.deviceToken !== 'string' || !rec.deviceToken) return null;
    return {
      schemaVersion: 1,
      serverUrl: String(rec.serverUrl || 'https://limschain.com').replace(/\/+$/, ''),
      deviceId: String(rec.deviceId || ''),
      deviceName: String(rec.deviceName || ''),
      deviceToken: rec.deviceToken,
      agentRole: rec.agentRole === 'issue-triage' || rec.agentRole === 'issue-fixer' ? rec.agentRole : 'both',
      capabilities: Array.isArray(rec.capabilities) ? rec.capabilities.map(String) : [ 'triage', 'fix' ],
      repoScopes: Array.isArray(rec.repoScopes) ? rec.repoScopes.map(String) : [ 'clawdao' ],
      pairedAt: String(rec.pairedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveCredentials(next: IssueAgentCredentials): void {
  mkdirSync(issueAgentDir(), { recursive: true });
  writeFileSync(credentialsPath(), JSON.stringify(next, null, 2), { mode: 0o600 });
  try {
    chmodSync(credentialsPath(), 0o600);
  } catch {
    // Windows 上可能失败；不阻断
  }
}

export function clearCredentials(): void {
  try {
    if (existsSync(credentialsPath())) unlinkSync(credentialsPath());
  } catch {
    // ignore
  }
}

/** 状态展示：**永远不返回 token 明文**。 */
export function credentialsStatus(): Record<string, unknown> {
  const cred = loadCredentials();
  if (!cred) return { paired: false };
  return {
    paired: true,
    serverUrl: cred.serverUrl,
    deviceId: cred.deviceId,
    deviceName: cred.deviceName,
    agentRole: cred.agentRole,
    capabilities: cred.capabilities,
    repoScopes: cred.repoScopes,
    pairedAt: cred.pairedAt,
  };
}
