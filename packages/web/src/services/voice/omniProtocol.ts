/**
 * services/voice/omniProtocol.ts —— 本地 `llama.cpp-omni` 与 ModelBest 官方实时 API
 * 的**事件归一化纯函数**（plan 197 §23）。
 *
 * 两条通道的 PCM 格式完全一致（上行 16 kHz / 下行 24 kHz float32 LE base64），
 * 差异只在事件名与排队/初始化握手，因此收敛到一份归一化事件再驱动同一套
 * 音频面与打断状态机（coding-standards §10 单一机制）。
 */

export type OmniChannel = 'local' | 'cloud';

export type OmniNormalizedKind =
  | 'queued'
  | 'queue_done'
  | 'created'
  | 'text'
  | 'audio'
  | 'listen'
  | 'done'
  | 'error';

export interface OmniNormalizedEvent {
  kind: OmniNormalizedKind;
  text?: string;
  audio?: string;
  responseId?: string;
  error?: string;
}

/** 把服务端原始 JSON 消息归一化；未知事件返回 `null`（按官方要求静默忽略）。 */
export function normalizeOmniEvent(
  msg: Record<string, unknown>,
  channel: OmniChannel,
): OmniNormalizedEvent | null {
  const type = String(msg.type ?? '');
  const responseId = typeof msg.response_id === 'string' ? msg.response_id : undefined;

  if (channel === 'local') {
    if (type === 'session.created' || type === 'session.activated') return { kind: 'created' };
    if (type === 'session.queued') return { kind: 'queued' };
    if (type === 'session.queue_done') return { kind: 'queue_done' };
    if (type === 'response.output.delta') {
      const kind = String(msg.kind ?? '');
      if (kind === 'audio' && typeof msg.audio === 'string') {
        return { kind: 'audio', audio: msg.audio, responseId };
      }
      if (kind === 'text' && typeof msg.text === 'string') {
        return { kind: 'text', text: msg.text, responseId };
      }
      if (kind === 'listen') return { kind: 'listen', responseId };
      return null;
    }
    if (type === 'response.done') return { kind: 'done', responseId };
    if (type === 'error' || type === 'session.error') {
      return { kind: 'error', error: String(msg.message ?? msg.error ?? '未知服务端错误') };
    }
    return null;
  }

  // ModelBest 官方实时 API：`response.output_text.delta` / `response.output_audio.delta`
  if (type === 'session.queued') return { kind: 'queued' };
  if (type === 'session.queue_done') return { kind: 'queue_done' };
  if (type === 'session.created') return { kind: 'created' };
  if (type === 'response.output_text.delta' && typeof msg.text === 'string') {
    return { kind: 'text', text: msg.text, responseId };
  }
  if (type === 'response.output_audio.delta' && typeof msg.audio === 'string') {
    return { kind: 'audio', audio: msg.audio, responseId };
  }
  if (type === 'response.listen') return { kind: 'listen', responseId };
  if (type === 'response.done') return { kind: 'done', responseId };
  if (type === 'error') {
    return { kind: 'error', error: String(msg.message ?? msg.error ?? '云端实时语音服务报错') };
  }
  return null;
}

/** 构造 `session.init`（本地模式严禁 system_prompt，见 §22.2 协议坑 1）。 */
export function buildSessionInit(channel: OmniChannel): Record<string, unknown> {
  if (channel === 'cloud') {
    return {
      type: 'session.init',
      payload: { config: { tts_enabled: true } },
    };
  }
  return {
    type: 'session.init',
    payload: { mode: 'full_duplex', use_tts: true },
  };
}

/** 官方实时 API 产物常量（旧 `minicpmo45.modelbest.cn` 已迁移，2026-12 核实）。 */
export const MODELBEST_REALTIME_URL =
  'wss://api.modelbest.cn/v1/realtime?mode=audio&model=MiniCPM-o-4.5-Realtime';

/** 云端配置变更事件（模型管理页保存后通知已挂载的语音 hook 重新探测）。 */
export const OMNI_CLOUD_CONFIG_EVENT = 'clawdao-omni-cloud-config-changed';

/**
 * ⭐ plan 197 §27 —— 端侧全双工启动失败的**分阶段诊断**。
 *
 * 真机截图中 `SecurityError` 一律被误报成「麦克风被 WebView 拒绝」，但实际
 * WebKit 在 `getUserMedia` 与 `new WebSocket('ws://127.0.0.1:...')` 两处都可能抛
 * SecurityError（TCC 拒绝通常是 NotAllowedError，手势失效 / 混合内容才是 SecurityError）。
 * 两处异常各自打上 `[omni-mic]` / `[omni-ws]` 标签，此处按标签给出准确指引。
 */
export function describeOmniStartError(raw: string): string {
  if (raw.includes('[omni-ws]')) {
    return `本机实时语音连接被 WebView 安全策略拦截（${raw}）；若使用了 ws://127.0.0.1，请检查 CSP 与端口放通`;
  }
  if (raw.includes('[omni-mic]') && raw.includes('SecurityError')) {
    return '麦克风预开麦被 WebView 拒绝：需在系统设置 › 隐私与安全性 › 麦克风 允许 ClawDao，并确认点击 🎙 时应用处于前台';
  }
  if (raw.includes('[omni-mic]') && raw.includes('NotAllowedError')) {
    return '麦克风权限未授予：请在系统设置 › 隐私与安全性 › 麦克风 允许 ClawDao，授权后重启应用重试';
  }
  if (raw.includes('SecurityError')) {
    return `WebView 安全策略拒绝端侧语音启动（${raw}）`;
  }
  return raw;
}
