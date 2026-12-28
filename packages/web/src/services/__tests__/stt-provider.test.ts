/**
 * 「语音识别 provider 解析」的单测 —— v1.0.34 / plan 097。
 *
 * 守的是**两条唯一性**背后的行为：
 *   ① **配置合并** `mergeVoiceSettings` —— 全局设置 vs 员工级覆盖；
 *   ② **方案计划** `resolveSttPlan` —— 「实际用哪个 provider + 备选 + 为什么降级」。
 *
 * 背景（用户 2026-11-06 报）：「打开话筒 ⇒ 报『本地 FunASR 服务未启动』」，
 * 并追问「不能使用浏览器默认的吗？用户不能本地安装 FunASR 啊，
 * 必须确保没有安装本地模型的时候也能使用」。
 *
 * ⇒ 关键契约：**配置的 provider 不可用时，必须能落到浏览器默认
 *   （Web Speech API）** —— 零配置、不需要装任何东西。
 */
import { describe, expect, it } from 'vitest';

import {
  collectCloudSttCandidates,
  mergeVoiceSettings,
  resolveSttPlan,
  sttCandidateIssue,
  sttProviderLabel,
  type SttCandidate,
} from '../stt-provider';

const webSpeech: SttCandidate = {
  provider: 'web-speech-api',
  language: 'zh-CN',
  label: '浏览器语音识别',
};

const cloud: SttCandidate = {
  provider: 'openai-compatible',
  apiKey: 'sk-test',
  baseUrl: 'https://example.test/v1',
  model: 'whisper-1',
  label: '云端 Whisper',
};

describe('mergeVoiceSettings —— 合并规则（唯一一份）', () => {
  it('G1 没有员工级配置 ⇒ 用全局', () => {
    const r = mergeVoiceSettings({ globalVoice: { sttProvider: 'web-speech-api' } });
    expect(r.useGlobalVoice).toBe(true);
    expect(r.hasEmployeeOverride).toBe(false);
    expect(r.settings.sttProvider).toBe('web-speech-api');
  });

  it('G2 ⭐ 员工级**自带**语音字段 ⇒ 视为覆盖（不必显式关掉全局开关）', () => {
    const r = mergeVoiceSettings({
      globalVoice: { sttProvider: 'web-speech-api', sttLanguage: 'zh-CN' },
      employeeVoice: { sttProvider: 'funasr-local' },
    });
    expect(r.hasEmployeeOverride).toBe(true);
    expect(r.useGlobalVoice).toBe(false);
    expect(r.settings.sttProvider).toBe('funasr-local');
    // ⭐ 没被员工级覆盖的字段**仍继承全局**（语言等）。
    expect(r.settings.sttLanguage).toBe('zh-CN');
  });

  it('G3 ⭐ 显式 `useGlobalVoice === false` ⇒ 用员工级配置', () => {
    const r = mergeVoiceSettings({
      globalVoice: { sttProvider: 'web-speech-api' },
      employeeVoice: { useGlobalVoice: false, ttsProvider: 'edge-tts' },
    });
    expect(r.useGlobalVoice).toBe(false);
    expect(r.settings.ttsProvider).toBe('edge-tts');
  });

  it('G4 员工级**只有** useGlobalVoice 开关、没有语音字段 ⇒ 仍用全局', () => {
    const r = mergeVoiceSettings({
      globalVoice: { sttProvider: 'web-speech-api' },
      employeeVoice: { useGlobalVoice: true },
    });
    expect(r.hasEmployeeOverride).toBe(false);
    expect(r.useGlobalVoice).toBe(true);
    expect(r.settings.sttProvider).toBe('web-speech-api');
  });

  it('G4b ⭐ 显式 useGlobalVoice:true **优先于**残留的员工级字段（用户 2026-11-25 现场）', () => {
    // CEO 的 extensions.voice 真机数据：勾了「使用全局默认语音设置」，
    // 但旧版本切开关时没清掉 sttLocalUrl=10095 + 旧的 sttEngineId。
    // ⇒ 必须按显式开关用全局，绝不能拿 10095 去探活再降级到浏览器。
    const r = mergeVoiceSettings({
      globalVoice: { sttProvider: 'funasr-local', sttEngineId: 'local-stt-sensevoice' },
      employeeVoice: {
        useGlobalVoice: true,
        sttProvider: 'funasr-local',
        sttEngineId: 'local-stt-funasr模型-1782387947601',
        sttLocalUrl: 'http://127.0.0.1:10095',
      },
    });
    expect(r.hasEmployeeOverride).toBe(true); // 字段确实残留（给 UI 显示用）
    expect(r.useGlobalVoice).toBe(true); // ⭐ 但显式 true 优先 ⇒ 用全局
    expect(r.settings.sttLocalUrl).toBeUndefined(); // 10095 不再泄漏进生效配置
    expect(r.settings.sttEngineId).toBe('local-stt-sensevoice');
  });
});

