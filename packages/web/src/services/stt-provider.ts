/**
 * services/stt-provider.ts —— 「语音识别用哪个 provider」的**唯一真相源**
 * （v1.0.34 / plan 097）。
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────────────────
 *
 * 用户报（2026-11-06）：「**打开话筒** ⇒ 报『本地 FunASR 服务未启动
 * （http://127.0.0.1:10095）』」⇒ 并追问「**不能使用浏览器默认的吗？**
 * **用户不能本地安装 FunASR 啊，必须确保没有安装本地模型的时候也能使用**」。
 *
 * 取证结论（详见 plan 097 §0）：
 *
 *   1. **不是「只能 FunASR」** —— 代码里本来就有 `web-speech-api`
 *      （浏览器默认）这个 provider，**且它是零配置选项**；
 *   2. **但它形同虚设** —— 只要设置里存着 `sttProvider='funasr-local'`，
 *      代码就会**直连那个本地端点**，**没有任何降级** ⇒
 *      「服务没起」= 「麦克风彻底不可用」；
 *   3. **而且当前这一步还是「先录完再报错」** —— 用户说完了话，
 *      才在转写环节炸掉 ⇒ **说的话全丢**。
 *
 * ⇒ 本模块把两件事收成**各一份**：
 *
 *   - `mergeVoiceSettings()` —— **配置合并**（全局 + 员工级覆盖）。
 *     修复前这份规则有 **3 份**逐字副本（`ceo-chat.tsx` /
 *     `SessionPanel/index.tsx` / `useResolvedVoiceConfig.ts`），
 *     且**规则不一致**（共享 hook 那份少了「员工自带字段就算覆盖」这条规则，
 *     也只读 `extensions.voice` 不读 `voice`）。
 *
 *   - `resolveSttPlan()` —— **方案计划**（首选 + 备选 + 降级说明）。
 *     纯函数、零 DOM 依赖 ⇒ 可单测；运行时的探活/降级由 `useSTT` 执行。
 *
 * ── 降级顺序（唯一口径）──────────────────────────────────────────────────
 *
 * ```
 *   用户配置的方案（本地模型 / 云端 / 浏览器默认）
 *        │ 静态不可用？（没有端点 / 缺 API Key / 浏览器不支持）
 *        ▼
 *   ① 浏览器默认（Web Speech API）—— 零配置，不需要装任何东西
 *        │ 也不可用
 *        ▼
 *   ② 已配置好凭据的云端 STT
 *        │ 也没有
 *        ▼
 *   ③ 明确的可操作报错（告诉用户去哪做什么），**不再假装能用**
 * ```
 *
 * ⭐ **本地模型的特殊之处**：它**静态可判定不可用**（没有端点 URL ⇒
 * 压根没东西可连），但「端点有、服务没起」只能**运行时探活**才知道
 * ⇒ 静态计划把它标成 `needsProbe`，由 `useSTT` 在**用户开口之前**探一次。
 */

/** ── ① 配置合并 ──────────────────────────────────────────────────────── */

/** 员工级覆盖里算「配过」的那些字段。 */
const EMPLOYEE_OVERRIDE_FIELDS = [
  'sttProvider',
  'ttsProvider',
  'sttEngineId',
  'ttsEngineId',
  'sttLocalUrl',
  'sttBaseUrl',
] as const;

export interface VoiceConfigMergeInput {
  /** 全局语音设置（`state.settings.voice`）。 */
  globalVoice?: Record<string, unknown> | null;
  /**
   * 员工级语音覆盖 —— 调用方负责取
   * `employee.voice ?? employee.extensions?.voice`
   * （两处历史写法不一致，见 `mergeVoiceSettings` 的注释）。
   */
  employeeVoice?: Record<string, unknown> | null;
}

export interface VoiceConfigMergeResult {
  /** 合并后的生效设置。 */
  settings: Record<string, unknown>;
  /** 是否用全局设置（false ⇒ 用员工级覆盖）。 */
  useGlobalVoice: boolean;
  /** 员工级是否**自带**了语音字段（⇒ 视为「用户为这个员工单独配过」）。 */
  hasEmployeeOverride: boolean;
}

/**
 * ⭐ **合并规则（唯一一份）**。
 *
 * 历史上有 **3 份**副本，规则不一致：
 *
 * | 实现 | 「员工自带字段就算覆盖」 | 读 `employee.voice` | 读 `extensions.voice` |
 * |---|---|---|---|
 * | `ceo-chat.tsx` | ✅ | ✅ | ✅ |
 * | `SessionPanel/index.tsx` | ✅ | ❌（只有 `activeCharacter?.voice`） | ❌ |
 * | `useResolvedVoiceConfig.ts`（旧） | ❌ | ❌ | ✅ |
 *
 * ⇒ 同一份配置，在三个页面上可能解析出**三个不同的结果**。
 *   现在统一成「ceo-chat 那份」的规则（覆盖面最全），
 *   并且**调用方把两种取值都传进来**（合并由本函数负责）。
 *
 * ⭐ v1.0.37：显式 `useGlobalVoice: true` **优先**于「员工级字段存在」推断 ——
 *   旧版本勾选「使用全局默认」时没清掉员工级字段，历史数据里两类值共存，
 *   必须按用户的显式选择走全局（详见函数体内注释）。
 */
