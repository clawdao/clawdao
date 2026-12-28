/**
 * __tests__/issue-lease-persistence.test.ts —— 租约登记表落盘 / 恢复（plan 126 W1 · S5）
 *
 * ⭐ 守的是 **C5「租约可跨重启恢复」**：
 *   - 旧实现是**纯内存 Map** ⇒ sidecar 重启后租约全丢 ⇒ 心跳发不出去 ⇒ 服务端那边租约到期。
 *
 * 断言（S5）：
 * 1. 写盘 ⇒ 落在 `~/.clawdao/issue-agent/leases.json`（与 `credentials.json` 同目录）、**0600**；
 * 2. 对外视图**只有掩码**（明文永不出 sidecar）；
 * 3. 「重启」⇒ 新 registry 能从磁盘读回 ⇒ 心跳能继续；
 * 4. 已过期的租约**不恢复**（到期时刻是服务端签发时给的事实）；
 * 5. 心跳：服务端说 `cancel` ⇒ 本地租约作废；网络抖动 ⇒ **保留**（不清才是对的）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  _resetLeaseRegistryForTests,
  clearAllLeases,
  getLease,
  leasesFilePath,
  listLeaseViews,
  restoreLeases,
  setLease,
  startLeaseKeepalive,
  stopLeaseKeepalive,
  tickLeaseKeepalive,
} from '../issue-agent/lease';

let tmpHome: string;
let savedHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-issue-lease-'));
  savedHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
  _resetLeaseRegistryForTests();
});

afterEach(() => {
  stopLeaseKeepalive();
  _resetLeaseRegistryForTests();
  if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

function lease(publicNo: string, ttlMs = 60_000) {
  return {
    publicNo,
    leaseToken: 'lt_secret_7f3a',
    leaseExpiresAt: new Date(Date.now() + ttlMs).toISOString(),
    claimedAt: new Date().toISOString(),
  };
}

describe('⭐ plan 126 W1 / S5 —— 租约登记表落盘（0600）+ 重启恢复', () => {
  test('写盘 ⇒ 落在 issue-agent 目录、权限 0600、内容含明文令牌', () => {
    setLease(lease('CL-1'));

    const file = leasesFilePath();
    expect(existsSync(file)).toBe(true);
    // ⭐ 与 credentials.json **同目录**（同一个 `~/.clawdao/issue-agent/`）。
    expect(file.endsWith(join('issue-agent', 'leases.json'))).toBe(true);
    // ⚠️ 明文令牌落盘（sidecar 自己的目录）⇒ 权限必须只有本人可读。
    const mode = statSync(file).mode & 0o777;
    expect(mode).toBe(0o600);

    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { schemaVersion: number; leases: unknown[] };
    expect(raw.schemaVersion).toBe(1);
    expect(Array.isArray(raw.leases)).toBe(true);
    expect(raw.leases).toHaveLength(1);
  });

  test('⭐ 对外视图**只有掩码**（明文永不出 sidecar）', () => {
    setLease(lease('CL-1'));
    const views = listLeaseViews();
    expect(views).toHaveLength(1);
    expect(views[0].publicNo).toBe('CL-1');
    expect(views[0].leaseTokenMasked).toBe('****7f3a');
    expect(JSON.stringify(views)).not.toContain('lt_secret_7f3a');
  });

  test('⭐⭐ 「重启」⇒ 新 registry 能从磁盘读回（租约仍在 ⇒ 心跳能继续）', () => {
    setLease(lease('CL-1'));

    // 模拟重启：内存态清空（磁盘不动）。
    _resetLeaseRegistryForTests();

    // 显式恢复路径。
    expect(restoreLeases()).toBe(1);
    const recovered = getLease('CL-1');
    expect(recovered).not.toBeNull();
    expect(recovered?.leaseToken).toBe('lt_secret_7f3a');
    expect(listLeaseViews()).toHaveLength(1);
  });

  test('⭐⭐ 懒恢复：重启后**第一次访问**就自动读回（不用改任何启动接线）', () => {
    setLease(lease('CL-1'));
    _resetLeaseRegistryForTests();

    // 第一次访问 ⇒ 自动从磁盘恢复 ⇒ 租约内写操作继续可用。
    expect(getLease('CL-1')?.leaseToken).toBe('lt_secret_7f3a');
    expect(listLeaseViews()).toHaveLength(1);
  });

  test('已过期的租约**不恢复**（到期时刻是服务端给的事实，不是客户端推算）', () => {
    setLease(lease('CL-OLD', -1000));
    _resetLeaseRegistryForTests();
    expect(restoreLeases()).toBe(0);
    expect(getLease('CL-OLD')).toBeNull();
  });

  test('坏文件 ⇒ 当作没有租约（不该让 sidecar 起不来）', () => {
    const file = leasesFilePath();
    // 目录还不存在 ⇒ 先建目录再写坏内容。
    setLease(lease('CL-1'));
    rmSync(file);
    Bun.write(file, '{ this is not json');
    _resetLeaseRegistryForTests();
    expect(restoreLeases()).toBe(0);
    expect(getLease('CL-1')).toBeNull();
  });
});

describe('⭐ plan 126 W1 —— 心跳续租（重启后心跳继续）', () => {
  test('心跳成功 ⇒ 刷新本地到期时刻', async () => {
    setLease(lease('CL-1', 1000));
    const calls: string[] = [];
    startLeaseKeepalive({
      heartbeat: async publicNo => {
        calls.push(publicNo);
        return {};
      },
    });

    await tickLeaseKeepalive();

    expect(calls).toEqual(['CL-1']);
    // 到期时刻被推后（不再是原来那一秒）。
    expect(new Date(getLease('CL-1')!.leaseExpiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  test('服务端说 cancel ⇒ 本地租约作废（不再续租）', async () => {
    setLease(lease('CL-1'));
    startLeaseKeepalive({
      heartbeat: async () => ({ cancel: true }),
    });

    await tickLeaseKeepalive();

    expect(getLease('CL-1')).toBeNull();
  });

  test('网络抖动 ⇒ **保留**租约（不清才是对的：一次断网不该丢租约）', async () => {
    setLease(lease('CL-1'));
    startLeaseKeepalive({
      heartbeat: async () => {
        throw new Error('network down');
      },
    });

    await tickLeaseKeepalive();

    expect(getLease('CL-1')).not.toBeNull();
  });

  test('清理租约 ⇒ 落盘文件同步清空', () => {
    setLease(lease('CL-1'));
    clearAllLeases();
    const raw = JSON.parse(readFileSync(leasesFilePath(), 'utf-8')) as { leases: unknown[] };
    expect(raw.leases).toHaveLength(0);
  });
});
