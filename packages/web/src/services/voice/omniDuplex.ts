/**
 * services/voice/omniDuplex.ts —— MiniCPM-o 4.5 端侧**全双工语音会话**。
 *
 * 协议（llama.cpp-omni `WS /backend`，plan 197 A1 真机实测 2026-12-25）：
 * - 建连即发 `session.init`，payload 只有 `mode: full_duplex` 与 `use_tts: true`；
 *   ⭐ 绝不能传 `system_prompt` —— 复用 `shared_octx` 时服务端不清空
 *   `omni_assistant_prompt`，一旦传过自定义 prompt，之后所有会话都只回
 *   `kind=listen` 不再出声（实测复现 3 次）。
 * - 上行 `input.append`：16 kHz float32 LE PCM base64，按 1 秒块发送；
 * - 下行 `response.output.delta`：`kind=text | audio | listen`，audio 为
 *   24 kHz float32 LE PCM base64；`response.done` 表示一轮结束；
 * - 打断：**本地立即停播 + 保持同一 WS 会话并继续发送新语音**。
 *   ⭐⭐ 真机对比实测（2026-12-25）：
 *     · 断连重连 ⇒ 新会话会重置 `force_listen_count=3` ⇒ 插话后需重说 ~4 秒才有回应；
 *     · 保持连接 ⇒ `force_listen` 已耗尽，下一条音频块约 270 ms 出文本、
 *       550 ms 出 1 秒 24 kHz 语音，连续自然。
 *   这是**句级打断**（单个 `input.append` 的 decode 循环内服务端不读下一条消息），
 *   但用户侧感受是「一开口，播报立刻停、立刻接话」。
 *
 * 与既有 `useVoiceTurn` / `useSTT` 完全独立：这条前台语音链路的模型自带
 * Qwen3-8B 主干（用户 2026-12-25 授权放宽「CEO 大脑唯一」），文字会话 /
 * 派工 / 工具 / 记忆仍走 Pi，本模块不触碰。
 */

import { OMNI_CAPTURE_CHUNK_SAMPLES, OmniMicCapture, OmniStreamPlayer } from './omniAudio';
import {
  base64ToFloat32,
  float32ToBase64,
  OMNI_CAPTURE_CHUNK_MS,
  OMNI_INPUT_SAMPLE_RATE,
  OMNI_OUTPUT_SAMPLE_RATE,
  pcmRms,
} from './omniPcm';
// ⭐ plan 197 A4 —— 下行音频的第二个出口（舞台数字人口型 / 降级字幕）。
//   直接在这里接而不是在 hook 里接：音频块、阶段与生命周期都在本模块手上，
//   接在传输层可以让本地 / 云端两个通道自动一致，也不会出现「有人忘了接」的空窗。
import { omniStageBridge } from './omniStageBridge';

export type OmniDuplexState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';

/** 播放中检测用户开口的 RMS 阈值（配合浏览器回声消除）。 */
export const OMNI_BARGE_IN_RMS = 0.035;
/** 连续超过阈值多少毫秒才算开口打断（避免单帧噪声误触）。 */
export const OMNI_BARGE_IN_HOLD_MS = 180;
/**
 * ⭐ plan 197 §31 —— 回声基线：外放时模型自己的声音会进麦克风（AEC 不一定可靠），
 * 固定 0.035 会让模型「自己打断自己」。播报期间跟踪麦克风电平的慢速基线，
 * 打断门槛 = max(`OMNI_BARGE_IN_RMS`, 基线 × 本比例)。戴耳机时基线≈底噪 ⇒ 门槛不变。
 */
export const OMNI_BARGE_IN_FLOOR_RATIO = 3;
/**
 * 每轮播报开头的暖机期：只快速估计回声基线、不判打断
 * （回声从第一个音节就有，等基线收敛再放开才能挡住「起音自打断」）。
 */
export const OMNI_BARGE_IN_WARMUP_MS = 500;
/**
 * 打断后的迟到音频静音窗口（plan 197 §31）：服务端解码当前 1 秒块期间不读新消息，
 * 旧回合的 audio delta 还会继续下行。若服务端**不带** `response_id`（真机协议未证实带），
 * 仅靠 id 静音是空操作 ⇒ 用时间窗兜底。
 */
export const OMNI_LATE_AUDIO_MUTE_MS = 1200;

