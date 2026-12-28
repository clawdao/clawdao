/**
 * `__tests__/config-out-of-space.test.ts` —— v1.0.38 / plan 168 W1。
 *
 * 覆盖迁移器的三条规则（移动 / 内容相同删源 / 内容不同另存）+ 幂等 +
 * 「白名单之外一个文件都不动」+「目标绝不被覆盖」。
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CONFIG_FILES_TO_MIGRATE,
  MIGRATED_SUBDIR,
  migrateConfigOutOfSpace,
} from '../config-out-of-space';

let base: string;
let home: string;
let configHome: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'cfg-out-'));
  home = join(base, 'ClawDao');
  configHome = join(base, '.clawdao');
  mkdirSync(home, { recursive: true });
  mkdirSync(configHome, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function run() {
  return migrateConfigOutOfSpace({ home, configHome, now: () => 1700000000000 });
}

describe('migrateConfigOutOfSpace', () => {
  test('目标不存在 ⇒ 移动，源消失、目标内容一致', () => {
    writeFileSync(join(home, 'mcpRegistry.json'), '{"servers":[]}', 'utf-8');
    const actions = run();
    expect(actions).toHaveLength(1);
    expect(actions[0].action).toBe('moved');
    expect(existsSync(join(home, 'mcpRegistry.json'))).toBe(false);
    expect(readFileSync(join(configHome, 'mcpRegistry.json'), 'utf-8')).toBe('{"servers":[]}');
  });

  test('⭐ 目标已存在且内容相同 ⇒ 删源，目标原样保留', () => {
    const payload = '{"providers":[]}';
    writeFileSync(join(home, 'providers.json'), payload, 'utf-8');
    writeFileSync(join(configHome, 'providers.json'), payload, 'utf-8');
    const actions = run();
    expect(actions[0].action).toBe('removed-identical');
    expect(existsSync(join(home, 'providers.json'))).toBe(false);
    expect(readFileSync(join(configHome, 'providers.json'), 'utf-8')).toBe(payload);
  });

  test('⭐ 目标已存在且内容不同 ⇒ 绝不覆盖，源另存到 migrated-from-space/', () => {
    writeFileSync(join(home, 'models-store.json'), '{"old":true}', 'utf-8');
    writeFileSync(join(configHome, 'models-store.json'), '{"live":true}', 'utf-8');
    const actions = run();

    expect(actions[0].action).toBe('parked-conflict');
    // 目标**一字未改**
    expect(readFileSync(join(configHome, 'models-store.json'), 'utf-8')).toBe('{"live":true}');
    // 源被另存
    expect(existsSync(join(home, 'models-store.json'))).toBe(false);
    const parked = join(configHome, MIGRATED_SUBDIR, 'models-store.json.1700000000000');
    expect(existsSync(parked)).toBe(true);
    expect(readFileSync(parked, 'utf-8')).toBe('{"old":true}');
  });

  test('⭐ 幂等：第二次跑无动作、无副作用', () => {
    writeFileSync(join(home, 'mcpRegistry.json'), '{"a":1}', 'utf-8');
    expect(run()).toHaveLength(1);
    expect(run()).toHaveLength(0);
    expect(readFileSync(join(configHome, 'mcpRegistry.json'), 'utf-8')).toBe('{"a":1}');
  });

  test('⭐ 白名单之外一个文件都不动', () => {
    const others = [
      'AGENTS.md',
      'README.md',
      'tmp_scan.sh',
      'clawdao.db',
      'models.json',
      'auth.json',
    ];
    for (const n of others) writeFileSync(join(home, n), 'keep', 'utf-8');
    mkdirSync(join(home, 'sessions'), { recursive: true });
    writeFileSync(join(home, 'sessions', 'a.jsonl'), 'keep', 'utf-8');
    mkdirSync(join(home, '.clawdao-uploads'), { recursive: true });
    writeFileSync(join(home, '.clawdao-uploads', 'a.png'), 'keep', 'utf-8');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(join(home, 'config', 'wechat_accounts.json'), 'keep', 'utf-8');

    const actions = run();
    expect(actions).toHaveLength(0);
    for (const n of others) expect(existsSync(join(home, n))).toBe(true);
    expect(existsSync(join(home, 'sessions', 'a.jsonl'))).toBe(true);
    expect(existsSync(join(home, '.clawdao-uploads', 'a.png'))).toBe(true);
    expect(existsSync(join(home, 'config', 'wechat_accounts.json'))).toBe(true);
    // 配置根里也不该凭空多出东西。
    expect(readdirSync(configHome)).toEqual([]);
  });

  test('mcpRegistry.json.bak.* 一并搬走（同样是程序态）', () => {
    writeFileSync(join(home, 'mcpRegistry.json.bak.20261123200125'), '{"bak":1}', 'utf-8');
    const actions = run();
    expect(actions).toHaveLength(1);
    expect(actions[0].name).toBe('mcpRegistry.json.bak.20261123200125');
    expect(existsSync(join(home, 'mcpRegistry.json.bak.20261123200125'))).toBe(false);
    expect(
      existsSync(join(configHome, 'mcpRegistry.json.bak.20261123200125')),
    ).toBe(true);
  });

  test('白名单三个文件一起搬（各走各的规则）', () => {
    for (const n of CONFIG_FILES_TO_MIGRATE) {
      writeFileSync(join(home, n), `{"n":"${n}"}`, 'utf-8');
    }
    // providers.json 目标已存在且内容相同
    writeFileSync(join(configHome, 'providers.json'), '{"n":"providers.json"}', 'utf-8');

    const actions = run();
    const byName = Object.fromEntries(actions.map((a) => [a.name, a.action]));
    expect(byName['mcpRegistry.json']).toBe('moved');
    expect(byName['models-store.json']).toBe('moved');
    expect(byName['providers.json']).toBe('removed-identical');
  });

  test('空间根不存在 ⇒ 不创建任何东西、无动作', () => {
    const actions = migrateConfigOutOfSpace({
      home: join(base, 'nope'),
      configHome,
    });
    expect(actions).toEqual([]);
    expect(readdirSync(configHome)).toEqual([]);
  });

  test('配置根不存在 ⇒ 搬动时自动创建', () => {
    const freshConfig = join(base, 'fresh-config');
    writeFileSync(join(home, 'mcpRegistry.json'), '{"x":1}', 'utf-8');
    const actions = migrateConfigOutOfSpace({ home, configHome: freshConfig });
    expect(actions[0].action).toBe('moved');
    expect(existsSync(join(freshConfig, 'mcpRegistry.json'))).toBe(true);
  });

  test('目录形态的白名单名不碰（只搬普通文件）', () => {
    mkdirSync(join(home, 'providers.json'), { recursive: true });
    writeFileSync(join(home, 'providers.json', 'inner.txt'), 'keep', 'utf-8');
    const actions = run();
    expect(actions).toEqual([]);
    expect(existsSync(join(home, 'providers.json', 'inner.txt'))).toBe(true);
  });
});
