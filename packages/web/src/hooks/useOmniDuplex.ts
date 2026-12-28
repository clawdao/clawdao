/**
 * hooks/useOmniDuplex.ts —— 端侧 MiniCPM-o 4.5 全双工语音的**可用性门禁与生命周期**。
 *
 * 规则（plan 197 §17.4 A5）：
 * - 仅 Tauri 原生形态可用；浏览器形态一律不可用 ⇒ 自动回落既有半双工链路；
 * - 显式开关（`enabled`）：当前只由 CEO 页「对话」模式开启，听写模式不受影响；
 * - 运行时不可用 / 启动失败 ⇒ **如实提示并回落**，绝不静默；
 * - 卸载时停 WS，但原生子进程走**空闲释放**（`omni_voice_release`，plan 197 §34）：
 *   模型（8.3 GB）留在服务端 5 分钟，再进对话页 / 点 🎙 不必重加载；
 *   显式停止（✕ / 出错回落）才 `omni_voice_stop` 立即释放。
 * - 可用且走本机通道时后台预热（`omni_voice_prewarm`）：把 8.3 GB 模型提前加载进
 *   服务端 `shared_octx`，用户真的点 🎙 时只需建 WS。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriMode } from '../services/tauri';
import { navigateToSettings } from '../services/navigation';
import type { OmniGateDecision } from '@clawdao/clawdao/shared/model-hardware-gate';
import { evaluateOmniGateFromProbe, type HardwareProbe } from '../services/voice/omniHardwareGate';
import {
  createOmniDuplexSession,
  type OmniDuplexSession,
  type OmniDuplexState,
} from '../services/voice/omniDuplex';
import { OmniMicCapture } from '../services/voice/omniAudio';
// ⭐ 全双工里用户说的话：同一路麦克风 PCM 分句 → 交宿主转写（协议不回传用户转写）。
import {
  createOmniUtteranceSegmenter,
  encodeWavPcm16,
  type OmniUtteranceSegmenter,
} from '../services/voice/omniUtterance';
import {
  MODELBEST_REALTIME_URL,
  OMNI_CLOUD_CONFIG_EVENT,
  describeOmniStartError,
  type OmniChannel,
} from '../services/voice/omniProtocol';

export interface OmniVoiceProbe {
  available: boolean;
  running: boolean;
  wsUrl: string | null;
  serverPath: string | null;
  modelsDir: string | null;
  reason: string | null;
  installed: boolean;
  hardware: HardwareProbe | null;
}

/**
 * ⭐ plan 197 §34 —— `start()` 等后台预热结束的上限。
 *
 * 预热正在跑（模型加载实测 1.5~3.9s）时必须等它完再建 WS：两条 `omni_init`
 * 同时在服务端抢 `shared_octx` 会各自持一份模型（内存翻倍 + 状态互串）。
 */
export const OMNI_PREWARM_WAIT_MAX_MS = 15000;

export type OmniAvailability = 'checking' | 'ready' | 'unavailable';

export interface UseOmniDuplexOptions {
  /** 显式开关：false 时完全不探测、不启动子进程。 */
  enabled: boolean;
  /**
   * ⭐ 全双工里**用户说的话**的识别文本（见 `omniUtterance.ts`）——
   *   宿主据此把指令发进当前会话（协议本身不回传用户转写）。
   */
  onUserText?: (text: string) => void;
  /**
   * 整段音频 → 文本（宿主注入 `transcribe(wav, sttOptions)`）。
   * 不传（或当前 provider 只能流式）⇒ 不发起转写，保持既有行为。
   */
  transcribeUserAudio?: (audio: Blob) => Promise<string>;
}