export function mergeVoiceSettings(input: VoiceConfigMergeInput): VoiceConfigMergeResult {
  const globalVoice = input.globalVoice ?? {};
  const employeeVoice = input.employeeVoice ?? null;

  if (!employeeVoice) {
    return { settings: globalVoice, useGlobalVoice: true, hasEmployeeOverride: false };
  }

  const hasEmployeeOverride = EMPLOYEE_OVERRIDE_FIELDS.some((f) => Boolean(employeeVoice[f]));
  // ⭐ 显式开关**优先**于「字段存在」推断（v1.0.37 / 用户 2026-11-25 现场）：
  //   用户在员工设置里勾了「使用全局默认语音设置」（`useGlobalVoice: true`），
  //   但旧版本切开关时**没清掉**员工级字段（CEO 的 extensions.voice 里仍躺着
  //   `sttLocalUrl: http://127.0.0.1:10095` + 旧的 sttEngineId）⇒
  //   旧规则 `useGlobalVoice === false ? false : !hasEmployeeOverride` 会把显式 true
  //   当成「没表达意见」⇒ 用员工级陈旧配置 ⇒ 探活 10095 必然失败 ⇒ 降级到浏览器。
  //   ⇒ 只要显式写了 true，就**必须**真用全局设置（残留字段一概忽略）。
  const useGlobalVoice =
    employeeVoice.useGlobalVoice === true
      ? true
      : employeeVoice.useGlobalVoice === false
        ? false
        : !hasEmployeeOverride;

  return {
    settings: useGlobalVoice ? globalVoice : { ...globalVoice, ...employeeVoice },
    useGlobalVoice,
    hasEmployeeOverride,
  };
}

/** ── ② 方案计划 ──────────────────────────────────────────────────────── */

/** 一个「可用的识别方案」。 */
export interface SttCandidate {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  language?: string;
  localUrl?: string;
  /** 展示名（降级提示里给用户看的）。 */
  label?: string;
}

export interface SttPlanInput {
  /** 用户配置的方案（provider + 凭据 + 已解析的本地端点）。 */
  configured?: SttCandidate | null;
  /** 浏览器默认语音识别（Web Speech API）当前是否可用。 */
  webSpeechAvailable: boolean;
  /** 已配好凭据的云端 STT 候选（按优先级）。 */
  cloudCandidates?: SttCandidate[];
  /** 语言（所有候选共用；缺省 `zh-CN`）。 */
  language?: string;
}

export interface SttPlan {
  /** 实际生效的方案（`null` ⇒ 一个都不可用 ⇒ 只能报错）。 */
  active: SttCandidate | null;
  /** 运行时备选（探活失败 / 运行时出错时依次尝试）。 */
  fallbacks: SttCandidate[];
  /** 用户原本配置的 provider（用于「已从 X 切到 Y」的提示）。 */
  configuredProvider?: string;
  /** 降级原因（人话，给用户看）。 */
  degradedReason?: string;
  /** `active` 是否需要运行时探活（本地型）。 */
  needsProbe: boolean;
}

/** 本地型 provider（需要本地端点 + 运行时探活）。 */
export function isLocalSttProvider(provider: string): boolean {
  return provider === 'funasr-local';
}

/** 云端型 provider（需要 API Key）。 */
export function isCloudSttProvider(provider: string): boolean {
  return provider === 'openai' || provider === 'openai-compatible';
}

/** provider 的中文名（给用户看的降级提示）。 */
export function sttProviderLabel(provider: string): string {
  switch (provider) {
    case 'web-speech-api':
      return '浏览器语音识别';
    case 'funasr-local':
      return '本地语音识别';
    case 'openai':
      return 'OpenAI 语音识别';
    case 'openai-compatible':
      return '云端语音识别';
    default:
      return provider;
  }
}

/**
 * ⭐ **静态可用性判定**：这个方案「现在就能用吗」。
 *
 * 返回 `undefined` = 可用；返回字符串 = 不可用的**人话原因**。
 */
