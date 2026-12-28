/**
 * paths-env-hardening.test.ts — v1.0.33 / plan 072
 *
 * 钉住「目录型环境变量被污染时不把状态写到野目录」。
 *
 * ## 背景（实测踩坑）
 *
 * `process.env.X = undefined`（**赋 undefined 值**，不是 delete）在 Node /
 * Bun 里会把环境变量设成**字符串 `"undefined"`**。于是
 * `if (fromEnv && fromEnv.length > 0)` 拦不住它 ⇒ 后面拼出来的路径全部
 * 变成 `undefined/...` —— 一个**相对路径**：
 *
 *   - sidecar 会把自己的 `models.json` / `auth.json` / `agent-server.db`
 *     写进 **CWD 下的 `undefined/`**，真实配置（`~/.clawdao/`）读不到；
 *   - 换个 CWD 就是另一份状态。
 *
 * 真实来源：三个单测的 `afterEach` 写着
 * `process.env.CLAWDAO_CONFIG_HOME = savedClawdaoConfigHome;` ——
 * saved 为 undefined 时就注入了 `"undefined"`。那三处已改成
 * 「有值才写回去」（见 `bus-event-log` / `ws-bus-fallback` /
 * `active-session-state`）。
 *
 * 但**路径解析这一层也必须自己站住**：环境变量是外部输入。
 */
import { describe, expect, test, afterEach } from 'bun:test';
import { getClawdaoConfigHome, getClawdaoHome } from '../paths';

const savedConfig = process.env.CLAWDAO_CONFIG_HOME;
const savedHome = process.env.CLAWDAO_HOME;

afterEach(() => {
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  if (savedHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedHome;
});

describe('目录型环境变量的抗污染', () => {
  test('CLAWDAO_CONFIG_HOME="undefined" ⇒ 当作没设（不得拼出 undefined/…）', () => {
    process.env.CLAWDAO_CONFIG_HOME = 'undefined';
    const p = getClawdaoConfigHome();
    expect(p.startsWith('undefined')).toBe(false);
    expect(p).toContain('.clawdao');
  });

  test('CLAWDAO_CONFIG_HOME="null" ⇒ 同样当作没设', () => {
    process.env.CLAWDAO_CONFIG_HOME = 'null';
    expect(getClawdaoConfigHome().startsWith('null')).toBe(false);
  });

  test('CLAWDAO_CONFIG_HOME="  " ⇒ 空白也当作没设', () => {
    process.env.CLAWDAO_CONFIG_HOME = '   ';
    expect(getClawdaoConfigHome().startsWith('   ')).toBe(false);
  });

  test('合法值照常生效', () => {
    process.env.CLAWDAO_CONFIG_HOME = '/tmp/clawdao-cfg-ok';
    expect(getClawdaoConfigHome()).toBe('/tmp/clawdao-cfg-ok');
  });

  test('CLAWDAO_HOME="undefined" ⇒ 同样不得拼出 undefined/…', () => {
    process.env.CLAWDAO_HOME = 'undefined';
    const p = getClawdaoHome();
    expect(p.startsWith('undefined')).toBe(false);
    expect(p).toContain('ClawDao');
  });
});
