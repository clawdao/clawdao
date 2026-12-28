/**
 * services/voice/omniStageBridge.ts —— 全双工语音 × 舞台数字人 的接线桥（plan 197 A4）。
 *
 * 一条下行音频，两个出口（同一份数据，不做二次采集）：
 *
 * ```
 * 全双工下行 PCM（24 kHz float32）
 *   ├─ ① 扬声器         （omniDuplex 的 OmniStreamPlayer，既有）
 *   ├─ ② live-studio    （本桥：float32 → int16 流 → StagePanel → stagePushAudio → 视频帧）
 *   └─ ③ 字幕 + 图片形象动效（降级出口：live-studio 不可达时唯一的出口）
 * ```
 *
 * 可达性判据只有一条：`stageInfo().reachable`（live-studio 自己在 `reachable` 里
 * 已经算了 liveact-server）。**不可达 / 未配置 ⇒ 显式降级**（`mode='degraded'` +
 * `notice`，宿主必须展示，绝不静默）；降级态按 `OMNI_STAGE_PROBE_RETRY_MS` 重探，
 * 用户中途把 live-studio 起起来时下一轮说话自动接上；用户也可点「立即重试」
 * （`retryNow`）绕过退避窗口。
 *
 * ⭐ 这里是**纯模块**（无 React、无 Redux）：全双工 hook 负责喂数据，
 *    `SpotlightArea` 负责读快照并选渲染路径（live ⇒ StagePanel / degraded ⇒ 图片形象）。
 *
 * @see packages/web/src/services/voice/omniDuplex.ts
 * @see packages/web/src/stage/components/spotlight-area.tsx
 * @see packages/web/src/components/StagePanel/index.tsx
 */

import { getLiveStudioBaseUrl, stageInfo, type StageInfo } from '../livestudio/livestudioClient';
import { float32ToPcm16, OMNI_OUTPUT_SAMPLE_RATE } from './omniPcm';

/** `idle` 探测中 / `live` 已接上 live-studio 口型 / `degraded` 显式降级。 */
export type OmniStageMode = 'idle' | 'live' | 'degraded';

export interface OmniStageSnapshot {
  mode: OmniStageMode;
  /** 全双工会话是否在前台运行（false = 舞台保持原样，不接管）。 */
  active: boolean;
  /** 下行音频此刻是否在播报（驱动图片形象 SPEAKING 动效 / 口型）。 */
  speaking: boolean;
  /** 当前回合的全双工字幕（与输入框上方那条同源）。 */
  subtitle: string;
  /** 显式降级 / 错误说明；`null` = 正常。 */
  notice: string | null;
  /** live 状态下的 stage 会话 id（StagePanel / stagePushAudio 用）。 */
  sessionId: string | null;
}

/** 未接管态的初始快照（每次 end() 换一个新对象）。 */
export function omniStageIdleSnapshot(): OmniStageSnapshot {
  return {
    mode: 'idle',
    active: false,
    speaking: false,
    subtitle: '',
    notice: null,
    sessionId: null,
  };
}

/** 降级态的重探间隔：用户中途启动 live-studio 时能自动接上（无需重开会话）。 */
export const OMNI_STAGE_PROBE_RETRY_MS = 15_000;
/**
 * ⭐ 重探的**指数退避上限**（15s → 30s → 60s → 120s）。
 *
 * live-studio 是外部应用，默认没启动 ⇒ 每 15s 一次无条件重探只是在白打
 * 一个必然失败的请求（用户看到控制台反复报同一个错）。连续失败按 2× 退避，
 * 用户真把 live-studio 起起来后仍在 2 分钟内自动接上。
 */
export const OMNI_STAGE_PROBE_RETRY_MAX_MS = 120_000;
/** 探测未回期间 / 背压时最多缓存的音频块数（口型可以丢帧，但不能落后于声音）。 */
export const OMNI_STAGE_MAX_QUEUED = 8;

export interface OmniStageDeps {
  probe: () => Promise<StageInfo>;
  baseUrl: () => string;
  now: () => number;
}