describe('sttCandidateIssue —— 静态可用性', () => {
  it('G5 本地型没有端点 ⇒ 不可用（没东西可连）', () => {
    expect(sttCandidateIssue({ provider: 'funasr-local' }, { webSpeechAvailable: true }))
      .toContain('本地语音识别服务未启动');
  });

  it('G6 本地型有端点 ⇒ 静态可用（但**运行时要探活**）', () => {
    expect(
      sttCandidateIssue(
        { provider: 'funasr-local', localUrl: 'http://127.0.0.1:10095' },
        { webSpeechAvailable: true },
      ),
    ).toBeUndefined();
  });

  it('G7 浏览器默认不可用（Safari）⇒ 不可用', () => {
    expect(sttCandidateIssue(webSpeech, { webSpeechAvailable: false })).toBeTruthy();
  });

  it('G8 云端缺 API Key / baseUrl ⇒ 不可用', () => {
    expect(
      sttCandidateIssue({ provider: 'openai-compatible', baseUrl: 'x' }, { webSpeechAvailable: true }),
    ).toBeTruthy();
    expect(
      sttCandidateIssue({ provider: 'openai-compatible', apiKey: 'k' }, { webSpeechAvailable: true }),
    ).toBeTruthy();
  });
});

describe('resolveSttPlan —— 方案计划（唯一一份）', () => {
  it('G9 ⭐ 没配置 ⇒ 零配置用浏览器默认', () => {
    const plan = resolveSttPlan({ webSpeechAvailable: true });
    expect(plan.active?.provider).toBe('web-speech-api');
    expect(plan.degradedReason).toBeUndefined();
  });

  it('G10 ⭐ 本地模型没配端点 ⇒ **自动降级到浏览器默认**（用户不装本地模型也能用）', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'funasr-local' },
      webSpeechAvailable: true,
    });
    expect(plan.active?.provider).toBe('web-speech-api');
    expect(plan.configuredProvider).toBe('funasr-local');
    expect(plan.degradedReason).toContain('本地语音识别服务未启动');
  });

  it('G11 ⭐ 本地模型**有**端点 ⇒ 就用它，但标成「运行时要探活」', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'funasr-local', localUrl: 'http://127.0.0.1:10095' },
      webSpeechAvailable: true,
    });
    expect(plan.active?.provider).toBe('funasr-local');
    expect(plan.needsProbe).toBe(true);
    // ⭐ 备选里必须有浏览器默认（探活失败时立刻顶上）。
    expect(plan.fallbacks.map((f) => f.provider)).toContain('web-speech-api');
  });

  it('G12 浏览器默认也不可用 ⇒ 落到已配好凭据的云端', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'funasr-local' },
      webSpeechAvailable: false,
      cloudCandidates: [cloud],
    });
    expect(plan.active?.provider).toBe('openai-compatible');
    expect(plan.degradedReason).toBeTruthy();
  });

  it('G13 ⭐ 什么都不可用 ⇒ active 为 null（**不假装能用**）', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'funasr-local' },
      webSpeechAvailable: false,
    });
    expect(plan.active).toBeNull();
    expect(plan.degradedReason).toBeTruthy();
  });

  it('G14 首选是浏览器默认时，备选里**不再**重复它', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'web-speech-api' },
      webSpeechAvailable: true,
      cloudCandidates: [cloud],
    });
    expect(plan.active?.provider).toBe('web-speech-api');
    expect(plan.fallbacks.map((f) => f.provider)).toEqual(['openai-compatible']);
  });

  it('G15 云端型缺 API Key ⇒ 降级到浏览器默认', () => {
    const plan = resolveSttPlan({
      configured: { provider: 'openai-compatible', baseUrl: 'https://x.test' },
      webSpeechAvailable: true,
    });
    expect(plan.active?.provider).toBe('web-speech-api');
    expect(plan.degradedReason).toContain('API Key');
  });
});

describe('collectCloudSttCandidates', () => {
  it('G16 只收「云端 API 型 + 凭据齐全」的条目', () => {
    const candidates = collectCloudSttCandidates([
      // ✅ 凭据齐全（key 在条目上）
      { id: 'a', name: 'Whisper', type: 'stt', category: 'api', enabled: true, baseUrl: 'https://x.test', apiKey: 'sk-a' },
      // ❌ 缺 API Key（收了等于把用户推进另一个错误弹窗）
      { id: 'b', name: '无 Key', type: 'stt', category: 'api', enabled: true, baseUrl: 'https://y.test' },
      // ❌ 本地型
      { id: 'c', name: '本地', type: 'stt', category: 'local', enabled: true },
      // ❌ 不是 STT
      { id: 'd', name: '不是 STT', type: 'llm', category: 'api', enabled: true, baseUrl: 'https://z.test' },
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].label).toBe('Whisper');
  });

  it('G16b ⭐ key 存在 auth.json（由 resolveEntryApiKey 提供）时也能收进来', () => {
    const candidates = collectCloudSttCandidates(
      [
        { id: 'a', name: 'Whisper', type: 'stt', category: 'api', enabled: true, baseUrl: 'https://x.test' },
      ],
      () => 'sk-from-auth',
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].apiKey).toBe('sk-from-auth');
  });
});

describe('sttProviderLabel', () => {
  it('G17 浏览器默认有中文名（降级提示用）', () => {
    expect(sttProviderLabel('web-speech-api')).toBe('浏览器语音识别');
  });
});
