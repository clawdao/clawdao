/**
 * alwaysApproveSync.test.ts — v1.0.33：「始终授权」🔓 实时同步的渲染层守卫
 *
 * ## 防的是什么
 *
 * 用户实测（2026-10-25）：**「授权是选中状态，但是仍然提示没有开启「始终授权」」**。
 *
 * 取证（`~/ClawDao/sessions/ceo/ceo-1792902787233-1.jsonl`）：
 *   - 07:09:30Z / 07:10:33Z / 07:11:36Z ⇒ 三次「审批超时（60s 无响应）」
 *     ⇒ 第 3 次熔断 ⇒ CEO 回话「请开启始终授权」
 *   - 08:50:25Z 用户发**新回合** ⇒ 第一次 bash **+1ms** 就成功
 *     ⇒ 新回合的授权是好的 ⇒ **开关本身没坏** ⇒ 断链点是**时序**
 *
 * ⇒ 修复 = 渲染层点开关时**立刻**把意图送到 sidecar
 *   （`POST /api/approval/always-approve`）⇒ **当前回合**就放行。
 *
 * ⇒ 本守卫盯住三件事：
 *   ① sessionKey 归一（前端手里是各种形态，sidecar 只认 `clawdao:<owner>:<id>`）
 *   ② 同步函数的契约（失败不抛、不阻塞 UI）
 *   ③ **三个**开关入口都接上了同步（🔓 按钮 ×2 + `/approve` 命令）
 *
 * ⭐ ③ 用**静态扫描**而不是组件渲染 —— 组件级要 mock 巨大的 `ceo-chat.tsx`，
 *   而扫描能覆盖「新增一个入口却忘了同步」这种最可能的回归。
 *   ⇒ 但扫描器**必须自证**（能看见已接通的调用点），否则它可能恒绿。
 */
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const postSidecarJsonMock = vi.fn();

vi.mock('../../http/sidecarPost', () => ({
  postSidecarJson: (...args: unknown[]) => postSidecarJsonMock(...args),
}));

import { alwaysApproveSessionKey } from '../../session/sessionIdentity';
import { syncAlwaysApprove, ALWAYS_APPROVE_ENDPOINT } from '../alwaysApproveSync';

const WEB_SRC = resolve(import.meta.dirname, '../../..');

function readSrc(rel: string): string {
  return readFileSync(resolve(WEB_SRC, rel), 'utf-8');
}

/** 去掉注释再数（注释里的调用点不算接线）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/**
 * ⭐ 去掉 **import 语句**。
 *
 * 为什么必须去：`import { setSessionAlwaysApprove } from '...'` 这一行里
 * 也有那个标识符 ⇒ 不去 import 会把「1 个调用点」数成「2 个」
 * ⇒ 判据 `同步数 ≥ 开关数` 会**假红**（第一版就踩了这个：
 *   runSlashCommand.ts 报「4 处开关 vs 3 处同步」⇒ 实际是 2 处开关 vs 2 处同步）。
 */
function stripImports(src: string): string {
  return src.replace(/import\s+[\w*\s{},]*\s+from\s+['"][^'"]*['"];?/g, '');
}

/** 数某个标识符**被调用**的次数（按标识符边界 + 排除 import）。 */
function countCalls(src: string, ident: string): number {
  const re = new RegExp(`\\b${ident}\\s*\\(`, 'g');
  return (stripImports(src).match(re) ?? []).length;
}

beforeEach(() => {
  postSidecarJsonMock.mockReset();
});

describe('① sessionKey 归一（前端唯一入口）', () => {
  test('CEO 会话 id ⇒ clawdao:ceo:<id>', () => {
    expect(alwaysApproveSessionKey('ceo-1792902787233-1')).toBe('clawdao:ceo:ceo-1792902787233-1');
    expect(alwaysApproveSessionKey('clawdao:ceo:ceo-1792902787233-1')).toBe('clawdao:ceo:ceo-1792902787233-1');
  });

  test('员工会话 id ⇒ clawdao:employee:<id>（已是该形态的**原样透传**）', () => {
    expect(alwaysApproveSessionKey('clawdao:employee:abc-123')).toBe('clawdao:employee:abc-123');
    expect(alwaysApproveSessionKey('abc-123')).toBe('clawdao:employee:abc-123');
  });

  test('规范形态原样透传 / 空值安全', () => {
    expect(alwaysApproveSessionKey('clawdao:session:xyz')).toBe('clawdao:session:xyz');
    expect(alwaysApproveSessionKey('')).toBe('');
    expect(alwaysApproveSessionKey(null)).toBe('');
    expect(alwaysApproveSessionKey(undefined)).toBe('');
  });

  test('⭐ 与 sidecar 的 key 规则一致（ CEO 双前缀不能被 strip 掉）', () => {
    // sidecar：`employeeIdToSessionKey('ceo:ceo-1792902787233-1')` ⇒ 'clawdao:ceo:ceo-1792902787233-1'
    // 前端：`toCeoSessionKey('ceo-1792902787233-1')` ⇒ 同一个值
    // ⇒ 两端必须完全一致，否则同步会打到不存在的会话上。
    expect(alwaysApproveSessionKey('ceo-1792902787233-1')).toBe('clawdao:ceo:ceo-1792902787233-1');
  });
});