export interface UseOmniDuplexResult {
  availability: OmniAvailability;
  /** 不可用原因 / 全双工状态说明（展示在输入框上方）。 */
  notice: string | null;
  /** MiniCPM-o 的回复字幕（不进 Pi 会话）。 */
  subtitle: string;
  /** 麦克风电平（0..1）。 */
  level: number;
  /** 全双工会话是否正在进行。 */
  active: boolean;
  /** 模型未安装（UI 应提供「去语音识别设置下载」快捷入口）。 */
  needInstall: boolean;
  /** 硬件门禁判定（不通过时不渲染下载按钮）。 */
  gate: OmniGateDecision | null;
  /** 跳转到「设置 › 语音识别」页的一键安装区块。 */
  openVoiceSettings: () => void;
  /** 当前生效的传输通道（默认 local；云端仅在显式开启且填了 Key 时启用）。 */
  channel: OmniChannel;
  /** 云端备选通道配置。 */
  cloudConfig: { enabled: boolean; apiKey: string };
  /** 更新云端备选通道配置（Key 存本机配置文件，不进仓库）。 */
  setCloudConfig: (enabled: boolean, apiKey: string) => Promise<void>;
  /** 启动全双工；返回 false 表示应回落既有半双工链路。 */
  start: () => Promise<boolean>;
  /** 结束全双工并释放原生子进程。 */
  stop: () => void;
  /**
   * ⭐ plan 197 §32 —— 转交 CEO 时挂起会话：断开麦克风与连接，但**不释放本地模型进程**
   * （用户办完事通常还会回到全双工，重新接入即时可用；点 ✕ 或离开页面时仍由 `stop` 释放）。
   */
  suspend: (reason?: string) => void;
  /**
   * 最近一条**说完**的全双工回复；`seq` 每来一条递增，供宿主判断是否转交 CEO。
   * `userTextForwarded` = 这一轮的用户原话已经转发进会话（转交不必再发合成长文）。
   */
  reply: { text: string; seq: number; userTextForwarded: boolean };
}

