/**
 * Shared voice configuration resolver.
 *
 * Extracts and merges per-employee voice settings with global defaults,
 * resolves local STT service URLs, and produces ready-to-use STT/TTS option objects.
 *
 * Used by both Stage (useStageVoiceChat) and Overlay (OverlayAvatar)
 * to ensure identical configuration behaviour across windows.
 *
 * ── v1.0.34 / plan 097：语音配置解析**收敛到单一真相源** ──────────────────
 *
 * 修复前，「语音配置怎么合并」「用哪个识别 provider」这两件事散在**四处**：
 *   ① `stage/components/ceo-chat.tsx`（老板页）
 *   ② `components/SessionPanel/index.tsx`（员工会话页）
 *   ③ `hooks/useResolvedVoiceConfig.ts`（本文件 —— 浮窗 + 语音会话共用）
 *   ④ `components/SettingsPanel/VoiceTab.tsx`（设置页）
 *
 * 且 ①②③ 的**合并规则各不相同**（见 `services/stt-provider.ts` 的对照表）
 * ⇒ 同一份配置在不同页面解析出不同结果。
 *
 * ⇒ 现在：
 *   - **合并**：`services/stt-provider.ts` 的 `mergeVoiceSettings()`（唯一一份）；
 *   - **用哪个 provider**：`resolveSttPlan()`（唯一一份）——
 *     本地服务没起 ⇒ **自动降级到浏览器默认（Web Speech API）**，
 *     而不是让麦克风彻底不可用（用户 2026-11-06 报的那条）。
 */

import { useMemo, useRef } from 'react';
import type { STTOptions } from '../services/stt';
import { isWebSpeechSupported } from '../services/stt';
import type { TTSOptions } from '../services/tts';
import {
  resolveSttLocalUrl,
  type AigcPackageLike,
  type SttModelEntryLike,
} from '../services/stt-endpoint';
import {
  collectCloudSttCandidates,
  mergeVoiceSettings,
  resolveSttPlan,
  sttProviderLabel,
  type SttPlan,
} from '../services/stt-provider';
import { resolveEntryApiKey } from '../services/llm';

interface AigcInstanceLike {
  id: string;
  status: string;
  port?: number | null;
}

type ModelEntryLike = SttModelEntryLike;

/**
 * ⭐ v1.0.34 / plan 097 —— 语音配置的**宿主**（结构化最小面）。
 *
 * `Employee`（老板页 / 浮窗）与 `CharacterCard`（员工会话页）**字段形状不同**
 * —— 前者有 `extensions.voice`，后者只有 `voice` ⇒ 用结构化最小面统一。
 */
export interface VoiceConfigOwner {
  id?: string;
  name?: string;
  voice?: unknown;
  extensions?: unknown;
}

export interface ResolvedVoiceConfig {
  /** Merged voice settings (global + per-employee overrides) */
  effectiveVoiceSettings: Record<string, unknown>;
  /** Resolved local STT endpoint URL, if applicable */
  resolvedSttLocalUrl: string | undefined;
  /** Options ready for useSTT() */
  sttOptions: STTOptions;
  /** ⭐ v1.0.34 / plan 097：识别方案计划（首选 + 备选 + 降级说明）。 */
  sttPlan: SttPlan;
  /** Options ready for useTTS() */
  ttsOptions: TTSOptions;
  /** Whether the employee falls back to global voice settings */
  useGlobalVoice: boolean;
  /** Raw per-employee voice config from extensions.voice */
  charVoice: Record<string, unknown> | undefined;
  /** Custom wake word from employee config (note: actual wake word detection depends on Rust ONNX model) */
  wakeWord: string | undefined;
  /** Whether wake word listening is enabled (default: true) */
  enableWakeWord: boolean;
  /** Custom stop commands from employee config */
  stopCommands: string[] | undefined;
}