export interface OmniStageBridge {
  getSnapshot(): OmniStageSnapshot;
  subscribe(listener: () => void): () => void;
  /** 全双工会话开始（hook 在 start 成功后调用）：清场 + 起探测。 */
  begin(): void;
  /** 全双工会话结束（stop / suspend）：关流 + 回到未接管态。 */
  end(): void;
  setSpeaking(speaking: boolean): void;
  setSubtitle(subtitle: string): void;
  /**
   * 喂一块下行音频（24 kHz float32）。live ⇒ 进 StagePanel 的 int16 流；
   * 探测中 ⇒ 先缓存等判据；degraded ⇒ 丢弃（并到间隔就重探）。
   */
  feedAudio(pcm: Float32Array, sampleRate?: number): void;
  /** live 状态下给 StagePanel 消费的 PCM 流（其余状态为 null）。 */
  getAudioStream(): ReadableStream<{ pcm: Int16Array }> | null;
  /** 会话中途 live-studio 掉线（StagePanel 上报）：显式降级，不许静默。 */
  degrade(reason: string): void;
  /**
   * ⭐ 用户主动「立即重试」：降级态下绕过退避窗口（清失败计数与间隔）立刻重探一次。
   * 未接管 / 已 live / 探测在途 ⇒ 不重复发（在途那次回来自然更新快照）。
   */
  retryNow(): void;
}