export interface OmniDuplexCallbacks {
  onState: (state: OmniDuplexState) => void;
  onText?: (text: string) => void;
  onLevel?: (level: number) => void;
  onError?: (message: string) => void;
  /**
   * 一轮回复**说完**时给出这一轮的完整文字（plan 197 §32）——宿主据此判断是否需要
   * 转交 CEO。被用户打断的那一轮不触发（话没说完，不下结论）。
   */
  onReplyEnd?: (reply: string) => void;
  /**
   * ⭐ 用户侧麦克风的原始 PCM（16 kHz float32，20 ms 块）—— 与上行 `input.append`
   *   同一份数据。宿主据此并行转写用户说的话（`omniUtterance.ts`）：
   *   协议**不**回传用户转写，没有这个出口用户的话就永远进不了会话。
   */
  onMicChunk?: (chunk: Float32Array) => void;
  /**
   * ⭐ 用户开口打断（barge-in）—— 本地播放器已立刻停播 ⇒ **没有**尾音回声。
   *   宿主据此跳过回声冷却（否则用户开口后的头几百毫秒会被当成回声丢掉）。
   */
  onBargeIn?: () => void;
}

/**
 * 传输通道：`local` = 本机 llama.cpp-omni（默认，零外发）；
 * `cloud` = ModelBest 官方实时 API（备选，需 API Key，音频出本机且按量计费）。
 * 两通道的 PCM 格式完全一致（上行 16 kHz / 下行 24 kHz float32 base64），音频面零改动。
 */
import { buildSessionInit, normalizeOmniEvent, type OmniChannel } from './omniProtocol';

export type { OmniChannel };

export interface OmniDuplexOptions {
  channel?: OmniChannel;
  /** 仅 cloud 通道使用；浏览器原生 WS 只能经子协议传 Key（官方限制）。 */
  apiKey?: string;
  /**
   * 外部**已在用户手势任务里启动好**的麦克风采集（plan 197 §26）。
   * WebKit 要求 getUserMedia 由手势直接驱动：若先 await IPC 再开麦，手势失效 ⇒
   * `SecurityError: The operation is insecure`。传入后本会话只接管回调、不再重复开麦。
   */
  micCapture?: OmniMicCapture;
}

export interface OmniDuplexSession {
  start(): Promise<void>;
  stop(): void;
  /** 立即打断当前播报并重新开始聆听（一步 barge-in）。 */
  interrupt(): Promise<void>;
  /** 最近一次阶段。 */
  getState(): OmniDuplexState;
}