export function useResolvedVoiceConfig(
  employee: VoiceConfigOwner | null | undefined,
  globalVoiceSettings: Record<string, unknown> | undefined,
  aigcInstances: AigcInstanceLike[],
  modelEntries: ModelEntryLike[],
  /** aigc 模型包（`state.aigc.packages`）—— 把「模型条目」桥接到「运行实例」的关键。 */
  aigcPackages: AigcPackageLike[] = [],
): ResolvedVoiceConfig {
  // ── ① 合并（唯一一份规则）────────────────────────────────────────────
  //
  // ⭐ v1.0.34 / plan 097：员工级语音配置有**两个落点** ——
  //   `employee.voice`（老板页读这个）与 `employee.extensions.voice`（其余读这个）。
  //   修复前各读各的 ⇒ 同一个员工在不同页面拿到不同配置。
  //   现在**两个都读**（`voice` 优先），再交给 `mergeVoiceSettings` 统一合并。
  const charVoice: Record<string, unknown> | undefined = (employee as any)?.voice
    ? ((employee as any).voice as Record<string, unknown>)
    : (employee as any)?.extensions?.voice;

  const merged = useMemo(
    () => mergeVoiceSettings({ globalVoice: globalVoiceSettings, employeeVoice: charVoice }),
    [globalVoiceSettings, charVoice],
  );
  const { settings: effectiveVoiceSettings, useGlobalVoice } = merged;

  // Resolve local STT URL —— ⭐ **唯一实现**（services/stt-endpoint.ts）。
  // 修复前这里是一份逐字副本（另两份在 ceo-chat.tsx / SessionPanel/index.tsx）
  // ⇒ 三份规则各自漂移过一次（2026-11-06 用户实测：CEO 语音指向一个没人监听的端口）。
  const resolvedSttLocalUrl = useMemo(
    () =>
      resolveSttLocalUrl({
        provider: effectiveVoiceSettings.sttProvider as string | undefined,
        engineId: effectiveVoiceSettings.sttEngineId as string | undefined,
        explicitUrl: effectiveVoiceSettings.sttLocalUrl as string | undefined,
        entries: modelEntries,
        instances: aigcInstances,
        packages: aigcPackages,
      }),
    [
      effectiveVoiceSettings.sttProvider,
      effectiveVoiceSettings.sttEngineId,
      effectiveVoiceSettings.sttLocalUrl,
      aigcInstances,
      modelEntries,
      aigcPackages,
    ]);

  // ── ② 识别方案计划（唯一一份）─────────────────────────────────────────
  const sttPlan = useMemo(() => {
    const configuredProvider = (effectiveVoiceSettings.sttProvider as string) || 'web-speech-api';
    return resolveSttPlan({
      configured: {
        provider: configuredProvider,
        apiKey: effectiveVoiceSettings.sttApiKey as string | undefined,
        baseUrl: effectiveVoiceSettings.sttBaseUrl as string | undefined,
        model: effectiveVoiceSettings.sttModel as string | undefined,
        language: (effectiveVoiceSettings.sttLanguage as string) || 'zh-CN',
        localUrl: resolvedSttLocalUrl,
      },
      webSpeechAvailable: isWebSpeechSupported(),
      cloudCandidates: collectCloudSttCandidates(
        modelEntries as any,
        (entry) => resolveEntryApiKey(entry as any),
      ),
      language: (effectiveVoiceSettings.sttLanguage as string) || 'zh-CN',
    });
  }, [effectiveVoiceSettings, resolvedSttLocalUrl, modelEntries]);

  const sttOptions: STTOptions = useMemo(
    () => ({
      provider: sttPlan.active?.provider ?? 'web-speech-api',
      apiKey: sttPlan.active?.apiKey ?? (effectiveVoiceSettings.sttApiKey as string | undefined),
      baseUrl: sttPlan.active?.baseUrl ?? (effectiveVoiceSettings.sttBaseUrl as string | undefined),
      model: sttPlan.active?.model ?? (effectiveVoiceSettings.sttModel as string | undefined),
      language: sttPlan.active?.language ?? (effectiveVoiceSettings.sttLanguage as string) ?? 'zh-CN',
      localModelPath: effectiveVoiceSettings.sttLocalModelPath as string | undefined,
      localUrl: sttPlan.active?.localUrl ?? resolvedSttLocalUrl,
      vadThreshold: (effectiveVoiceSettings.vadThreshold as number) ?? 0.02,
      // ⭐ v1.0.37 / plan 153 —— 静音多久算「一句说完」（切段出字的节奏）。
      //   由**设置页**控制（`voice.sttSegmentSilenceMs`），默认 1500ms。
      segmentSilenceMs: (effectiveVoiceSettings.sttSegmentSilenceMs as number | undefined) ?? 1500,
      // ⭐ 备选方案（本地服务没起时按顺序尝试）。
      fallbacks: sttPlan.fallbacks,
      // ⭐ 静态降级提示（配置本身就不可用时，一句话说明「换成了什么」）。
      notice:
        sttPlan.degradedReason && sttPlan.active
          ? `你配置的识别方式当前不可用（${sttPlan.degradedReason}），已自动改用${
              sttPlan.active.label ?? sttProviderLabel(sttPlan.active.provider)
            }`
          : undefined,
    }),
    [sttPlan, effectiveVoiceSettings, resolvedSttLocalUrl],
  );

  const ttsOptions: TTSOptions = useMemo(
    () => ({
      provider: (effectiveVoiceSettings.ttsProvider as string) || 'edge-tts',
      apiKey: effectiveVoiceSettings.ttsApiKey as string | undefined,
      baseUrl: effectiveVoiceSettings.ttsBaseUrl as string | undefined,
      model: effectiveVoiceSettings.ttsModel as string | undefined,
      voice: (effectiveVoiceSettings.ttsVoice as string) || undefined,
      speed: (effectiveVoiceSettings.ttsSpeed as number) ?? 1.0,
      pitch: (effectiveVoiceSettings.ttsPitch as number) ?? 1.0,
    }),
    [effectiveVoiceSettings]
  );

  // Parse custom voice commands from employee config
  const wakeWordRaw = (charVoice?.wakeWord as string | undefined)
    || (globalVoiceSettings?.wakeWord as string | undefined);
  // Support multiple wake words separated by semicolons (both ASCII and full-width)
  const wakeWordList = wakeWordRaw
    ? wakeWordRaw.split(/;|；/).map((w) => w.trim()).filter((w) => w.length > 0)
    : [];
  const wakeWord = wakeWordList[0] || wakeWordRaw || undefined;
  // ⭐ v1.0.37 / plan 152 —— 唤醒词**默认关闭**。
  //
  // 旧口径是「未设过 = 开启」（`!== false`）⇒ 用户从没碰过这个开关，
  // 应用也会在进 Stage 时自动打开**常驻麦克风**的唤醒词监听
  // （Rust 侧当时还是「音量门限仿真」⇒ 环境噪音就能唤醒自己）。
  // ⇒ 现在只有**用户显式打开**才会启用。
  const enableWakeWord = (globalVoiceSettings?.enableWakeWord as boolean | undefined) === true;
  const stopCommands = (charVoice?.stopCommands as string[] | undefined)
    || (globalVoiceSettings?.stopCommands as string[] | undefined);

  // Debug log on provider change (render-time, fires once per change)
  const lastProviderRef = useRef(sttOptions.provider);
  if (lastProviderRef.current !== sttOptions.provider) {
    console.log('[useResolvedVoiceConfig] STT config changed:', {
      provider: sttOptions.provider,
      configuredProvider: sttPlan.configuredProvider,
      degradedReason: sttPlan.degradedReason,
      localUrl: sttOptions.localUrl,
      employeeId: employee?.id,
      employeeName: employee?.name,
      useGlobalVoice,
      hasCharVoice: !!charVoice,
      wakeWord,
      stopCommands,
    });
    lastProviderRef.current = sttOptions.provider;
  }

  return {
    effectiveVoiceSettings,
    resolvedSttLocalUrl,
    sttOptions,
    sttPlan,
    ttsOptions,
    useGlobalVoice,
    charVoice,
    wakeWord,
    enableWakeWord,
    stopCommands,
  };
}