export function createOmniStageBridge(deps: Partial<OmniStageDeps> = {}): OmniStageBridge {
  const probe = deps.probe ?? stageInfo;
  const baseUrl = deps.baseUrl ?? getLiveStudioBaseUrl;
  const now = deps.now ?? Date.now;

  let snapshot: OmniStageSnapshot = omniStageIdleSnapshot();
  const listeners = new Set<() => void>();

  let stream: ReadableStream<{ pcm: Int16Array }> | null = null;
  let streamController: ReadableStreamDefaultController<{ pcm: Int16Array }> | null = null;
  let pendingProbe: Promise<void> | null = null;
  let lastProbeAt = 0;
  /** 连续探测失败次数（用于降级态重探的指数退避）。 */
  let probeFailures = 0;
  /** 会话代次：begin / end 递增，探测回来的旧结果比对后代次不同就作废。 */
  let sessionGen = 0;
  /** 探测判据出来之前先到的音频块（有界）。 */
  let buffered: Int16Array[] = [];

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const setSnapshot = (next: OmniStageSnapshot): void => {
    snapshot = next;
    emit();
  };

  const openStream = (): void => {
    closeStream();
    stream = new ReadableStream<{ pcm: Int16Array }>({
      start(controller) {
        streamController = controller;
      },
      cancel() {
        streamController = null;
      },
    });
  };

  function closeStream(): void {
    const controller = streamController;
    streamController = null;
    stream = null;
    if (controller) {
      try {
        controller.close();
      } catch {
        /* 已关闭 */
      }
    }
  }

  const pushChunk = (chunk: Int16Array): void => {
    const controller = streamController;
    if (!controller) return;
    // 背压：消费方（StagePanel → stagePushAudio）跟不上就丢新块 —— 口型可以落后，
    // 但不能越积越多让口型比声音晚几秒。
    if (controller.desiredSize !== null && controller.desiredSize <= 0) return;
    try {
      controller.enqueue({ pcm: chunk });
    } catch {
      /* 流已被宿主取消 */
    }
  };

  const applyDegraded = (reason: string): void => {
    buffered = [];
    closeStream();
    setSnapshot({
      ...snapshot,
      mode: 'degraded',
      sessionId: null,
      notice: `${reason} ⇒ 已降级为图片形象动效 + 字幕`,
    });
  };

  const applyLive = (): void => {
    const sessionId = `omni-${Math.random().toString(36).slice(2, 10)}`;
    // 先开流再发快照：宿主拿到 mode='live' 重渲染时 getAudioStream() 已经有对象。
    openStream();
    setSnapshot({ ...snapshot, mode: 'live', sessionId, notice: null });
    const pending = buffered;
    buffered = [];
    for (const chunk of pending) pushChunk(chunk);
  };

  /** 当前这次重探要等的间隔：连续失败按 2× 退避，封顶 OMNI_STAGE_PROBE_RETRY_MAX_MS。 */
  const retryDelayMs = (): number =>
    Math.min(
      OMNI_STAGE_PROBE_RETRY_MS * Math.pow(2, Math.max(0, probeFailures - 1)),
      OMNI_STAGE_PROBE_RETRY_MAX_MS,
    );

  const runProbe = (): Promise<void> => {
    if (pendingProbe) return pendingProbe;
    if (!snapshot.active) return Promise.resolve();
    lastProbeAt = now();
    const url = baseUrl();
    const gen = sessionGen;
    const stale = () => gen !== sessionGen || !snapshot.active;
    pendingProbe = (async () => {
      try {
        const info = await probe();
        if (stale()) return; // 探测期间会话已结束 / 重开 ⇒ 结果作废
        if (info?.reachable) {
          probeFailures = 0;
          applyLive();
        } else {
          probeFailures += 1;
          // live-studio 自己回了话（reachable=false + error）⇒ 没连上的是它的上游
          // liveact-server，不能写成「live-studio 不可达」—— 用户要去起的是上游。
          applyDegraded(
            info?.error
              ? `live-studio 已连接，但数字人渲染上游未就绪（${url} → ${info.error}）`
              : `live-studio 未连接（${url}）`,
          );
        }
      } catch (e) {
        if (stale()) return;
        probeFailures += 1;
        const detail = e instanceof Error ? e.message : String(e);
        applyDegraded(`live-studio 未连接（${url}：${detail}）`);
      } finally {
        if (gen === sessionGen) pendingProbe = null;
      }
    })();
    return pendingProbe;
  };

  return {
    getSnapshot: () => snapshot,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    begin(): void {
      sessionGen += 1;
      buffered = [];
      pendingProbe = null;
      probeFailures = 0;
      closeStream();
      setSnapshot({
        mode: 'idle',
        active: true,
        speaking: false,
        subtitle: '',
        notice: null,
        sessionId: null,
      });
      void runProbe();
    },

    end(): void {
      sessionGen += 1;
      buffered = [];
      pendingProbe = null;
      closeStream();
      if (!snapshot.active && snapshot.mode === 'idle') return;
      setSnapshot(omniStageIdleSnapshot());
    },

    setSpeaking(speaking: boolean): void {
      if (snapshot.speaking === speaking) return;
      setSnapshot({ ...snapshot, speaking });
    },

    setSubtitle(subtitle: string): void {
      if (snapshot.subtitle === subtitle) return;
      setSnapshot({ ...snapshot, subtitle });
    },

    feedAudio(pcm: Float32Array, _sampleRate: number = OMNI_OUTPUT_SAMPLE_RATE): void {
      if (!snapshot.active || pcm.length === 0) return;
      const chunk = float32ToPcm16(pcm);
      if (snapshot.mode === 'live') {
        pushChunk(chunk);
        return;
      }
      if (snapshot.mode === 'degraded') {
        // 降级态：按（退避后的）间隔重探（用户中途起 live-studio ⇒ 下一块音频自动接上）。
        if (!pendingProbe && now() - lastProbeAt >= retryDelayMs()) void runProbe();
        return;
      }
      // idle（探测未回）：先缓存有界几块，判据出来后决定灌流还是丢弃。
      buffered.push(chunk);
      if (buffered.length > OMNI_STAGE_MAX_QUEUED) buffered.shift();
      if (!pendingProbe) void runProbe();
    },

    getAudioStream: () => stream,

    degrade(reason: string): void {
      if (!snapshot.active) return;
      applyDegraded(reason);
    },

    retryNow(): void {
      if (!snapshot.active || snapshot.mode === 'live' || pendingProbe) return;
      probeFailures = 0;
      lastProbeAt = 0;
      void runProbe();
    },
  };
}

/** 全进程单例：全双工 hook 写、舞台组件读（跨子树，无需 prop drilling）。 */
export const omniStageBridge: OmniStageBridge = createOmniStageBridge();

export type { StageInfo };
