/**
 * services/__tests__/gatewayError.test.ts —— 错误串「人话化」的守卫（v1.0.34 · plan 117）
 *
 * ⭐ 用户批注（2026-11-13）：「直接显示错误消息就行了，不要把 json 数据都输出来吧，
 *   以为是程序错误」
 *
 * ⇒ 被钉住的行为：
 *   - `[tauri/web] Command "x" failed: HTTP 400 — {"error":"人话"}` ⇒ 只剩「人话」；
 *   - 剥不出来时**原样保留**（宁可多一句技术细节，也不要静默丢掉真因）。
 *
 * @module services/__tests__/gatewayError
 */
import { describe, it, expect } from 'vitest';

import { toUserFacingError, toUserFacingMessage } from '../gatewayError';

describe('toUserFacingError —— 把原始错误串剥成人话', () => {
  it('⭐ command failed + JSON body ⇒ 只留 error 字段（用户批注的那条）', () => {
    const raw =
      '[tauri/web] Command "issue_agent_auto_pair" failed: HTTP 400 — {"error":"贡献者等级不足 (L3及以上才能连接修复终端)"}';
    expect(toUserFacingError(new Error(raw))).toBe('贡献者等级不足 (L3及以上才能连接修复终端)');
  });

  it('⭐ command failed + JSON body ⇒ 不留 JSON / 命令名 / HTTP 码', () => {
    const raw =
      '[tauri/web] Command "issue_agent_list" failed: HTTP 400 — {"error":"设备未配对：请先在「发现 → 反馈」里输入配对码"}';
    const out = toUserFacingError(new Error(raw));
    expect(out).toBe('设备未配对：请先在「发现 → 反馈」里输入配对码');
    expect(out).not.toContain('{"error"');
    expect(out).not.toContain('[tauri/web]');
    expect(out).not.toContain('HTTP 400');
  });

  it('破折号是 ASCII 连字符时也认（不是只有 U+2014）', () => {
    const raw = '[tauri/web] Command "issue_agent_list" failed: HTTP 500 - {"error":"服务端炸了"}';
    expect(toUserFacingError(raw)).toBe('服务端炸了');
  });

  it('body 是 message / msg 字段时同样剥出来', () => {
    expect(toUserFacingError('[tauri/web] Command "x" failed: HTTP 400 — {"message":"换个字段名"}')).toBe('换个字段名');
    expect(toUserFacingError('[tauri/web] Command "x" failed: HTTP 400 — {"msg":"再换个"}')).toBe('再换个');
  });

  it('body 是嵌套形态 {"error":{"message":"…"}} 时剥出内层', () => {
    expect(toUserFacingError('[tauri/web] Command "x" failed: HTTP 400 — {"error":{"message":"嵌套里的话"}}')).toBe(
      '嵌套里的话',
    );
  });

  it('body 不是 JSON ⇒ 留正文，去掉命令名与状态码', () => {
    expect(toUserFacingError('[tauri/web] Command "x" failed: HTTP 502 — upstream is down')).toBe('upstream is down');
  });

  it('body 为空 ⇒ 给一句人话（仍不暴露命令名）', () => {
    const out = toUserFacingError('[tauri/web] Command "x" failed: HTTP 503');
    expect(out).toContain('503');
    expect(out).not.toContain('[tauri/web]');
    expect(out).not.toContain('Command');
  });

  it('⭐ 人话消息里**嵌着** JSON 时，也要把那段 JSON 还原成短句', () => {
    const raw =
      '[tauri/web] 本地服务（sidecar）没起来：端口被占。（gateway 原始回执：{"error":"Invalid token"}）';
    const out = toUserFacingError(raw);
    expect(out).toContain('本地服务（sidecar）没起来');
    expect(out).toContain('Invalid token');
    expect(out).not.toContain('{"error"');
  });

  it('已经是人话的普通错误 ⇒ 原样保留（不加工）', () => {
    expect(toUserFacingError(new Error('票数未达标（15/100），无法直接认领'))).toBe(
      '票数未达标（15/100），无法直接认领',
    );
  });

  it('空 / 非字符串输入 ⇒ 不炸，给一句兜底', () => {
    expect(toUserFacingError(new Error(''))).toBe('未知错误');
    expect(toUserFacingError(undefined)).toBe('未知错误');
    expect(toUserFacingError(null)).toBe('未知错误');
  });

  it('非 Error 的字符串异常也照剥', () => {
    expect(toUserFacingError('[tauri/web] Command "x" failed: HTTP 400 — {"error":"字符串异常"}')).toBe(
      '字符串异常',
    );
  });
});

describe('toUserFacingMessage —— 带前缀的组合', () => {
  it('前缀 + 人话', () => {
    expect(
      toUserFacingMessage(
        '抢单失败',
        new Error('[tauri/web] Command "x" failed: HTTP 400 — {"error":"池子里没有可领的条目"}'),
      ),
    ).toBe('抢单失败：池子里没有可领的条目');
  });
});
