/**
 * 「本地端点」标记注入器的单测 —— v1.0.34。
 *
 * ⭐ 这个模块是**唯一**能产出 `localEndpoint: true` 的地方
 *   （见 `services/http/localEndpoint.ts` 的头注）。
 * ⇒ 它错一点点，整个「本地模型能走通」这件事就散架。
 *
 * 守三件事：
 *   ① **识别**：哪些 URL 算「本机」；
 *   ② **注入**：loopback ⇒ 带标记；**非** loopback ⇒ **原样返回**（不加字段）；
 *   ③ **从严**：解析失败 ⇒ 当「不是本地」⇒ 不带标记（拿不准就从严）。
 */
import { describe, expect, it } from 'vitest';

import {
  isLoopbackHost,
  isLoopbackUrl,
  withLocalEndpoint,
} from '../http/localEndpoint';

describe('isLoopbackHost', () => {
  it('G1 认得三种写法（含 IPv6 的方括号形式）', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
  });

  it('G2 公网 / 私网 IP / 别的本机地址都不是 loopback', () => {
    expect(isLoopbackHost('example.com')).toBe(false);
    expect(isLoopbackHost('10.0.0.5')).toBe(false);
    expect(isLoopbackHost('192.168.1.1')).toBe(false);
    expect(isLoopbackHost('127.0.0.1.evil.com')).toBe(false);
  });
});

describe('isLoopbackUrl', () => {
  it('G3 ⭐ loopback URL 认得出（含端口与路径）', () => {
    expect(isLoopbackUrl('http://127.0.0.1:10095/asr')).toBe(true);
    expect(isLoopbackUrl('http://localhost:10095/asr')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:10095/asr')).toBe(true);
  });

  it('G4 ⭐ 公网 URL 不是 loopback', () => {
    expect(isLoopbackUrl('https://api.openai.com/v1/audio/transcriptions')).toBe(false);
    expect(isLoopbackUrl('http://example.com/')).toBe(false);
  });

  it('G5 ⭐ 解析失败 ⇒ **false**（拿不准就从严）', () => {
    expect(isLoopbackUrl('not a url')).toBe(false);
    expect(isLoopbackUrl('')).toBe(false);
  });

  it('G6 ⭐ 非 http(s) 协议不是 loopback（file://127.0.0.1 也不放行）', () => {
    expect(isLoopbackUrl('file:///etc/passwd')).toBe(false);
  });
});

describe('withLocalEndpoint —— 唯一注入点', () => {
  it('G7 ⭐ loopback ⇒ 带标记', () => {
    const req = withLocalEndpoint({ url: 'http://127.0.0.1:10095/asr', method: 'POST' });
    expect(req.localEndpoint).toBe(true);
    expect(req.url).toBe('http://127.0.0.1:10095/asr');
    expect(req.method).toBe('POST');
  });

  it('G8 ⭐ 公网 URL ⇒ **原样返回**（不新增字段 ⇒ 字节形状不变）', () => {
    const input = { url: 'https://api.openai.com/v1/x', method: 'POST' };
    const out = withLocalEndpoint(input);
    expect(out.localEndpoint).toBeUndefined();
    expect('localEndpoint' in out).toBe(false);
    expect(out).toBe(input);
  });

  it('G9 ⭐ 不改原对象（不污染调用方的对象）', () => {
    const input = { url: 'http://127.0.0.1:1/x' };
    const out = withLocalEndpoint(input);
    expect(input).not.toHaveProperty('localEndpoint');
    expect(out).not.toBe(input);
  });
});
