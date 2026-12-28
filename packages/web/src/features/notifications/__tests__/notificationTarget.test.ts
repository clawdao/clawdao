/**
 * features/notifications/__tests__/notificationTarget.test.ts —— 端定向契约镜像（plan 130）
 *
 * ⭐ 这份用例表与 **ddn-hub 服务端** `test/app/service/notice/noticeClientTarget.test.js`
 *   的用例表**一一对应**（同一组 (target, uid) ⇒ 同一组期望）。
 *   ⇒ 两端的判据一旦漂移，至少有一端会红。
 *
 * 钉的是**用户能看见的那条规则**（2026-11-18 批注）：
 *   「只要通知以分发客户端，且客户端 UID 在通知之列就可以」
 * ⛔ 反过来也钉死：**网站向的通知客户端一律不给看**
 *   （上一版按 `category=system` 过滤 ⇒ 官网的 CMS 投稿通知全漏进来 ⇒ 用户批注的那个问题）。
 */
import { describe, it, expect } from 'vitest';

import {
  CLIENT_TARGET_CHANNEL,
  isTargetedToClient,
  normalizeClientUid,
} from '../notificationTarget';

/** 本机客户端标识（CID；= `identity.json` 的 `clientId`）。 */
const UID_A = '11111111-1111-4111-8111-111111111111';
const UID_B = '22222222-2222-4222-8222-222222222222';

describe('notificationTarget —— 端定向契约镜像', () => {
  it('契约常量与服务端一致（渠道名）', () => {
    expect(CLIENT_TARGET_CHANNEL).toBe('client');
  });

  describe('可见性判定', () => {
    it('★ 网站向（没有 target）⇒ 不给看', () => {
      expect(isTargetedToClient({}, UID_A)).toBe(false);
      expect(isTargetedToClient({ target: null }, UID_A)).toBe(false);
      expect(isTargetedToClient(null, UID_A)).toBe(false);
      expect(isTargetedToClient(undefined, UID_A)).toBe(false);
    });

    it('★ 网站向（channels 里没有 client）⇒ 不给看', () => {
      expect(isTargetedToClient({ target: { channels: [ 'website' ] } }, UID_A)).toBe(false);
      expect(isTargetedToClient({ target: { channels: [] } }, UID_A)).toBe(false);
    });

    it('★ 面向客户端 + 名单为空 ⇒ 广播（所有客户端都该看到）', () => {
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [] } }, UID_A)).toBe(true);
      expect(isTargetedToClient({ target: { channels: [ 'client' ] } }, UID_A)).toBe(true);
    });

    it('★ 名单非空 ⇒ 只给名单里的那个客户端', () => {
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [ UID_A ] } }, UID_A)).toBe(true);
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [ UID_A ] } }, UID_B)).toBe(false);
    });

    it('★ 两端都发（website + client）⇒ 客户端看得到', () => {
      expect(
        isTargetedToClient({ target: { channels: [ 'website', 'client' ], clientUids: [ UID_A ] } }, UID_A),
      ).toBe(true);
    });

    it('★ 拿不到合法 UID ⇒ 一律不给（fail-closed）', () => {
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [] } }, null)).toBe(false);
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [] } }, '')).toBe(false);
      expect(isTargetedToClient({ target: { channels: [ 'client' ], clientUids: [] } }, 'not-a-uuid')).toBe(false);
    });

    it('大小写 / 空白不敏感（服务端归一化前也能正确判定）', () => {
      expect(
        isTargetedToClient({ target: { channels: [ 'CLIENT' ], clientUids: [ UID_A.toUpperCase() ] } }, UID_A),
      ).toBe(true);
      expect(
        isTargetedToClient({ target: { channels: [ ' client ' ], clientUids: [ ` ${UID_A} ` ] } }, UID_A),
      ).toBe(true);
    });
  });

  describe('UID 归一化', () => {
    it('合法 UUID ⇒ 小写形态', () => {
      expect(normalizeClientUid(UID_A.toUpperCase())).toBe(UID_A);
      expect(normalizeClientUid(`  ${UID_A}  `)).toBe(UID_A);
    });

    it('非法值 ⇒ null（不是「随便放行」）', () => {
      expect(normalizeClientUid('not-a-uuid')).toBeNull();
      expect(normalizeClientUid('')).toBeNull();
      expect(normalizeClientUid(null)).toBeNull();
      expect(normalizeClientUid(undefined)).toBeNull();
    });
  });
});