export function sttCandidateIssue(
  candidate: SttCandidate | null | undefined,
  ctx: { webSpeechAvailable: boolean },
): string | undefined {
  if (!candidate) return '没有配置语音识别方式';
  switch (candidate.provider) {
    case 'web-speech-api':
      return ctx.webSpeechAvailable
        ? undefined
        : '当前环境不支持浏览器语音识别（Safari 不支持，Chrome/Edge 可用）';
    case 'funasr-local':
      return candidate.localUrl
        ? undefined
        : '本地语音识别服务未启动（或本地模型未安装）';
    case 'openai':
      return candidate.apiKey ? undefined : '云端语音识别缺少 API Key';
    case 'openai-compatible':
      return candidate.apiKey && candidate.baseUrl
        ? undefined
        : '云端语音识别缺少 API Key 或服务地址';
    default:
      return `未知的语音识别方式：${candidate.provider}`;
  }
}

/**
 * ⭐ **方案计划（唯一一份）**。
 *
 * 纯函数：输入 = 配置 + 环境能力；输出 = 「实际用哪个 + 备选 + 为什么降级」。
 */
export function resolveSttPlan(input: SttPlanInput): SttPlan {
  const language = input.language || 'zh-CN';
  const configured = input.configured ?? null;

  const webSpeech: SttCandidate | null = input.webSpeechAvailable
    ? { provider: 'web-speech-api', language, label: '浏览器语音识别' }
    : null;
  const cloud = (input.cloudCandidates ?? []).map((c) => ({ ...c, language: c.language || language }));

  // 备选序列 = 浏览器默认 → 云端。
  // ⭐ 排除与首选同 provider 的项（首选本身就是浏览器默认时，
  //   备选里不该再出现一个「浏览器默认」）。
  const alternatives: SttCandidate[] = [
    ...(webSpeech ? [webSpeech] : []),
    ...cloud,
  ].filter((c) => c.provider !== configured?.provider);

  // ── 没配置 ⇒ 直接用浏览器默认（零配置优先）────────────────────────
  if (!configured) {
    const active = alternatives[0] ?? null;
    return {
      active,
      fallbacks: alternatives.slice(1),
      needsProbe: active ? isLocalSttProvider(active.provider) : false,
    };
  }

  const configuredWithLang: SttCandidate = { ...configured, language: configured.language || language };

  // ── 配置可用 ⇒ 就用它（本地型标记 needsProbe，运行时探活）────────────
  const issue = sttCandidateIssue(configuredWithLang, {
    webSpeechAvailable: input.webSpeechAvailable,
  });
  if (!issue) {
    return {
      active: configuredWithLang,
      fallbacks: alternatives,
      configuredProvider: configuredWithLang.provider,
      needsProbe: isLocalSttProvider(configuredWithLang.provider),
    };
  }

  // ── 配置静态不可用 ⇒ 降级 ──────────────────────────────────────────
  if (alternatives.length === 0) {
    return {
      active: null,
      fallbacks: [],
      configuredProvider: configuredWithLang.provider,
      degradedReason: issue,
      needsProbe: false,
    };
  }

  const active = alternatives[0];
  return {
    active,
    fallbacks: alternatives.slice(1),
    configuredProvider: configuredWithLang.provider,
    degradedReason: issue,
    needsProbe: isLocalSttProvider(active.provider),
  };
}

/** ── ③ 从模型条目收集云端 STT 候选 ──────────────────────────────────── */

/** 收集云端候选所需的**最小**模型条目形状。 */
export interface SttEntryLike {
  id: string;
  name: string;
  type?: string;
  category?: string;
  enabled?: boolean;
  baseUrl?: string;
  apiKey?: string;
  defaultModel?: string;
  models?: string[];
}

/** 条目是不是「云端 API 型」。 */
function isCloudEntry(entry: SttEntryLike): boolean {
  if (entry.type !== 'stt') return false;
  if (entry.enabled === false) return false;
  return entry.category === 'api' || entry.category === 'cloud' || entry.category === 'remote';
}

/**
 * 从模型条目里收集**已配好凭据**的云端 STT 候选。
 *
 * ⭐ 只收「有 API Key 且有 baseUrl」的 —— 收了没配凭据的等于把用户
 *   推进另一个错误弹窗（「缺 API Key」），不如不收。
 */
export function collectCloudSttCandidates(
  entries: SttEntryLike[],
  resolveApiKey?: (entry: SttEntryLike) => string | undefined,
): SttCandidate[] {
  return entries
    .filter(isCloudEntry)
    .map((entry) => {
      const apiKey = resolveApiKey?.(entry) ?? entry.apiKey;
      return {
        provider: 'openai-compatible',
        apiKey,
        baseUrl: entry.baseUrl,
        model: entry.defaultModel || entry.models?.[0],
        label: entry.name,
      };
    })
    .filter((c) => Boolean(c.apiKey && c.baseUrl));
}
