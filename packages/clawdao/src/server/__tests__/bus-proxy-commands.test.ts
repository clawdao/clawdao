/**
 * plan 076 W3 —— **模块总线族**（6 条）+ **远端代理族**（6 条）的守卫。
 *
 * ⭐ 重点断言那些「命名错了就静默失效」的地方：
 *   ① `BusState` / `BusHealth` / `ModuleInfo` **没有** rename_all
 *      ⇒ 字段是 **snake_case**（`module_name` / `reconnect_attempts` /
 *      `last_heartbeat_at` / `possible_events` / `announced_at`）
 *   ② `send_module_event` 的参数是 **`eventType`**（camelCase，Tauri 规则）
 *      —— Rust 侧叫 `event_type`
 *   ③ `RemoteEndpoint` **没有** rename_all ⇒ `api_key` / `timeout_seconds`
 *      是 **snake_case**
 *   ④ 转发时带 `Authorization: Bearer <api_key>`（照搬 Rust）
 *   ⑤ 熔断：60 秒内失败 5 次 ⇒ 打开
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  getModuleBusStatus,
  moduleBusReconnect,
  getBusHealth,
  sendModuleEvent,
  registerModuleConsumer,
  getRegisteredModules,
  __resetModuleBusForTests,
} from '../commands/module-bus';
import {
  remoteProxyAddEndpoint,
  remoteProxyRemoveEndpoint,
  remoteProxyListEndpoints,
  remoteProxyStartServer,
  remoteProxyStopServer,
  remoteProxyGetPort,
  proxyRequest,
  proxyHealth,
  __resetRemoteProxyForTests,
} from '../commands/remote-proxy';

const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-bus-'));
  process.env.CLAWDAO_CONFIG_HOME = tmpRoot;
  __resetModuleBusForTests();
  __resetRemoteProxyForTests();
});

afterEach(() => {
  __resetModuleBusForTests();
  __resetRemoteProxyForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

/* -------------------------------------------------------------- bus 族 */

describe('模块总线族', () => {
  test('⭐ status 的字段是 **camelCase**（Rust 带 rename_all=camelCase）', () => {
    const s = getModuleBusStatus();
    expect(s.moduleName).toBe('clawdao-gateway');
    expect(typeof s.reconnectAttempts).toBe('number');
    expect(s.lastHeartbeatAt).toBeTruthy();
    // ⭐ 不该出现 snake_case 的变体
    expect((s as unknown as Record<string, unknown>).module_name).toBeUndefined();
    expect((s as unknown as Record<string, unknown>).reconnect_attempts).toBeUndefined();
  });

  test('⭐ health 的字段也是 camelCase', () => {
    const h = getBusHealth();
    expect(h.moduleName).toBe('clawdao-gateway');
    expect(typeof h.reconnectAttempts).toBe('number');
    expect((h as unknown as Record<string, unknown>).module_name).toBeUndefined();
  });

  test('⭐ modules 的字段是 camelCase（possibleEvents / announcedAt）', () => {
    const mods = getRegisteredModules();
    expect(mods.length).toBeGreaterThan(0);
    const first = mods[0];
    expect(Array.isArray(first.possibleEvents)).toBe(true);
    expect(typeof first.announcedAt).toBe('string');
    expect((first as unknown as Record<string, unknown>).possible_events).toBeUndefined();
  });

  test('⭐ send_module_event：eventType 为空 ⇒ 报错（参数名是 camelCase）', () => {
    expect(() => sendModuleEvent({ eventType: '' })).toThrow(/eventType/);
    // ⭐ 用 snake_case 的 event_type 不该被当成有效参数
    expect(() => sendModuleEvent({ event_type: 'x' })).toThrow(/eventType/);
  });

  test('send_module_event：正常发送不报错', () => {
    expect(() => sendModuleEvent({ eventType: 'output:gen-ai:chat:message', data: { a: 1 } })).not.toThrow();
  });

  test('register_module_consumer：event / mode 为空 ⇒ 报错', () => {
    expect(() => registerModuleConsumer({ mode: 'x' })).toThrow(/event/);
    expect(() => registerModuleConsumer({ event: 'x' })).toThrow(/mode/);
    expect(() => registerModuleConsumer({ event: 'x', mode: 'y' })).not.toThrow();
  });

  test('⭐ reconnect：恢复连接状态且不抛错', () => {
    const s = moduleBusReconnect();
    expect(s.connected).toBe(true);
    expect(s.announced).toBe(true);
    expect(s.reconnecting).toBe(false);
    expect(s.error).toBeNull();
  });
});