export function useOmniDuplex({
  enabled,
  onUserText,
  transcribeUserAudio,
}: UseOmniDuplexOptions): UseOmniDuplexResult {
  const [availability, setAvailability] = useState<OmniAvailability>('checking');
  const [notice, setNotice] = useState<string | null>(null);
  const [subtitle, setSubtitle] = useState('');
  const [level, setLevel] = useState(0);
  const [active, setActive] = useState(false);
  const [needInstall, setNeedInstall] = useState(false);
  const [gate, setGate] = useState<OmniGateDecision | null>(null);
  const [cloudConfig, setCloudConfigState] = useState({ enabled: false, apiKey: '' });
  const sessionRef = useRef<OmniDuplexSession | null>(null);
  const replySeqRef = useRef(0);
  const prewarmRef = useRef<Promise<void> | null>(null);
  const [reply, setReply] = useState({ text: '', seq: 0, userTextForwarded: false });

  // ⭐ 用户语音 → 会话：宿主注入的两个回调（每轮渲染取最新）。
  const onUserTextRef = useRef(onUserText);
  onUserTextRef.current = onUserText;
  const transcribeUserAudioRef = useRef(transcribeUserAudio);
  transcribeUserAudioRef.current = transcribeUserAudio;
  const userSegmenterRef = useRef<OmniUtteranceSegmenter | null>(null);
  /** 本轮已把用户原话转发进会话。 */
  const userForwardedRef = useRef(false);
  /** 本轮还在转写中的那一次（回复结束时先等它落地，再决定要不要转交）。 */
  const pendingUtteranceRef = useRef<Promise<boolean> | null>(null);

  const transcribeUtterance = useCallback(async (pcm: Float32Array): Promise<boolean> => {
    const transcribe = transcribeUserAudioRef.current;
    if (!transcribe) return false;
    try {
      const text = (await transcribe(encodeWavPcm16(pcm))).trim();
      if (!text) return false;
      userForwardedRef.current = true;
      onUserTextRef.current?.(text);
      return true;
    } catch (e) {
      console.warn('[omni] 用户语音转写失败（不影响全双工对话）:', e);
      return false;
    }
  }, []);

  const channel: OmniChannel = cloudConfig.enabled && cloudConfig.apiKey ? 'cloud' : 'local';

  /**
   * ⭐ plan 197 §34 —— 本机通道的后台预热（幂等）：把 8.3 GB 模型提前加载进服务端
   * `shared_octx`。失败不记状态、不影响可用性（真的点 🎙 会再正常冷启动一次）。
   */
  const ensurePrewarmed = useCallback((): Promise<void> => {
    if (!isTauriMode()) return Promise.resolve();
    if (!prewarmRef.current) {
      prewarmRef.current = invoke('omni_voice_prewarm')
        .then(() => undefined)
        .catch(() => undefined);
    }
    return prewarmRef.current;
  }, []);

  const setCloudConfig = useCallback(async (enabled: boolean, apiKey: string) => {
    if (!isTauriMode()) return;
    await invoke('omni_cloud_config_set', { enabled, apiKey });
    setCloudConfigState({ enabled, apiKey: apiKey.trim() });
    setAvailability('checking');
    setNotice(null);
  }, []);

  const refreshProbe = useCallback(async (): Promise<void> => {
    if (!enabled || !isTauriMode()) return;
    const [probe, cloud] = await Promise.all([
      invoke<OmniVoiceProbe>('omni_voice_probe'),
      invoke<{ enabled: boolean; apiKey: string }>('omni_cloud_config_get').catch(() => ({
        enabled: false,
        apiKey: '',
      })),
    ]);
    setCloudConfigState(cloud);
    const decision = evaluateOmniGateFromProbe(probe.hardware);
    setGate(decision);
    setNeedInstall(!probe.installed);
    if (cloud.enabled && cloud.apiKey) {
      setAvailability('ready');
      setNotice('云端备选通道已启用（ModelBest 实时 API · 音频出本机并按量计费）');
    } else if (probe.available) {
      setAvailability('ready');
      setNotice(null);
      // 可用 ⇒ 后台把模型预热好（用户真的点 🎙 时只需建 WS）。
      void ensurePrewarmed();
    } else if (!probe.installed) {
      setAvailability('unavailable');
      setNotice(
        decision.allowed
          ? '端侧语音模型未安装（约 8.3 GB），可一键下载；当前仍用原有语音对话。'
          : `此设备不支持端侧全双工语音：${decision.reason} 当前仍用原有语音对话。`,
      );
    } else {
      setAvailability('unavailable');
      setNotice(`${probe.reason ?? '端侧语音运行时未就绪'}，已用原有语音对话。`);
    }
  }, [enabled, ensurePrewarmed]);

  useEffect(() => {
    if (!enabled) {
      setAvailability('checking');
      return;
    }
    if (!isTauriMode()) {
      setAvailability('unavailable');
      setNotice('端侧全双工语音仅桌面端可用，已用原有语音对话。');
      return;
    }
    void refreshProbe().catch((e) => {
      setAvailability('unavailable');
      setNotice(`无法探测端侧语音运行时（${String(e)}），已用原有语音对话。`);
    });
    const onCloudChanged = () => void refreshProbe().catch(() => {});
    window.addEventListener(OMNI_CLOUD_CONFIG_EVENT, onCloudChanged);
    return () => window.removeEventListener(OMNI_CLOUD_CONFIG_EVENT, onCloudChanged);
  }, [enabled, refreshProbe]);

  const stop = useCallback(() => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    userSegmenterRef.current = null;
    pendingUtteranceRef.current = null;
    userForwardedRef.current = false;
    setActive(false);
    setLevel(0);
    // 显式停止后下次要重新预热（进程已被杀）。
    prewarmRef.current = null;
    if (isTauriMode()) {
      void invoke('omni_voice_stop').catch(() => {});
    }
  }, []);

  /**
   * ⭐ plan 197 §34 —— 卸载专用：只断 WS，**不杀**原生子进程（走空闲释放）。
   * 子进程与 8.3 GB 模型留在本机，再进对话页 / 点 🎙 即时可用；
   * 超过空闲时长（默认 5 分钟）由 Rust 侧自动释放。
   */
  const release = useCallback(() => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    userSegmenterRef.current = null;
    pendingUtteranceRef.current = null;
    userForwardedRef.current = false;
    setActive(false);
    setLevel(0);
    if (isTauriMode()) {
      void invoke('omni_voice_release').catch(() => {});
    }
  }, []);

  const suspend = useCallback((reason?: string) => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    userSegmenterRef.current = null;
    pendingUtteranceRef.current = null;
    userForwardedRef.current = false;
    setActive(false);
    setLevel(0);
    setSubtitle('');
    if (reason) setNotice(reason);
  }, []);

  const start = useCallback(async (): Promise<boolean> => {
    if (!enabled || !isTauriMode()) {
      return false;
    }
    // 运行时未就绪时不开麦，直接回落（既有半双工会在微任务里接住同一手势）。
    if (availability !== 'ready') {
      return false;
    }
    const callbacks = {
      onState: (state: OmniDuplexState) => {
        if (state === 'listening') setSubtitle('');
        const seg = userSegmenterRef.current;
        if (!seg) return;
        if (state === 'speaking') seg.setModelSpeaking(true);
        else if (state === 'listening') seg.setModelSpeaking(false);
        else if (state === 'error' || state === 'idle') seg.reset();
      },
      // ⭐ 同一路麦克风 PCM 的第二个出口：分句 → 转写 → 发进当前会话。
      onMicChunk: (chunk: Float32Array) => {
        userSegmenterRef.current?.push(chunk);
      },
      // 用户开口打断：本地已停播 ⇒ 不进入回声冷却（用户接下来的话是真人的开头）。
      onBargeIn: () => {
        const seg = userSegmenterRef.current;
        if (seg) seg.setModelSpeaking(false);
      },
      onText: (text: string) => setSubtitle((prev) => (prev + text).slice(-240)),
      onLevel: setLevel,
      onReplyEnd: (text: string) => {
        const emit = (forwarded: boolean) => {
          userForwardedRef.current = false;
          setReply({ text, seq: ++replySeqRef.current, userTextForwarded: forwarded });
        };
        // 转写还没落地就等它一下（否则可能既发了用户原话、又发了「转交」合成消息）。
        const pending = pendingUtteranceRef.current;
        if (pending) void pending.then((ok) => emit(ok || userForwardedRef.current));
        else emit(userForwardedRef.current);
      },
      onError: (message: string) => {
        setNotice(`${message}，已切回原有语音对话。`);
        setAvailability('unavailable');
        stop();
      },
    };
    // ⭐⭐ WebKit 硬规则（plan 197 §26，2026-12-25 真机复现）：getUserMedia 必须由用户
    //    手势直接驱动 —— 此前先 await IPC 启动引擎（最长 60 秒）再开麦，手势早已失效，
    //    WebView 抛 `SecurityError: The operation is insecure`。因此 start 的第一个动作
    //    就是在点击任务的同步链上预开麦，随后把已开好的麦克风交给全双工会话接管；
    //    引擎启动期间的音频块暂被丢弃，WS 就绪后自然接上。
    userForwardedRef.current = false;
    pendingUtteranceRef.current = null;
    userSegmenterRef.current = createOmniUtteranceSegmenter({
      onUtterance: (pcm) => {
        const job = transcribeUtterance(pcm);
        pendingUtteranceRef.current = job;
        void job.finally(() => {
          if (pendingUtteranceRef.current === job) pendingUtteranceRef.current = null;
        });
      },
    });

    let pendingMic: OmniMicCapture | null = null;
    try {
      pendingMic = new OmniMicCapture({ onChunk: () => {}, onLevel: callbacks.onLevel });
      await pendingMic.start();

      // 云端备选通道（默认关闭）：不启动本机 8.3 GB 模型，音频出本机且按量计费。
      // ⭐ plan 197 §31 —— 启动可能长达数十秒（首次加载 8.3 GB 模型），必须让用户
      //   看到「正在发生什么」，否则就是真机反馈的「本地双工模型没有响应」。
      setNotice(
        channel === 'cloud'
          ? '正在连接云端实时语音…'
          : '正在启动端侧语音引擎（首次加载模型约需数十秒），请稍候…',
      );
      if (channel === 'cloud') {
        const session = createOmniDuplexSession(MODELBEST_REALTIME_URL, callbacks, {
          channel: 'cloud',
          apiKey: cloudConfig.apiKey,
          micCapture: pendingMic,
        });
        pendingMic = null; // 所有权已交给会话
        sessionRef.current = session;
        await session.start();
        setActive(true);
        setNotice('云端 MiniCPM-o 4.5 实时通道 · 可直接开口打断');
        return true;
      }

      // ⭐ plan 197 §34 —— 先等后台预热收尾（最多 OMNI_PREWARM_WAIT_MAX_MS）：
      //    服务端同一时刻只允许一条 omni_init（两条会各自持一份 8.3 GB 模型）。
      await Promise.race([
        ensurePrewarmed(),
        new Promise<void>((resolve) => setTimeout(resolve, OMNI_PREWARM_WAIT_MAX_MS)),
      ]);
      const probe = await invoke<OmniVoiceProbe>('omni_voice_start');
      setNeedInstall(!probe.installed);
      if (!probe.wsUrl) {
        pendingMic?.stop();
        pendingMic = null;
        setAvailability('unavailable');
        setNotice(
          probe.installed
            ? '端侧语音引擎未能启动，已用原有语音对话。'
            : '端侧语音模型未安装，可去「语音识别」一键下载；当前用原有语音对话。',
        );
        return false;
      }
      const session = createOmniDuplexSession(probe.wsUrl, callbacks, { micCapture: pendingMic });
      pendingMic = null; // 所有权已交给会话
      sessionRef.current = session;
      await session.start();
      setActive(true);
      setNotice('端侧语音开启，可直接开口打断');
      return true;
    } catch (e) {
      pendingMic?.stop();
      pendingMic = null;
      stop();
      setAvailability('unavailable');
      const detail = describeOmniStartError(String(e));
      setNotice(`端侧语音启动失败（${detail}），已用原有语音对话。`);
      return false;
    }
  }, [enabled, stop, channel, cloudConfig.apiKey, availability, ensurePrewarmed, transcribeUtterance]);

  useEffect(() => () => release(), [release]);

  return {
    availability,
    notice,
    subtitle,
    level,
    active,
    needInstall,
    gate,
    openVoiceSettings: () => navigateToSettings('voice'),
    channel,
    cloudConfig,
    setCloudConfig,
    start,
    stop,
    suspend,
    reply,
  };
}
