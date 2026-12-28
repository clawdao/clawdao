/**
 * plan 076 W3 —— **agent 运行时辅助**（get_available_port / detect_agent /
 * ping_local_service）的守卫。
 *
 * ⭐ 三条都是**可观测的真实行为**（端口真的能 bind、命令真的能找到、TCP 真的通）
 *   ⇒ 测试不 mock，直接验真实结果。
 */

import { describe, expect, test } from 'bun:test';
import { createServer } from 'net';

import {
  getAvailablePort,
  detectAgent,
  pingLocalService,
} from '../commands/agent-utils';

describe('get_available_port', () => {
  test('⭐ 返回一个**真的能 bind** 的端口', async () => {
    const port = await getAvailablePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThanOrEqual(65535);
    // 真的 bind 一下 ⇒ 证明它空闲
    await new Promise<void>((resolve, reject) => {
      const s = createServer();
      s.once('error', reject);
      s.listen(port, '127.0.0.1', () => s.close(() => resolve()));
    });
  });
});

describe('detect_agent', () => {
  test('⭐ 找得到 PATH 上的命令', () => {
    expect(detectAgent({ command: 'node' })).toBe(true);
  });

  test('找不到的命令 ⇒ false', () => {
    expect(detectAgent({ command: 'definitely-not-a-real-binary-xyz' })).toBe(false);
  });

  test('空命令 ⇒ false', () => {
    expect(detectAgent({ command: '' })).toBe(false);
  });
});

describe('ping_local_service', () => {
  test('⭐ 真的服务 ⇒ true', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await pingLocalService({ url: `127.0.0.1:${port}` })).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('没人在听 ⇒ false（不抛错）', async () => {
    expect(await pingLocalService({ url: '127.0.0.1:1' })).toBe(false);
  });

  test('⭐ URL 格式不对 ⇒ 报错（不是 false）', async () => {
    await expect(pingLocalService({ url: 'not-a-url' })).rejects.toThrow(
      /Invalid URL format/,
    );
    await expect(pingLocalService({ url: '127.0.0.1:abc' })).rejects.toThrow(
      /Invalid port in URL/,
    );
  });
});
