/**
 * plan 076 W3 —— **pi gateway 族**的守卫。
 *
 * ⭐ 重点是**两个代理的路径白名单**（照搬 Rust `commands/gateway.rs`）：
 * - `gateway_prompt`：只允许 `/api/employee/<id>/prompt`
 * - `gateway_post`：只允许 `/api/ask-user-question/answer`、`/api/cancel`、
 *   `/api/approval/<id>`（id 不能含 `/` `?` `#`，且 `gate` 不是 id）
 *
 * ⭐ 白名单漏一条 = 「confused deputy 代理」⇒ 能替用户干 sidecar 的**任意**事。
 */

import { describe, expect, test } from 'bun:test';

import {
  isAllowedProxyPath,
  gatewayPost,
  gatewayPrompt,
  gatewayStart,
  gatewayStatus,
} from '../commands/gateway';

describe('pi_gateway 状态', () => {
  test('start / status 报「运行中」（sidecar 自己就是 gateway）', () => {
    const s = gatewayStart();
    expect(s.status).toBe('running');
    expect(typeof s.port).toBe('number');
    expect(typeof s.hostname).toBe('string');
    expect(gatewayStatus().status).toBe('running');
  });

  // ⭐⭐ `gateway_get_token` 已**归原生能力**（Rust `GatewayService::get_token()`）
  //   ⇒ TS 侧**不再实现**（2026-10-22 修的真 bug：前端为拿 token 去拿 token
  //   ⇒ **自依赖死循环** ⇒ 桌面端白屏 / 浏览器端 Out of Memory）
  //   ⇒ 这里**不能**再测 TS 实现 ⇒ 原来的用例随实现一起删除。
});

describe('⭐ is_allowed_proxy_path（gateway_post 的白名单）', () => {
  test('允许的三类', () => {
    expect(isAllowedProxyPath('/api/ask-user-question/answer')).toBe(true);
    expect(isAllowedProxyPath('/api/cancel')).toBe(true);
    expect(isAllowedProxyPath('/api/approval/abc-123')).toBe(true);
  });

  test('拒绝的：gate 不是 id、含分隔符/查询串/片段、空 id、其它路由', () => {
    expect(isAllowedProxyPath('/api/approval/gate')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a/b')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a?x=1')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/a#f')).toBe(false);
    expect(isAllowedProxyPath('/api/approval/')).toBe(false);
    expect(isAllowedProxyPath('/api/anything-else')).toBe(false);
    expect(isAllowedProxyPath('/api/employee/x/prompt')).toBe(false);
  });
});

describe('⭐ 代理的路径校验（不合规 ⇒ 拒，不发请求）', () => {
  test('gateway_prompt：只允许 /api/employee/<id>/prompt', async () => {
    await expect(gatewayPrompt({ path: '/api/ceo/prompt', body: '{}' })).rejects.toThrow(
      /path not allowed/,
    );
    await expect(gatewayPrompt({ path: '/api/employee/x/tools', body: '{}' })).rejects.toThrow(
      /path not allowed/,
    );
  });

  test('gateway_post：不在白名单 ⇒ 拒', async () => {
    await expect(gatewayPost({ path: '/api/anything', body: '{}' })).rejects.toThrow(
      /path not allowed/,
    );
  });
});