/** 创建一次全双工会话（每次 start 独占一个麦克风与 WS 连接）。 */
export function createOmniDuplexSession(
  wsUrl: string,
  callbacks: OmniDuplexCallbacks,
  options: OmniDuplexOptions = {},
): OmniDuplexSession {
  const channel: OmniChannel = options.channel ?? 'local';
  const apiKey = options.apiKey?.trim() ?? '';
  let ws: WebSocket | null = null;
  let mic: OmniMicCapture | null = null;
  let player: OmniStreamPlayer | null = null;
  let state: OmniDuplexState = 'idle';
  let pending = new Float32Array(0);
  let aboveThresholdMs = 0;
  /** 本轮播报已持续的毫秒数（暖机计时）。 */
  let speakingElapsedMs = 0;
  /** 播报期间麦克风电平的慢速基线（回声 / 底噪），跨回合保留。 */
  let micFloor = 0.01;
  /** 打断后的迟到音频静音截止时刻（无 `response_id` 时的兜底）。 */
  let muteUntilTs = 0;
  /** 当前这一轮回复的累计文字；说完即清空。 */
  let replyText = '';
  let closed = true;
  /** 当前服务端回合 ID；打断后同一回合迟到的 audio delta 必须丢弃，否则旧声音又响起来。 */
  let activeResponseId: string | null = null;
  let mutedResponseId: string | null = null;

  const setState = (next: OmniDuplexState): void => {
    if (state === next) return;
    state = next;
    callbacks.onState(next);
    // ⭐ plan 197 A4 —— 舞台按全双工阶段驱动：speaking ⇒ 口型 / 说话动效；
    //   其余阶段 ⇒ 聆听（动效停）。降级链路与 live 链路用同一个阶段信号。
    omniStageBridge.setSpeaking(next === 'speaking');
  };

  const openSocket = (): void => {
    if (closed) return;
    // 云端浏览器原生 WS 通过子协议传 Key（官方限制，不能设 Authorization 头）。
    let socket: WebSocket;
    try {
      socket =
        channel === 'cloud' && apiKey
          ? new WebSocket(wsUrl, ['map.realtime', `map-api-key.${apiKey}`])
          : new WebSocket(wsUrl);
    } catch (e) {
      // 阶段标签：WebKit 对 ws:// 混合内容也可能抛 SecurityError，不能误报成麦克风问题。
      callbacks.onError?.(
        `[omni-ws] ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`,
      );
      setState('error');
      return;
    }
    ws = socket;
    setState('connecting');
    let initialized = false;
    const sendInit = (): void => {
      if (initialized || closed || socket.readyState !== WebSocket.OPEN) return;
      initialized = true;
      socket.send(JSON.stringify(buildSessionInit(channel)));
    };

    socket.onopen = () => {
      if (closed) {
        socket.close();
        return;
      }
      // 本地通道立即初始化；云端通道须等 `session.queue_done` 后再 init。
      if (channel === 'local') sendInit();
    };

    socket.onmessage = (ev) => {
      if (closed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const event = normalizeOmniEvent(msg, channel);
      if (!event) return;
      if (event.kind === 'queued') return;
      if (event.kind === 'queue_done') {
        sendInit();
        return;
      }
      if (event.kind === 'created') {
        sendInit(); // 云端若未发 queue_done 也兜底发 init（幂等）
        setState('listening');
        return;
      }
      if (event.kind === 'error') {
        callbacks.onError?.(`${channel === 'cloud' ? '云端实时语音' : '端侧语音引擎'}报错：${event.error ?? '未知错误'}`);
        setState('error');
        return;
      }
      if (event.kind === 'audio' && event.audio) {
        const rid = event.responseId ?? null;
        if (rid && rid !== activeResponseId) {
          activeResponseId = rid;
          mutedResponseId = null;
        }
        if (rid && rid === mutedResponseId) return; // 已打断回合的迟到音频
        // ⭐ §31 —— 服务端不带 response_id 时的时间窗兜底；带 id 的新回合不受影响。
        if (!rid && Date.now() < muteUntilTs) return;
        if (state !== 'speaking') speakingElapsedMs = 0; // 新一轮播报 ⇒ 暖机重新计时
        let pcm: Float32Array;
        try {
          pcm = base64ToFloat32(event.audio);
          player?.enqueue(pcm);
        } catch (e) {
          callbacks.onError?.(`语音流解码失败：${String(e)}`);
          return;
        }
        // ⭐ plan 197 A4 —— 同一块下行音频的第二个出口：舞台数字人口型（live-studio）。
        //   独立 try/catch：舞台失败（live-studio 掉线等）绝不能打断播报。
        try {
          omniStageBridge.feedAudio(pcm, OMNI_OUTPUT_SAMPLE_RATE);
        } catch {
          /* 舞台接线失败 ⇒ 桥自己显式降级，不影响语音 */
        }
        setState('speaking');
        return;
      }
      if (event.kind === 'text' && event.text) {
        // ⭐ §33 —— 被打断那一轮的**迟到文本**必须丢弃（与迟到音频同一条口径）：
        //   它们在 `interrupt()` 清空 `replyText` 之后才到，会把旧话拼到新一回合的
        //   文本开头 ⇒ `onReplyEnd` 交给转交判定的是混了旧回合的文字（可能误判 / 漏判）。
        const rid = event.responseId ?? null;
        if (rid && rid === mutedResponseId) return;
        callbacks.onText?.(event.text);
        replyText += event.text;
        return;
      }
      if (event.kind === 'listen' || event.kind === 'done') {
        mutedResponseId = null;
        muteUntilTs = 0; // 服务端已切到聆听 ⇒ 之后的音频属于新回合
        setState('listening');
        // ⭐ §32 —— 回合结束：把这一轮的完整文字交给宿主判断是否转交 CEO。
        //   `done` 与 `listen` 可能先后各来一次 ⇒ 交出后清空，第二次是空串不触发。
        if (replyText.trim()) callbacks.onReplyEnd?.(replyText.trim());
        replyText = '';
      }
    };

    socket.onerror = () => {
      if (closed) return;
      callbacks.onError?.(`${channel === 'cloud' ? '云端' : '端侧'}语音引擎连接失败`);
      setState('error');
    };

    socket.onclose = () => {
      if (closed) return;
      ws = null;
      setState('error');
    };
  };

  const handleMicChunk = (chunk: Float32Array): void => {
    if (closed || state === 'error') return;
    // ⭐ 同一路麦克风 PCM 的第二个出口：宿主并行转写用户的话（回声门控由宿主做）。
    callbacks.onMicChunk?.(chunk);
    // ⭐ 播报中 VAD 自动打断：开口持续 180ms ⇒ 本地立刻停播 + 保持同一 WS 继续送新语音
    //   （防回声由
    //   getUserMedia 的 echoCancellation 处理，不做「关麦」）。
    if (state === 'speaking') {
      const rms = pcmRms(chunk);
      const chunkMs = (chunk.length / OMNI_INPUT_SAMPLE_RATE) * 1000;
      speakingElapsedMs += chunkMs;
      // 暖机期快速估计回声基线；之后慢速跟随（用户的话不会把基线抬高）。
      const warming = speakingElapsedMs <= OMNI_BARGE_IN_WARMUP_MS;
      micFloor += (rms - micFloor) * (warming ? 0.2 : 0.01);
      const threshold = Math.max(OMNI_BARGE_IN_RMS, micFloor * OMNI_BARGE_IN_FLOOR_RATIO);
      if (!warming && rms >= threshold) {
        aboveThresholdMs += chunkMs;
        if (aboveThresholdMs >= OMNI_BARGE_IN_HOLD_MS) {
          aboveThresholdMs = 0;
          void interrupt();
          // ⭐ 不 return：新语音继续聚合发往同一 WS，服务端立即开始下一轮
          //   （force_listen 已耗尽 ⇒ 约 300ms 出文本、550ms 出语音）。
        }
      } else {
        aboveThresholdMs = 0;
      }
    }

    const merged = new Float32Array(pending.length + chunk.length);
    merged.set(pending, 0);
    merged.set(chunk, pending.length);
    const frameSamples = OMNI_INPUT_SAMPLE_RATE; // 1 秒块（A0 实测最佳）
    if (merged.length < frameSamples) {
      pending = merged;
      return;
    }
    const frame = merged.subarray(0, frameSamples);
    pending = merged.subarray(frameSamples);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'input.append',
        input: {
          audio: float32ToBase64(frame),
          sample_rate: OMNI_INPUT_SAMPLE_RATE,
          streaming: true,
        },
      }));
    }
  };

  const interrupt = async (): Promise<void> => {
    if (closed) return;
    // ⭐ 只停本地播放、静音当前回合迟到的音频；**不关 WS**
    //   （重连会重置 force_listen=3，实测插话响应从 270ms 退化到 4 秒）。
    mutedResponseId = activeResponseId;
    muteUntilTs = Date.now() + OMNI_LATE_AUDIO_MUTE_MS;
    player?.stop();
    // 本地已停播 ⇒ 通知宿主这一段麦克风不是回声（别把用户接下来的话当尾音丢掉）。
    callbacks.onBargeIn?.();
    aboveThresholdMs = 0;
    speakingElapsedMs = 0;
    replyText = ''; // 用户打断了这一轮 ⇒ 不据此转交
    // 云端支持显式 interrupt 请求；本地引擎保持同一 WS 下一条输入自然切换。
    if (channel === 'cloud' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'interrupt' }));
    }
    setState('listening');
  };

  return {
    async start(): Promise<void> {
      if (!closed) return;
      player = new OmniStreamPlayer();
      if (options.micCapture) {
        // 接管外部预启动的麦克风（手势内已开好），只换回调。
        mic = options.micCapture;
        mic.setHandlers(handleMicChunk, callbacks.onLevel);
      } else {
        mic = new OmniMicCapture({
          onChunk: handleMicChunk,
          onLevel: callbacks.onLevel,
        });
        await mic.start();
      }
      closed = false;
      // ⭐ plan 197 A4 —— 会话真的起来了才接管舞台（清场 + 探测 live-studio）。
      omniStageBridge.begin();
      openSocket();
    },
    interrupt,
    stop(): void {
      closed = true;
      player?.stop();
      player = null;
      mic?.stop();
      mic = null;
      const old = ws;
      ws = null;
      if (old) {
        old.onclose = null;
        old.onerror = null;
        old.onmessage = null;
        old.close();
      }
      pending = new Float32Array(0);
      replyText = '';
      muteUntilTs = 0;
      micFloor = 0.01;
      setState('idle');
      // ⭐ plan 197 A4 —— 会话结束 ⇒ 舞台交还给原渲染（图片形象 / 视频 / 首字母）。
      omniStageBridge.end();
    },
    getState: () => state,
  };
}
