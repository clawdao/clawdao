/**
 * plan 090 守卫 G1/G2/G3 —— **Tauri 事件面只有一个出口**。
 *
 * ## 盯的是什么
 *
 * 2026-11-05 用户实测：桌面端起在本机、另开浏览器访问 `:6001` ⇒ 连弹
 * 「未捕获异常 / Promise 拒绝」，栈顶 `listen → transformCallback`
 * （`window.__TAURI_INTERNALS__` 在浏览器里是 undefined）。
 * 根因：**24 个源码文件**直接 `import … from '@tauri-apps/api/event'`。
 *
 * 本文件守住三条不变量：
 *   1. **G1** 非测试源码里 `@tauri-apps/api/event` 只许出现在 `services/tauri.ts`；
 *   2. **G2** 浏览器形态 `listen / emit / emitTo` **可用且不抛**（同页总线往返，
 *      `unlisten` 真实生效）—— 不许退化成静默 no-op；
 *   3. **G3** 桌面形态**原样转发**原生实现（参数逐字），且**不**再本地派发一遍
 *      （否则同一窗口会收到两次）。
 *
 * ⚠️ 静态判据必须先剥注释再匹配（本仓已踩过三次：Δ155 / Δ164 / fix-39）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

import { listSourceFiles } from '../../test-utils/sourceFiles';
import { stripSourceComments } from '../../test-utils/stripSourceComments';

/** 允许直连 `@tauri-apps/api/event` 的文件（相对 `src/`）。 */
const ALLOWED = new Set(['services/tauri.ts', 'test-utils/tauri-mock.ts']);

const FORCE_WEB = '__CLAWDAO_FORCE_WEB_MODE__';

function setForceWeb(on: boolean): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (on) g[FORCE_WEB] = '1';
  else delete g[FORCE_WEB];
}

// ── 原生实现（tauri 形态应当原样转发到这里）─────────────────────────────
const nativeListen = vi.fn();
const nativeEmit = vi.fn();
const nativeEmitTo = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => nativeListen(...args),
  emit: (...args: unknown[]) => nativeEmit(...args),
  emitTo: (...args: unknown[]) => nativeEmitTo(...args),
}));

const SRC = resolve(__dirname, '..', '..');