/* --------------------------------------------------------- remote_proxy */

describe('remote_proxy 族', () => {
  const endpoint = {
    id: 'ep1',
    name: '远端模型',
    url: 'http://127.0.0.1:9/v1',
    api_key: 'sk-test',
    timeout_seconds: 5,
    retry_policy: { max_retries: 1 },
    health_check_interval: 30,
    health_check_path: '/health',
  };

  test('⭐ add：id / url 为空 ⇒ 报错', () => {
    expect(() => remoteProxyAddEndpoint({ endpoint: { ...endpoint, id: '' } })).toThrow(/id/);
    expect(() => remoteProxyAddEndpoint({ endpoint: { ...endpoint, url: '' } })).toThrow(/url/);
  });

  test('⭐ add：字段是 snake_case；缺省值照搬 Rust（timeout 60 / health_path /health）', () => {
    remoteProxyAddEndpoint({ endpoint: { id: 'e1', name: 'n', url: 'http://x' } });
    const list = remoteProxyListEndpoints();
    expect(list).toHaveLength(1);
    const ep = list[0];
    // ⭐ Rust `Option<String>` 序列化成 **null**（不是省略，也不是 undefined）
    expect(ep.api_key).toBeNull();
    expect(ep.timeout_seconds).toBe(60);
    expect(ep.health_check_interval).toBe(30);
    expect(ep.health_check_path).toBe('/health');
    // ⭐ 不该出现 camelCase
    expect((ep as unknown as Record<string, unknown>).apiKey).toBeUndefined();
    expect((ep as unknown as Record<string, unknown>).timeoutSeconds).toBeUndefined();
  });

  test('add / remove：端点可增可删', () => {
    remoteProxyAddEndpoint({ endpoint });
    expect(remoteProxyListEndpoints()).toHaveLength(1);
    remoteProxyRemoveEndpoint({ id: 'ep1' });
    expect(remoteProxyListEndpoints()).toHaveLength(0);
  });

  test('⭐ 转发不存在的端点 ⇒ 报错', async () => {
    await expect(proxyRequest('nope', 'POST', '/x')).rejects.toThrow(/not found/);
  });

  test('⭐ 转发时带 Authorization: Bearer <api_key>', async () => {
    remoteProxyAddEndpoint({ endpoint });
    let seenAuth: string | null = null;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? null;
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const r = await proxyRequest('ep1', 'POST', '/v1/chat', { 'X-Test': '1' }, '{"a":1}');
      expect(r.status).toBe(200);
      expect(r.body).toBe('{"ok":true}');
      expect<string | null>(seenAuth).toBe('Bearer sk-test');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('⭐ 熔断：连续失败 5 次 ⇒ 打开（照搬 Rust CircuitBreaker::new(5, 60)）', async () => {
    remoteProxyAddEndpoint({ endpoint });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as unknown as unknown as typeof fetch;
    try {
      for (let i = 0; i < 5; i += 1) {
        await expect(proxyRequest('ep1', 'POST', '/x')).rejects.toThrow(/network down/);
      }
      // 第 6 次 ⇒ 熔断打开
      await expect(proxyRequest('ep1', 'POST', '/x')).rejects.toThrow(/Circuit breaker/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('start_server：端口非法 ⇒ 报错', async () => {
    await expect(remoteProxyStartServer({ port: -1 })).rejects.toThrow(/端口/);
    await expect(remoteProxyStartServer({ port: 99999 })).rejects.toThrow(/端口/);
  });

  test('⭐ start_server：起得来、端口可读、停得掉（幂等）', async () => {
    const port = await remoteProxyStartServer({ port: 0 });
    expect(port).toBeGreaterThan(0);
    expect(remoteProxyGetPort()).toBe(port);
    remoteProxyStopServer();
    expect(remoteProxyGetPort()).toBeNull();
    expect(() => remoteProxyStopServer()).not.toThrow();
  }, 15000);

  test('health：不存在的端点 ⇒ false', async () => {
    expect(await proxyHealth('nope')).toBe(false);
  });
});