describe('② syncAlwaysApprove 的契约', () => {
  test('成功 ⇒ true，且打到真端点', async () => {
    postSidecarJsonMock.mockResolvedValue({ ok: true, status: 200 });
    await expect(syncAlwaysApprove('clawdao:ceo:x', true)).resolves.toBe(true);
    expect(postSidecarJsonMock).toHaveBeenCalledWith(
      ALWAYS_APPROVE_ENDPOINT,
      { sessionKey: 'clawdao:ceo:x', always: true },
    );
  });

  test('⭐ 失败 ⇒ 返回 false 且**不抛**（UI 的本地状态已经更新了）', async () => {
    postSidecarJsonMock.mockResolvedValue({ ok: false, status: 500 });
    await expect(syncAlwaysApprove('clawdao:ceo:x', true)).resolves.toBe(false);
  });

  test('⭐ 异常 ⇒ 返回 false 且**不抛**', async () => {
    postSidecarJsonMock.mockRejectedValue(new Error('network down'));
    await expect(syncAlwaysApprove('clawdao:ceo:x', false)).resolves.toBe(false);
  });

  test('没有 sessionKey ⇒ 不发请求', async () => {
    await expect(syncAlwaysApprove('', true)).resolves.toBe(false);
    expect(postSidecarJsonMock).not.toHaveBeenCalled();
  });
});

describe('⭐⭐⭐ ③ 三个开关入口都必须接上同步', () => {
  /**
   * 每个入口：{文件, 开关 action 名}
   *
   * 判据 = **同步调用数 ≥ 开关调用数**。
   * ⇒ 新增一个 toggle 却忘了同步 ⇒ 立刻红。
   */
  const ENTRIES: Array<{ file: string; toggles: string[] }> = [
    { file: 'stage/components/ceo-chat.tsx', toggles: ['setCeoAlwaysApprove'] },
    { file: 'components/SessionPanel/index.tsx', toggles: ['setSessionAlwaysApprove'] },
    { file: 'services/chat/runSlashCommand.ts', toggles: ['setCeoAlwaysApproveAction', 'setSessionAlwaysApprove'] },
  ];

  test('每个入口的同步调用数 ≥ 开关调用数', () => {
    for (const entry of ENTRIES) {
      const src = stripComments(readSrc(entry.file));
      const toggleCount = entry.toggles.reduce((n, t) => n + countCalls(src, t), 0);
      const syncCount = countCalls(src, 'syncAlwaysApprove');
      expect(
        syncCount,
        `${entry.file}：有 ${toggleCount} 处开关切换，但只有 ${syncCount} 处同步 ` +
          '⇒ 漏了「实时同步」⇒ 用户点了开关，当前回合仍会被审批门拦（用户实测）',
      ).toBeGreaterThanOrEqual(toggleCount);
    }
  });

  test('⭐ 反向对照：扫描器必须能看见**已接通**的调用点（否则上面恒绿）', () => {
    // 扫描器坏了 ⇒ 「没接同步」的结论全部不可信 ⇒ 先查扫描器。
    for (const entry of ENTRIES) {
      const src = stripComments(readSrc(entry.file));
      expect(
        countCalls(src, 'syncAlwaysApprove'),
        `扫描器坏了：连已接通的 ${entry.file} 都找不到 syncAlwaysApprove`,
      ).toBeGreaterThan(0);
    }
  });

  test('⭐ 端点路径与 sidecar 注册的一致（拼错路径 = 静默失败）', () => {
    // sidecar：`routes/approval.ts` 注册的是 `/api/approval/always-approve`。
    const sidecarRoute = readSrc(
      resolve(WEB_SRC, '../../clawdao/src/server/routes/approval.ts'),
    );
    expect(
      sidecarRoute.includes(`'${ALWAYS_APPROVE_ENDPOINT}'`),
      `sidecar 没注册 ${ALWAYS_APPROVE_ENDPOINT} ⇒ 前端同步会 404`,
    ).toBe(true);
  });
});
