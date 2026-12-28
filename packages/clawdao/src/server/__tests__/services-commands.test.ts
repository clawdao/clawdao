/**
 * plan 076 W3 —— **第三方服务清单**族（services_*）的守卫。
 *
 * ⭐ 盯的是四件容易做错的：
 * 1. **路径护栏**：服务名 / 文件名含 `/` 或 `..` ⇒ 拒（Rust 侧同）。
 * 2. `list_services` 的 `status` **恒为 `stopped`**（只读文件、不查进程）。
 * 3. `remove_service`：先试 `<name>.json`，再**大小写不敏感**匹配；都没有 ⇒ false。
 * 4. ⭐ `probe_service_url` 的健康判定：**`2xx` 或 `401` 都算活着**
 *    （401 = 服务在、只是要令牌）—— 这条最容易写错。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  addService,
  listServices,
  removeService,
  probeServiceUrl,
  urlHostSlug,
} from '../commands/services';

const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;

function servicesDir(): string {
  return join(process.env.CLAWDAO_CONFIG_HOME!, 'services');
}

beforeEach(() => {
  process.env.CLAWDAO_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'clawdao-svc-'));
});

afterEach(() => {
  rmSync(process.env.CLAWDAO_CONFIG_HOME!, { recursive: true, force: true });
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

describe('services 族', () => {
  test('add → list → remove', () => {
    const added = addService({
      req: {
        manifestJson: JSON.stringify({ name: 'hermes', version: '1.2.3', port: 9000 }),
      },
    });
    expect(added.success).toBe(true);
    expect(added.name).toBe('hermes');
    expect(added.path).toContain('hermes.json');

    const list = listServices();
    expect(list.length).toBe(1);
    expect(list[0].name).toBe('hermes');
    expect(list[0].version).toBe('1.2.3');
    expect(list[0].port).toBe(9000);
    // ⭐ 状态恒为 stopped（只读文件、不查进程）
    expect(list[0].status).toBe('stopped');
    expect(list[0].hostname).toBe('127.0.0.1');
    expect(list[0].pid).toBeNull();

    expect(removeService({ name: 'hermes' })).toBe(true);
    expect(listServices().length).toBe(0);
  });

  test('⭐ 路径护栏：名字含 / 或 .. ⇒ 拒', () => {
    expect(() =>
      addService({ req: { manifestJson: JSON.stringify({ name: 'a/b' }) } }),
    ).toThrow(/invalid service name/);
    expect(() =>
      addService({ req: { manifestJson: JSON.stringify({ name: '..' }) } }),
    ).toThrow(/invalid service name/);
    expect(() => removeService({ name: '../x' })).toThrow(/invalid name/);
  });

  test('manifest 缺 name ⇒ 报错；JSON 坏了 ⇒ 报错', () => {
    expect(() => addService({ req: { manifestJson: JSON.stringify({ version: '1' }) } })).toThrow(
      /missing required key 'name'/,
    );
    expect(() => addService({ req: { manifestJson: '{ 坏了' } })).toThrow(/not valid JSON/);
  });

  test('⭐ remove：先试 <name>.json，再大小写不敏感匹配；都没有 ⇒ false', () => {
    mkdirSync(servicesDir(), { recursive: true });
    writeFileSync(join(servicesDir(), 'My-Svc.json'), JSON.stringify({ name: 'my-svc' }));
    expect(removeService({ name: 'my-svc' })).toBe(true);
    expect(listServices().length).toBe(0);

    expect(removeService({ name: 'nothing-here' })).toBe(false);
  });

  test('目录不存在 ⇒ list 返回空数组', () => {
    rmSync(servicesDir(), { recursive: true, force: true });
    expect(listServices()).toEqual([]);
  });
});

describe('url_host_slug（Rust url_host_slug 的逐字镜像）', () => {
  test('去协议 / 去路径 / 取第一段标签', () => {
    expect(urlHostSlug('https://hermes.example.com')).toBe('hermes');
    expect(urlHostSlug('http://hermes.example.com/api')).toBe('hermes');
    expect(urlHostSlug('ws://a.b.c')).toBe('a');
    expect(urlHostSlug('hermes.example.com:8080')).toBe('hermes');
  });

  test('非字母数字 ⇒ 换成短横并去首尾', () => {
    expect(urlHostSlug('https://my_service.example.com')).toBe('my-service');
  });
});

describe('probe_service_url', () => {
  test('⭐ 连不上 ⇒ healthy=false + 错误信息', async () => {
    const r = await probeServiceUrl({ req: { url: 'http://127.0.0.1:1', bearerToken: null } });
    expect(r.healthy).toBe(false);
    expect(r.status).toBeNull();
    expect(r.error).toContain('failed');
  });

  test('⭐ 401 也算「活着」（服务在、只是要令牌）', async () => {
    // 起一个只会回 401 的本地服务。
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response('unauthorized', { status: 401 }),
    });
    try {
      const r = await probeServiceUrl({
        req: { url: `http://127.0.0.1:${server.port}`, bearerToken: 'super-secret-token' },
      });
      expect(r.healthy).toBe(true);
      expect(r.status).toBe(401);
      expect(r.derivedName).toBeTruthy();
      // ⭐ 推导出的 manifest **不含令牌本身**，只给 env 变量名提示
      expect(r.derivedManifest).not.toContain('super-secret-token');
      expect(r.derivedManifest).toContain('authTokenEnv');
    } finally {
      server.stop(true);
    }
  });

  test('非 2xx（如 500）⇒ 不健康', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('boom', { status: 500 }) });
    try {
      const r = await probeServiceUrl({
        req: { url: `http://127.0.0.1:${server.port}`, bearerToken: null },
      });
      expect(r.healthy).toBe(false);
      expect(r.error).toContain('health check returned 500');
    } finally {
      server.stop(true);
    }
  });
});
