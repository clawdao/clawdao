// @vitest-environment jsdom
/**
 * hooks/__tests__/useSTT.fallback.test.ts — v1.0.34 / plan 097
 *
 * 守的是**「本地语音服务没起 ⇒ 麦克风仍然可用」**这条产品契约。
 *
 * ⭐ 用户 2026-11-06 报的原始场景：
 *   「打开话筒 ⇒ 『本地 FunASR 服务未启动（http://127.0.0.1:10095）』」
 *   ⇒ 且用户追问「不能使用浏览器默认的吗？用户不能本地安装 FunASR 啊，
 *   **必须确保没有安装本地模型的时候也能使用**」。
 *
 * ⇒ 本文件钉死三件事：
 *   1. **探活在用户开口之前** —— 本地服务探不通 ⇒ 当场换 provider，
 *      **不是**「先录完再报错」（那样用户说的话全丢）；
 *   2. **降级到浏览器默认（Web Speech API）** —— 零配置，不需要装任何东西；
 *   3. **降级要说人话** —— `notice` 里写清「发生了什么 + 换成了什么」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

import { useSTT } from '../useSTT';

// ── mock：本地服务探活 ────────────────────────────────────────────────────
// ⭐ 默认「探不通」—— 这正是用户的现场（10095 上没有服务在听）。
const pingMock = vi.fn(async () => false);
vi.mock('../../services/stt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/stt')>();
  return { ...actual, pingLocalSTTService: (...args: any[]) => pingMock(...args) };
});

// useSTT 会 `listen('avatar:speak')`（Tauri 事件）来在 TTS 播放时暂停识别。
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

/** 一个可脚本化的假 SpeechRecognition。 */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = '';
  continuous = false;
  interimResults = false;
  started = false;
  onstart: (() => void) | null = null;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started = true;
    this.onstart?.();
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
}

const LOCAL_OPTIONS = {
  provider: 'funasr-local',
  localUrl: 'http://127.0.0.1:10095',
  language: 'zh-CN',
  fallbacks: [{ provider: 'web-speech-api', language: 'zh-CN', label: '浏览器语音识别' }],
};

describe('useSTT —— 本地服务不可用时的降级', () => {
  beforeEach(() => {
    FakeRecognition.last = null;
    (window as any).SpeechRecognition = FakeRecognition;
    (window as any).webkitSpeechRecognition = undefined;
    pingMock.mockReset();
    pingMock.mockResolvedValue(false);
  });

  afterEach(() => {
    delete (window as any).SpeechRecognition;
  });

  it('G1 ⭐ 探不通 ⇒ **不录音**，直接用浏览器默认（用户说的话不会白录）', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });

    // 探活被调过（说明确实做了预检）
    expect(pingMock).toHaveBeenCalledWith('http://127.0.0.1:10095');
    // ⭐ 降级到了浏览器默认
    await waitFor(() => expect(FakeRecognition.last).not.toBeNull());
    expect(FakeRecognition.last?.started).toBe(true);
    expect(result.current.statusMessage).toBe('正在聆听...');
  });

  it('G2 ⭐ 降级要**说人话**：notice 里写清「没启动 + 换成了什么」', async () => {
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });

    await waitFor(() => expect(result.current.notice).toBeTruthy());
    expect(result.current.notice).toContain('本地语音识别服务未启动');
    expect(result.current.notice).toContain('浏览器语音识别');
    // ⭐ 降级**不是错误** ⇒ 不该弹红色报错。
    expect(result.current.error).toBeNull();
  });

  it('G3 ⭐ 探得通 ⇒ 照旧走本地模型（**不**乱降级）', async () => {
    pingMock.mockResolvedValue(true);
    const { result } = renderHook(() => useSTT(LOCAL_OPTIONS as any));

    await act(async () => {
      await result.current.startListening();
    });

    expect(pingMock).toHaveBeenCalled();
    // 本地型 ⇒ 走 VAD 录音路线 ⇒ 不会创建 SpeechRecognition
    expect(FakeRecognition.last).toBeNull();
    expect(result.current.notice).toBeFalsy();
    // ⚠️ jsdom 里没有真实 AudioContext/getUserMedia ⇒ VAD 起不来
    //   （statusMessage 会是「启动失败」）⇒ 这里只断言**没有降级**。
    expect(result.current.statusMessage).not.toBe('正在聆听...');
  });

  it('G4 ⭐ 没有备选 ⇒ 明确报错（**不假装能用**）', async () => {
    const { result } = renderHook(() =>
      useSTT({ provider: 'funasr-local', localUrl: 'http://127.0.0.1:10095' } as any),
    );

    await act(async () => {
      await result.current.startListening();
    });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error).toContain('本地语音识别服务未启动');
    expect(result.current.error).toContain('设置');
    expect(FakeRecognition.last).toBeNull();
  });

  it('G5 ⭐ 没有端点（压根没配本地模型）⇒ 直接用浏览器默认，**不探活**', async () => {
    const { result } = renderHook(() =>
      useSTT({
        provider: 'web-speech-api',
        language: 'zh-CN',
      } as any),
    );

    await act(async () => {
      await result.current.startListening();
    });

    expect(pingMock).not.toHaveBeenCalled();
    await waitFor(() => expect(FakeRecognition.last).not.toBeNull());
    expect(result.current.error).toBeNull();
  });
});