describe('G1 非测试源码：事件 API 只有一条路', () => {
  const files = listSourceFiles(SRC, { includeTests: false });

  it('⭐ 判据非空转：被扫到的源码文件足够多，且抽象层自己确实在用 event', () => {
    expect(files.length).toBeGreaterThan(300);

    const abstraction = readFileSync(resolve(SRC, 'services/tauri.ts'), 'utf8');
    // 抽象层**必须**真的 import 了原生 event（否则本组断言会「因为没人用」而恒绿）。
    expect(stripSourceComments(abstraction)).toMatch(/@tauri-apps\/api\/event/);
  });

  it('⭐ 除 allowlist 外，没有任何文件 import @tauri-apps/api/event', () => {
    const violations: string[] = [];

    for (const file of files) {
      const rel = relative(SRC, file).split(sep).join('/');
      if (ALLOWED.has(rel)) continue;

      const code = stripSourceComments(readFileSync(file, 'utf8'));
      if (/@tauri-apps\/api\/event/.test(code)) {
        violations.push(rel);
      }
    }

    expect(violations).toEqual([]);
  });

  it('⭐ 事件 API 的消费者改成从抽象层取（不是「不用了」）', () => {
    const code = stripSourceComments(
      readFileSync(resolve(SRC, 'hooks/useSTT.ts'), 'utf8'),
    );
    // 正向：确实还订阅着 avatar:speak（删掉就该红 —— 那才是真回归）
    expect(code).toMatch(/listen\(['"]avatar:speak['"]/);
    expect(code).toMatch(/from ['"]@\/services\/tauri['"]/);
  });
});

describe('G2 浏览器形态：事件可用、不抛、unlisten 生效', () => {
  beforeEach(() => {
    vi.resetModules();
    nativeListen.mockReset();
    nativeEmit.mockReset();
    nativeEmitTo.mockReset();
    setForceWeb(true);
  });

  afterEach(() => {
    setForceWeb(false);
  });

  it('⭐⭐ listen + emit 同页往返；envelope 形状与原生一致', async () => {
    const tauri = await import('../tauri');

    const received: Array<{ event: string; id: number; payload: unknown }> = [];
    const unlisten = await tauri.listen<{ n: number }>('demo:event', (e) => {
      received.push(e);
    });

    await tauri.emit('demo:event', { n: 1 });
    expect(received).toHaveLength(1);
    expect(received[0].event).toBe('demo:event');
    expect(received[0].payload).toEqual({ n: 1 });
    expect(typeof received[0].id).toBe('number');

    // ⭐ 浏览器形态**不得**碰原生（碰了就是 `transformCallback` 那个 TypeError）
    expect(nativeListen).not.toHaveBeenCalled();
    expect(nativeEmit).not.toHaveBeenCalled();

    unlisten();
    await tauri.emit('demo:event', { n: 2 });
    expect(received).toHaveLength(1);
  });

  it('⭐ 多订阅者都收到；单个订阅者抛错不连累别人、不外溢到 emit', async () => {
    const tauri = await import('../tauri');
    const good = vi.fn();

    await tauri.listen('demo:multi', () => {
      throw new Error('boom');
    });
    await tauri.listen('demo:multi', good);

    await expect(tauri.emit('demo:multi', 1)).resolves.toBeUndefined();
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('⭐ emitTo 在浏览器里按「单窗口」语义同页派发（忽略 target）', async () => {
    const tauri = await import('../tauri');
    const handler = vi.fn();
    await tauri.listen('overlay:open-settings', handler);

    await tauri.emitTo({ kind: 'WebviewWindow', label: 'main' }, 'overlay:open-settings', {});
    expect(handler).toHaveBeenCalledTimes(1);
    expect(nativeEmitTo).not.toHaveBeenCalled();
  });

  it('⭐ emit 没有订阅者时是安静的（不抛）', async () => {
    const tauri = await import('../tauri');
    await expect(tauri.emit('nobody:listens', { a: 1 })).resolves.toBeUndefined();
  });
});

describe('G3 桌面形态：原样转发原生（参数逐字，不本地双发）', () => {
  beforeEach(() => {
    vi.resetModules();
    nativeListen.mockReset();
    nativeEmit.mockReset();
    nativeEmitTo.mockReset();
    setForceWeb(false);
  });

  it('listen 转给原生，并把它返回的 unlisten 原样交回', async () => {
    const nativeUnlisten = vi.fn();
    nativeListen.mockResolvedValue(nativeUnlisten);

    const tauri = await import('../tauri');
    const handler = vi.fn();
    const unlisten = await tauri.listen('tray:voice', handler);

    expect(nativeListen).toHaveBeenCalledWith('tray:voice', handler);
    expect(unlisten).toBe(nativeUnlisten);
  });

  it('emit / emitTo 转给原生（target 与 payload 逐字）', async () => {
    const tauri = await import('../tauri');
    const target = { kind: 'WebviewWindow', label: 'overlay-1' };

    await tauri.emit('avatar:stop', { reason: 'x' });
    expect(nativeEmit).toHaveBeenCalledWith('avatar:stop', { reason: 'x' });

    await tauri.emitTo(target, 'overlay:voice-to-ceo', { text: 'hi' });
    expect(nativeEmitTo).toHaveBeenCalledWith(target, 'overlay:voice-to-ceo', { text: 'hi' });
  });
});

describe('503 契约形状的识别口径（plan 090 W3 的判据）', () => {
  it('只认 {webMode:true, available:false}', async () => {
    const { isNativeUnavailableResult } = await import('../tauri');

    expect(
      isNativeUnavailableResult({ webMode: true, available: false, error: 'x' }),
    ).toBe(true);
    // ⚠️ 以下都**不是**契约形状 ⇒ 不许被当成「原生能力不可用」而跳过
    expect(isNativeUnavailableResult({ webMode: false, available: false })).toBe(false);
    expect(isNativeUnavailableResult({ available: false })).toBe(false);
    expect(isNativeUnavailableResult({ webMode: true })).toBe(false);
    expect(isNativeUnavailableResult({ error: 'native only' })).toBe(false);
    expect(isNativeUnavailableResult(null)).toBe(false);
    expect(isNativeUnavailableResult('x')).toBe(false);
    expect(isNativeUnavailableResult(undefined)).toBe(false);
  });
});
