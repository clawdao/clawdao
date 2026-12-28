import { describe, expect, it } from 'vitest';
import {
  buildSessionInit,
  normalizeOmniEvent,
  describeOmniStartError,
  MODELBEST_REALTIME_URL,
} from '../omniProtocol';

describe('omniProtocol —— 本地与云端事件归一化', () => {
  it('本地协议：session.init 不传 system_prompt，事件按 kind 归一', () => {
    expect(buildSessionInit('local')).toEqual({
      type: 'session.init',
      payload: { mode: 'full_duplex', use_tts: true },
    });
    expect(normalizeOmniEvent({ type: 'session.created' }, 'local')).toEqual({ kind: 'created' });
    expect(
      normalizeOmniEvent({ type: 'response.output.delta', kind: 'audio', audio: 'AAA', response_id: 'r1' }, 'local'),
    ).toEqual({ kind: 'audio', audio: 'AAA', responseId: 'r1' });
    expect(normalizeOmniEvent({ type: 'response.output.delta', kind: 'text', text: '你好' }, 'local')).toEqual({ kind: 'text', text: '你好' });
    expect(normalizeOmniEvent({ type: 'unknown.event' }, 'local')).toBeNull();
  });

  it('云端协议：排队事件 + 点分事件名映射到同一归一化结构', () => {
    expect(buildSessionInit('cloud')).toEqual({
      type: 'session.init',
      payload: { config: { tts_enabled: true } },
    });
    expect(normalizeOmniEvent({ type: 'session.queued' }, 'cloud')).toEqual({ kind: 'queued' });
    expect(normalizeOmniEvent({ type: 'session.queue_done' }, 'cloud')).toEqual({ kind: 'queue_done' });
    expect(normalizeOmniEvent({ type: 'response.output_text.delta', text: '你好' }, 'cloud')).toEqual({ kind: 'text', text: '你好' });
    expect(
      normalizeOmniEvent({ type: 'response.output_audio.delta', audio: 'BBB' }, 'cloud'),
    ).toEqual({ kind: 'audio', audio: 'BBB', responseId: undefined });
    expect(normalizeOmniEvent({ type: 'response.listen' }, 'cloud')?.kind).toBe('listen');
    expect(normalizeOmniEvent({ type: 'error', message: '余额不足' }, 'cloud')).toEqual({
      kind: 'error',
      error: '余额不足',
    });
  });

  it('官方实时端点为迁移后的 ModelBest 地址（旧域名已下线）', () => {
    expect(MODELBEST_REALTIME_URL).toContain('api.modelbest.cn/v1/realtime');
    expect(MODELBEST_REALTIME_URL).toContain('mode=audio');
    expect(MODELBEST_REALTIME_URL).toContain('MiniCPM-o-4.5-Realtime');
  });

  it('⭐ 启动失败按阶段诊断：WS 安全错误不再误报成麦克风 TCC 拒绝（plan 197 §27）', () => {
    const ws = describeOmniStartError('[omni-ws] SecurityError: The operation is insecure.');
    expect(ws).toContain('本机实时语音连接被 WebView 安全策略拦截');
    expect(ws).not.toContain('麦克风权限未授予');
    const mic = describeOmniStartError('[omni-mic] SecurityError: The operation is insecure.');
    expect(mic).toContain('麦克风预开麦被 WebView 拒绝');
    expect(mic).toContain('前台');
    const denied = describeOmniStartError('[omni-mic] NotAllowedError: Permission denied');
    expect(denied).toContain('麦克风权限未授予');
  });
});
