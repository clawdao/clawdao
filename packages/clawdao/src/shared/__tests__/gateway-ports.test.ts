/**
 * 端口解析规则的**纯函数**测试（2026-10-23）。
 *
 * ⭐ 为什么单独一个文件、为什么只测纯函数：
 *   端口的**数值**由 `manifest.json` 钉死（仓库级守卫
 *   `apps/desktop/scripts/__tests__/dev-prod-port-separation.test.mjs` 盯住），
 *   而**用户覆盖层**（`.env*`）是**机器相关**的 ⇒ 断言具体数值会变成
 *   「取决于本机 `.env.local`」⇒ 在别人机器上随机红。
 *   ⇒ 这里只测**规则**（优先级），纯函数 ⇒ 任何机器上结果都一样。
 *
 * ## 规则（与 Rust 侧 `resolve_gateway_port` 逐字一致）
 *
 *   1. `CLAWDAO_GATEWAY_PORT` —— 强制覆盖（两个形态都生效）
 *   2. `CLAWDAO_GATEWAY_PROD_PORT` / `CLAWDAO_GATEWAY_DEV_PORT` —— 按形态
 *   3. 默认（dev ⇒ 5292 / prod ⇒ 5291）
 */
import { describe, expect, it } from 'bun:test';

import {
  DEV_GATEWAY_PORT,
  DEV_GATEWAY_PORT_ENV_VAR,
  GATEWAY_PORT_ENV_VAR,
  PROD_GATEWAY_PORT,
  PROD_GATEWAY_PORT_ENV_VAR,
  isValidPort,
  readPortOverride,
  resolveGatewayPort,
  resolvePortFromEnv,
} from '../gateway-ports';

describe('端口解析规则', () => {
  it('默认：dev ⇒ 开发端口，prod ⇒ 生产端口', () => {
    expect(resolveGatewayPort(true, {})).toBe(DEV_GATEWAY_PORT);
    expect(resolveGatewayPort(false, {})).toBe(PROD_GATEWAY_PORT);
  });

  it('强制覆盖压过形态变量与默认值', () => {
    const env = {
      [GATEWAY_PORT_ENV_VAR]: '19999',
      [DEV_GATEWAY_PORT_ENV_VAR]: '18992',
      [PROD_GATEWAY_PORT_ENV_VAR]: '18991',
    };
    expect(resolveGatewayPort(true, env)).toBe(19999);
    expect(resolveGatewayPort(false, env)).toBe(19999);
  });

  it('形态变量按构建形态选用', () => {
    const env = {
      [DEV_GATEWAY_PORT_ENV_VAR]: '18992',
      [PROD_GATEWAY_PORT_ENV_VAR]: '18991',
    };
    expect(resolveGatewayPort(true, env)).toBe(18992);
    expect(resolveGatewayPort(false, env)).toBe(18991);
  });

  it('没配形态变量时不串台（dev 不会拿到生产端口）', () => {
    const env = { [PROD_GATEWAY_PORT_ENV_VAR]: '18991' };
    expect(resolveGatewayPort(true, env)).toBe(DEV_GATEWAY_PORT);
    expect(resolveGatewayPort(false, env)).toBe(18991);
  });

  it('非法值一律当没设（不猜、不 clamp）', () => {
    for (const bad of ['not-a-port', '0', '', '   ', '70000']) {
      expect(resolveGatewayPort(true, { [DEV_GATEWAY_PORT_ENV_VAR]: bad })).toBe(
        DEV_GATEWAY_PORT,
      );
      expect(readPortOverride({ X: bad }, 'X')).toBeNull();
    }
  });

  it('值两侧的空白会被 trim', () => {
    expect(resolveGatewayPort(true, { [DEV_GATEWAY_PORT_ENV_VAR]: ' 18992 ' })).toBe(
      18992,
    );
  });

  it('显式 override 参数优先于一切', () => {
    const env = { [GATEWAY_PORT_ENV_VAR]: '19999' };
    expect(resolveGatewayPort(false, env, 12345)).toBe(12345);
    // 非法 override ⇒ 当没给 ⇒ 继续往下走。
    expect(resolveGatewayPort(false, env, 0)).toBe(19999);
  });

  it('CLI 的解析：强制覆盖 > PORT（兼容） > 生产端口变量 > 默认', () => {
    expect(resolvePortFromEnv({})).toBe(PROD_GATEWAY_PORT);
    expect(resolvePortFromEnv({ PORT: '18080' })).toBe(18080);
    expect(resolvePortFromEnv({ [PROD_GATEWAY_PORT_ENV_VAR]: '18991' })).toBe(18991);
    expect(
      resolvePortFromEnv({
        [GATEWAY_PORT_ENV_VAR]: '19999',
        PORT: '18080',
        [PROD_GATEWAY_PORT_ENV_VAR]: '18991',
      }),
    ).toBe(19999);
  });

  it('isValidPort 的边界', () => {
    expect(isValidPort(1)).toBe(true);
    expect(isValidPort(65535)).toBe(true);
    expect(isValidPort(0)).toBe(false);
    expect(isValidPort(65536)).toBe(false);
    expect(isValidPort(5291.5)).toBe(false);
  });
});
