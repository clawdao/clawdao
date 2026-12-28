/**
 * `commands/aigc-service-port.ts` 的单测（v1.0.37 / plan 150）。
 *
 * 守的是「本地模型服务的端口归属判定」这条**唯一**判据：
 *   ① 参数里注入了 `${PORT}` ⇒ 端口**已知**（sidecar 分配的那个）；
 *   ② 没注入 ⇒ 端口**未知** ⇒ 从 stdout 发现；
 *   ③ stdout 分片跨 chunk 也能解析（真实 stdout 就是分片的）；
 *   ④ 噪声行不误判（宁可不知道，也不要猜错端口）。
 *
 * 背景（2026-11-25 用户现场）：服务明明跑在 `http://127.0.0.1:53387`，
 * 前端却去连写死的 `10095` ⇒ 每次开麦都报「本地语音识别服务未启动」。
 */
import { describe, expect, test } from 'bun:test';

import {
  PORT_PLACEHOLDER,
  createServicePortParser,
  parseServicePort,
  usesPortPlaceholder,
} from '../commands/aigc-service-port';

describe('usesPortPlaceholder —— 端口归属判定', () => {
  test('① ⭐ 参数里注入了 ${PORT} ⇒ 端口已知', () => {
    expect(
      usesPortPlaceholder('_aienv/bin/python', ['funasr_http_bridge.py', '--port', PORT_PLACEHOLDER]),
    ).toBe(true);
  });

  test('② ⭐ entry 里带 ${PORT} 也算注入', () => {
    expect(usesPortPlaceholder(`server${PORT_PLACEHOLDER}`, [])).toBe(true);
  });

  test('③ ⭐ 没注入 ⇒ 端口未知（进程自选端口，如 AIGCPanel 的 launcher 二进制）', () => {
    expect(usesPortPlaceholder('launcher', [])).toBe(false);
    expect(
      usesPortPlaceholder('_aienv/bin/python', ['funasr_http_bridge.py', '--port', '10095']),
    ).toBe(false);
  });

  test('④ 空参数不炸', () => {
    expect(usesPortPlaceholder('', [])).toBe(false);
    expect(usesPortPlaceholder('x', [])).toBe(false);
  });
});

describe('parseServicePort —— 从一行输出里解析端口', () => {
  test('⑤ ⭐ 解析桥接自报的端口', () => {
    expect(parseServicePort('[FunASR Bridge] Port=53387 Model=/x/y')).toBe(53387);
  });

  test('⑥ ⭐ 解析「Serving on http://127.0.0.1:PORT」', () => {
    expect(parseServicePort('[FunASR Bridge] Serving on http://127.0.0.1:53387 (multi-threaded)')).toBe(
      53387,
    );
  });

  test('⑦ ⭐ 解析「listening on port N」', () => {
    expect(parseServicePort('server listening on port 8080')).toBe(8080);
  });

  test('⑧ ⭐ 噪声行不误判（端口未知就返回 null）', () => {
    expect(parseServicePort('模型服务已启动（pid 33763, port null）')).toBeNull();
    expect(parseServicePort('rtf_avg: 0.083: 100%')).toBeNull();
    expect(parseServicePort('')).toBeNull();
    expect(parseServicePort('  ')).toBeNull();
  });

  test('⑨ 越界的端口号不认', () => {
    expect(parseServicePort('Port=99999')).toBeNull();
    expect(parseServicePort('Port=0')).toBeNull();
  });
});

describe('createServicePortParser —— 行缓冲（stdout 分片）', () => {
  test('⑩ ⭐⭐ 一行跨 chunk 也能解析出来', () => {
    const found: number[] = [];
    const feed = createServicePortParser((p) => found.push(p));

    feed('[FunASR Bridge] Po'); // 半行
    expect(found).toEqual([]); // ⭐ 不能提前报一个半截的端口
    feed('rt=53'); // 继续
    expect(found).toEqual([]);
    feed('387\n'); // 行尾
    expect(found).toEqual([53387]);
  });

  test('⑪ 一次喂进多行 ⇒ 逐行解析', () => {
    const found: number[] = [];
    const feed = createServicePortParser((p) => found.push(p));
    feed('a\n[FunASR Bridge] Port=1234\nb\n');
    expect(found).toEqual([1234]);
  });

  test('⑫ 空 chunk 不炸', () => {
    const found: number[] = [];
    const feed = createServicePortParser((p) => found.push(p));
    feed('');
    feed('\n');
    expect(found).toEqual([]);
  });

  test('⑬ ⭐ 端口已发现后仍能继续发现（调用方自行去重）', () => {
    const found: number[] = [];
    const feed = createServicePortParser((p) => found.push(p));
    feed('Port=1111\n');
    feed('Serving on http://127.0.0.1:2222\n');
    expect(found).toEqual([1111, 2222]);
  });
});
