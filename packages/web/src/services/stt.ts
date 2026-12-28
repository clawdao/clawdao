/**
 * Speech-to-Text (STT) Service
 * Multi-provider STT support with unified interface.
 */

import { resolveEntryApiKey } from './llm';
import { withLocalEndpoint } from './http/localEndpoint';
import { isTauriMode } from './tauri';
import type { SttCandidate } from './stt-provider';

export interface STTProvider {
  id: string;
  name: string;
  requiresApiKey: boolean;
  supportsStreaming: boolean;
}

export const STT_PROVIDERS: STTProvider[] = [
  { id: 'web-speech-api', name: 'Web Speech API (Browser)', requiresApiKey: false, supportsStreaming: true },
  { id: 'openai', name: 'OpenAI Whisper', requiresApiKey: true, supportsStreaming: false },
  { id: 'openai-compatible', name: 'OpenAI Compatible', requiresApiKey: true, supportsStreaming: false },
  { id: 'funasr-local', name: 'FunASR (Local)', requiresApiKey: false, supportsStreaming: false },
];

/**
 * ⭐ v1.0.37 / plan 153 —— STT 的**状态形状**（从 `hooks/useSTT.ts` 搬来）。
 *
 * 为什么要搬：`useSTT.ts` 在 plan 153 之后超过了 800 行硬阈值
 * （coding-standards §1）⇒ 类型定义与它所属的「语音契约」放在一起更合理。
 */
export interface STTState {
  transcript: string;
  isListening: boolean;
  isProcessing: boolean;
  interimTranscript: string;
  error: string | null;
  /** Detailed status for UI feedback */
  statusMessage: string;
  /**
   * ⭐ v1.0.34 / plan 097 —— **非错误**的提示。
   *
   * 典型内容：「本地语音识别服务未启动，已自动切换到浏览器语音识别」。
   * ⇒ 用户知道**发生了什么**，而不是只看到一个红色报错。
   */
  notice?: string | null;
}

export interface STTOptions {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  language?: string;
  localModelPath?: string;
  localUrl?: string;
  vadThreshold?: number;
  /**
   * ⭐ v1.0.37 / plan 153 —— **静音多久算「一句说完」**（毫秒）。
   *
   * 本地模型不是流式模型 ⇒ 只能靠「静音检测切段 → 逐段转写 → 逐段出字」
   * 来模拟实时（用户 2026-11-26：「可以实时的，一直说下去」）。
   *
   * ⭐ 这个值由**设置页**控制（`voice.sttSegmentSilenceMs`，默认 1500ms）：
   *   调小 ⇒ 出字更快、但一句话更容易被切开；
   *   调大 ⇒ 出字慢、误切少。
   */
  segmentSilenceMs?: number;
  /**
   * ⭐ 2026-12-25 用户真机反馈 —— **停顿即说完**（对话 / 对讲机模式）。
   *
   * 由「静音达到 `segmentSilenceMs`」（本地 / 云端路径）或
   * 「Web Speech 给出一条 final 结果」**进入确认窗口**，确认期内用户没有续说才
   * 触发一次，宿主据此结束本次聆听并**自动发送**（CEO 页传 `voiceTurn.finish`）。
   *
   * ⚠️ 默认不传 ⇒ 听写模式、员工会话页等所有既有调用方行为完全不变
   * （「一直说下去，最后点 ✓ 提交」）。
   */
  onSpeechDone?: () => void;
  /** 续说确认窗口（毫秒）；默认 `VOICE_DIALOG_CONFIRM_MS`（800ms）。 */
  turnEndConfirmMs?: number;
  /**
   * ⭐ plan 197 §29 —— barge-in 回调：回声门控期间检测到「持续大声」
   * （真人在说话）时触发一次；宿主应停下播报（麦克风保持开着）。
   * 不传 ⇒ 门控期间只忽略 VAD、不触发打断。
   */
  onBargeIn?: () => void;
  /**
   * ⭐ v1.0.34 / plan 097 —— **运行时备选方案**（按优先级）。
   *
   * 为什么要它：用户报「打开话筒就报『本地 FunASR 服务未启动』」——
   * 根因是**没有任何降级**：只要设置里存着 `funasr-local`，代码就直连那个
   * 端点 ⇒ 本地服务没起 = 麦克风彻底不可用。
   *
   * ⇒ 这里给出「首选不可用时按顺序尝试」的候选：
   *   - **浏览器默认（Web Speech API）** —— 零配置，不需要装任何东西；
   *   - **已配好凭据的云端 STT**。
   *
   * 候选由 `services/stt-provider.ts` 的 `resolveSttPlan()` 统一产出
   * （**唯一真相源**），这里只负责携带。
   */
  fallbacks?: SttCandidate[];
  /**
   * ⭐ v1.0.34 / plan 097 —— 宿主预先算好的**提示**（静态降级时用）。
   *
   * 例：「你配置的识别方式当前不可用（本地模型未安装），已自动改用浏览器语音识别」。
   */
  notice?: string;
}

/**
 * Transcribe audio blob to text.
 */
export async function transcribe(audioBlob: Blob, options: STTOptions): Promise<string> {
  switch (options.provider) {
    case 'openai':
      return transcribeWithOpenAI(audioBlob, options);
    case 'openai-compatible':
      return transcribeWithOpenAICompatible(audioBlob, options);
    case 'funasr-local':
      return transcribeWithFunASRLocal(audioBlob, options);
    default:
      throw new Error(`STT provider "${options.provider}" requires streaming mode. Use useSTT hook instead.`);
  }
}

async function transcribeWithOpenAI(audioBlob: Blob, options: STTOptions): Promise<string> {
  const apiKey = options.apiKey;
  if (!apiKey) throw new Error('OpenAI API key required');

  const formData = new FormData();
  formData.append('file', audioBlob, 'audio.webm');
  formData.append('model', options.model || 'whisper-1');
  if (options.language) formData.append('language', options.language);

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`OpenAI STT failed: ${error}`);
  }

  const data = await response.json();
  return data.text || '';
}

async function transcribeWithOpenAICompatible(audioBlob: Blob, options: STTOptions): Promise<string> {
  const apiKey = options.apiKey;
  const baseUrl = options.baseUrl;
  if (!apiKey) throw new Error('API key required');
  if (!baseUrl) throw new Error('Base URL required for OpenAI-compatible provider');

  const formData = new FormData();
  formData.append('file', audioBlob, 'audio.webm');
  formData.append('model', options.model || 'whisper-1');
  if (options.language) formData.append('language', options.language);

  const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`STT failed: ${error}`);
  }

  const data = await response.json();
  return data.text || '';
}

/**
 * Transcribe using local FunASR service.
 * Supports both Video Panel server-funasr and standard FunASR HTTP runtime.
 */
async function transcribeWithFunASRLocal(audioBlob: Blob, options: STTOptions): Promise<string> {
  const baseUrl = options.localUrl;
  if (!baseUrl) throw new Error('Local FunASR service URL not configured');

  const endpoint = `${baseUrl}/asr`;

  try {
    // Convert blob to Uint8Array for binary transfer via Tauri IPC
    const arrayBuffer = await audioBlob.arrayBuffer();
    const fileData = new Uint8Array(arrayBuffer);

    const { invoke } = await import('./tauri');
    const result = await invoke<{ status: number; body: string }>('proxy_http_request', {
      // ⭐ 本地 FunASR 在 127.0.0.1 ⇒ 必须带「本地端点」标记，
      // 否则 sidecar 的 SSRF 判据会回 `URL_NOT_ALLOWED: host-denylisted`。
      req: withLocalEndpoint({
        url: endpoint,
        method: 'POST',
        fileField: {
          fieldName: 'file',
          fileName: 'audio.webm',
          contentType: audioBlob.type || 'audio/webm',
          data: Array.from(fileData),
        },
        formFields: options.language ? [['language', options.language]] : [],
      }),
    });

    if (result.status < 200 || result.status >= 300) {
      throw new Error(`FunASR HTTP ${result.status}: ${result.body}`);
    }

    const data = JSON.parse(result.body);

    // Video Panel format: { code: 0, msg: 'ok', data: { text: '...' } }
    if (data.code !== undefined && data.data) {
      return data.data.text || data.data.result || '';
    }

    // OpenAI-compatible format: { text: '...' }
    // NOTE: data.text may be an empty string (no speech detected), which is valid
    if (typeof data.text === 'string') {
      return data.text;
    }

    // FunASR raw format: { result: '...' } or array
    if (data.result) {
      return typeof data.result === 'string' ? data.result : JSON.stringify(data.result);
    }

    return JSON.stringify(data);
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    // Detect common local service failure patterns and provide actionable messages
    if (/connection refused|ECONNREFUSED|无法连接|连接被拒绝/i.test(raw)) {
      throw new Error(
        `本地 FunASR 服务未启动（${options.localUrl}）。请在模型管理中启动语音识别服务，或切换到 Web Speech API。`
      );
    }
    if (/timeout|timed out/i.test(raw)) {
      throw new Error(
        `本地 FunASR 服务响应超时（${options.localUrl}）。服务可能正在启动中，请稍后再试。`
      );
    }
    // v1.0.29-pi follow-up — distinguish "peer disconnected mid-stream"
    // from the generic unknown-error case. This is a server-side
    // fault: TCP connected (so the port is right) but the server
    // closed the socket before sending any response. Almost always
    // means the FunASR Python process died while handling the
    // request — typical causes are OOM (audio blob too large for
    // the model under the current memory budget), a model
    // exception that wasn't caught, or a recent server restart
    // that left the bridge script half-loaded. Telling the user
    // "本地模型在处理音频时连接中断" + the concrete URL is the
    // difference between them staring at a raw io::Error and
    // knowing to look at the model-management page first.
    if (/peer disconnected|connection reset|broken pipe/i.test(raw)) {
      throw new Error(
        `本地模型在处理音频时连接中断（${options.localUrl}）。可能原因：模型进程 OOM、异常退出、或刚重启。请到「设置 → 模型管理」停止再启动 FunASR 模型。`
      );
    }
    // ⭐ v1.0.34 —— 被 sidecar 的 SSRF 判据拦下时，原始错误是
    //   `URL_NOT_ALLOWED: host-denylisted` —— 用户完全看不懂。
    //   （2026-11-06 实测：麦克风一开就是这句。）
    if (/URL_NOT_ALLOWED/i.test(raw)) {
      throw new Error(
        `本地语音识别服务的地址（${options.localUrl}）被安全策略拦截了。` +
        `请确认它指向本机模型服务（127.0.0.1 / localhost），或改用云端语音识别。`
      );
    }
    throw new Error(raw);
  }
}

/**
 * Check if Web Speech API is available in the browser.
 * Note: Safari does NOT support SpeechRecognition (only SpeechSynthesis).
 */
/**
 * v1.0.23 Provider 4 能力抽象：按 capability 路由 STT (ASR)。
 * 解析 activeModelEntryByCapability['speech-recognition'] → entryId → 调对应 provider。
 * 兜底：Web Speech API（window.SpeechRecognition / webkitSpeechRecognition）。
 */
export interface TranscribeByCapabilityOptions extends Omit<STTOptions, 'provider'> {
  /** Active ModelEntry id from state.model.activeModelByCapability['speech-recognition'] */
  entryId?: string | null;
  /** Active STT provider id (e.g. 'qwen', 'openai', 'web-speech-api') — when entryId not set */
  providerHint?: string;
}

/**
 * Pick a STT provider id from the activeModelByCapability record.
 * Returns 'web-speech-api' as ultimate fallback.
 */
export function pickSttProviderId(
  activeModelByCapability: Record<string, string | null>,
  entriesById: Record<string, { id: string; name: string; baseUrl?: string; apiKey?: string; models?: string[] }>
): string {
  const entryId = activeModelByCapability['speech-recognition'];
  if (!entryId) return 'web-speech-api';
  const entry = entriesById[entryId];
  if (!entry) return 'web-speech-api';
  const name = entry.name.toLowerCase();
  if (name.includes('openai')) return 'openai';
  if (name.includes('qwen') || name.includes('dashscope') || name.includes('通义')) return 'openai-compatible';
  if (name.includes('funasr') || name.includes('本地')) return 'funasr-local';
  return 'web-speech-api';
}

/**
 * Transcribe audio routed by capability key.
 * Falls back to Web Speech API when no entry is bound.
 *
 * Note: For 'web-speech-api' (streaming), the caller should use useSTT hook
 * instead. This function throws a helpful error to surface the limitation.
 */
export async function transcribeByCapability(
  audioBlob: Blob,
  options: TranscribeByCapabilityOptions,
  ctx: {
    activeModelByCapability: Record<string, string | null>;
    entriesById: Record<string, { id: string; name: string; baseUrl?: string; apiKey?: string; models?: string[] }>;
  }
): Promise<string> {
  const providerId = options.entryId
    ? options.providerHint ?? pickSttProviderId(ctx.activeModelByCapability, ctx.entriesById)
    : pickSttProviderId(ctx.activeModelByCapability, ctx.entriesById);
  if (providerId === 'web-speech-api') {
    throw new Error(
      "STT provider 'web-speech-api' requires streaming mode. Use useSTT hook with recognitionRef instead."
    );
  }
  const entry = options.entryId ? ctx.entriesById[options.entryId] : null;
  return transcribe(audioBlob, {
    provider: providerId,
    apiKey: options.apiKey ?? (entry ? resolveEntryApiKey(entry) : undefined),
    baseUrl: options.baseUrl ?? entry?.baseUrl,
    model: options.model ?? entry?.models?.[0],
    language: options.language,
    localModelPath: options.localModelPath,
    localUrl: options.localUrl,
    vadThreshold: options.vadThreshold,
  });
}

/**
 * Check if Web Speech API is available in the browser.
 *
 * ── v1.0.34 / plan 097：桌面端（Tauri）**不再**套用 Safari 启发式 ──────────
 *
 * 背景（用户 2026-11-06 报「不能使用浏览器默认的吗？」）：
 * macOS 桌面端是 **WKWebView**（Tauri 的 macOS 运行时），而 WebKit 的
 * 语音识别**默认不向 WKWebView 宿主开放**（WebKit Bug 239816：
 * 「Web Speech API is available in Safari on iOS, but is not enabled for
 * other WKWebView embedders」⇒ 表现为 `webkitSpeechRecognition` **存在**
 * 但 `start()` 报 `service-not-allowed`）。
 *
 * ⭐ **WebKit 工程师在同一条 Bug 里给出了根因与解法**：
 *   「WebKit uses Speech framework for recognition, so your app might need
 *    to add **NSSpeechRecognitionUsageDescription**」
 *   —— 报告者确认补上后即可用（否则就是 `service-not-allowed`）。
 *
 * ⇒ 我们是**自己的宿主 App** ⇒ 权限声明由我们自己的 `Info.plist` 控制
 *   （已补 `NSSpeechRecognitionUsageDescription`）⇒ **不能**再用
 *   「像 Safari ⇒ 一律拒绝」这条**面向第三方浏览器**的启发式把我们自己否掉。
 *
 * ⚠️ 浏览器形态**仍保留** Safari 判定：Safari 的 Web Speech 需要 Siri 且
 *   行为不稳定（启动即 `service-not-allowed`）⇒ 保守拒绝并给出人话原因。
 */
export function isWebSpeechSupported(): boolean {
  const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SpeechRecognitionAPI) return false;

  // 桌面端：宿主是我们自己的 App ⇒ 权限声明在我们手里 ⇒ 不套 Safari 启发式。
  if (isTauriMode()) return true;

  // Safari has the API object but throws service-not-allowed when started.
  // Detect Safari by checking for pushNotification (Safari-only API).
  const isSafari =
    /^((?!chrome|android).)*safari/i.test(navigator.userAgent) &&
    'pushNotification' in window;
  if (isSafari) return false;

  return true;
}

/**
 * Get a human-readable reason why Web Speech API is not supported.
 */
export function getWebSpeechUnsupportedReason(): string {
  const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SpeechRecognitionAPI) {
    return '当前环境不支持 Web Speech API 语音识别。请使用 Chrome / Edge，或切换到本地模型。';
  }

  // ⭐ v1.0.34 / plan 097：桌面端走到了这里 ⇒ 只可能是「构造函数都拿不到」
  //   （WKWebView 里 `webkitSpeechRecognition` 是有的 ⇒ 真正的原因通常是
  //   应用缺少 `NSSpeechRecognitionUsageDescription` 声明 ⇒ 旧安装包）。
  if (isTauriMode()) {
    return '当前应用未启用浏览器语音识别（安装包可能过旧，缺少语音识别权限声明）。请更新应用，或在「设置 → 语音」改用本地模型 / 云端识别。';
  }

  const isSafari =
    /^((?!chrome|android).)*safari/i.test(navigator.userAgent) &&
    'pushNotification' in window;
  if (isSafari) {
    return 'Safari 浏览器不支持语音识别（仅支持语音合成）。请使用 Chrome / Edge，或切换到本地模型。';
  }

  return 'Web Speech API 不可用。请检查浏览器权限设置，或切换到本地模型。';
}

/**
 * Create a Web Speech API recognition instance.
 */
export function createWebSpeechRecognition(options?: {
  language?: string;
  continuous?: boolean;
  interimResults?: boolean;
}): any | null {
  const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SpeechRecognitionAPI) return null;

  const recognition = new SpeechRecognitionAPI();
  recognition.lang = options?.language || 'zh-CN';
  recognition.continuous = options?.continuous ?? true;
  recognition.interimResults = options?.interimResults ?? true;
  return recognition;
}

// --- Local Service Management ---

export interface LocalServiceStatus {
  id: string;
  status: 'running' | 'stopped' | 'error';
  pid?: number;
  startedAt?: string;
}

const LOCAL_SERVICE_ID = 'funasr-local-stt';

/**
 * Ping the local FunASR service to check if it's actually reachable.
 * Uses Tauri backend TCP connect for reliability (bypasses WebView fetch restrictions).
 */
export async function pingLocalSTTService(baseUrl: string): Promise<boolean> {
  try {
    const { invoke } = await import('./tauri');
    // Try TCP-level ping first (fastest)
    const tcpAlive = await invoke<boolean>('ping_local_service', { url: baseUrl });
    if (tcpAlive) return true;
  } catch {
    // Fallback to HTTP proxy
  }

  // Use Rust HTTP proxy to bypass CORS
  try {
    const { invoke } = await import('./tauri');
    const result = await invoke<{ status: number; body: string }>('proxy_http_request', {
      // ⭐ 同上：本地服务的探活也是 loopback ⇒ 带「本地端点」标记。
      req: withLocalEndpoint({
        url: `${baseUrl}/`,
        method: 'GET',
      }),
    });
    return result.status >= 200 && result.status < 500;
  } catch {
    return false;
  }
}

export async function startLocalSTTService(modelPath: string): Promise<LocalServiceStatus> {
  const { invoke } = await import('./tauri');

  // Priority: funasr_http_bridge.py (standard HTTP API) > launcher (Video Panel easyServer)
  const bridgePath = `${modelPath}/funasr_http_bridge.py`;
  const pythonPath = `${modelPath}/_aienv/bin/python`;

  let command: string;
  let args: string[];
  let cwd = modelPath;
  let envVars: Record<string, string> = {};

  // Always prefer the bridge script if available — it's more reliable
  // and provides a standard HTTP API on a predictable port.
  // We skip the async exists() check because it's unreliable in Tauri
  // (permissions / scope issues) and we know these files are present
  // in standard Video Panel model packages.
  command = pythonPath;
  args = [bridgePath, '--port', '10095'];
  envVars = {
    MODELSCOPE_CACHE: `${modelPath}/_cache/modelscope`,
  };

  const result = await invoke<{
    id: string;
    status: string;
    pid?: number;
    startedAt?: string;
  }>('start_local_service', {
    req: {
      id: LOCAL_SERVICE_ID,
      command,
      args,
      cwd,
      envVars,
    },
  });

  return {
    id: result.id,
    status: result.status as 'running' | 'stopped' | 'error',
    pid: result.pid,
    startedAt: result.startedAt,
  };
}

export async function stopLocalSTTService(): Promise<void> {
  const { invoke } = await import('./tauri');
  await invoke('stop_local_service', { id: LOCAL_SERVICE_ID });
}

export async function getLocalSTTServiceStatus(): Promise<LocalServiceStatus | null> {
  const { invoke } = await import('./tauri');
  const result = await invoke<{
    id: string;
    status: string;
    pid?: number;
    startedAt?: string;
  } | null>('get_local_service_status', { id: LOCAL_SERVICE_ID });

  if (!result) return null;

  return {
    id: result.id,
    status: result.status as 'running' | 'stopped' | 'error',
    pid: result.pid,
    startedAt: result.startedAt,
  };
}

// --- Local Model Scanner ---

export interface LocalSTTModel {
  name: string;
  version: string;
  path: string;
  description: string;
}

/**
 * ⭐ 本地 STT 模型的**候选根目录**（相对 `Documents`）。
 *
 * 2026-11-06 实测：模型包被从 `projects/Hub/models/` 挪到了 `projects/models/`
 * （本机真实路径：`~/Documents/projects/models/ddn-hub-funasr-osx-arm64-v1.1.0`）
 * ⇒ 旧代码**只扫前者** ⇒ 扫不到 ⇒ 语音设置里的模型「不见了」，
 * 而 DB 里存的 `sttLocalModelPath` 还指向**已经不存在的目录**。
 *
 * ⇒ 现在扫**多个**候选根（谁存在用谁）。
 */
const LOCAL_STT_MODEL_ROOTS = ['projects/models', 'projects/Hub/models'];

/**
 * Scan for locally installed local FunASR models.
 *
 * ⭐ v1.0.34：扫**多个候选根**（见 `LOCAL_STT_MODEL_ROOTS`），
 * 且**不再**写死某个具体版本目录 ——
 * 旧代码那条 `knownPath` 兜底指向一个**已经不存在**的目录
 * ⇒ 它只会让 UI 显示一个「装着但其实没有」的模型。
 */
export async function scanLocalSTTModels(): Promise<LocalSTTModel[]> {
  const models: LocalSTTModel[] = [];

  try {
    // Try to scan using Tauri FS API if available
    const { readDir, BaseDirectory, readTextFile } = await import('@tauri-apps/plugin-fs');

    for (const root of LOCAL_STT_MODEL_ROOTS) {
      let entries: Array<{ name: string; isDirectory: boolean }> = [];
      try {
        entries = await readDir(root, { baseDir: BaseDirectory.Document });
      } catch {
        // 这个根不存在 ⇒ 试下一个（**不是**错误：候选根本来就可能缺）
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory) continue;
        // 目录名规则放宽：旧规则只认 `aigcpanel-server-funasr*`，
        // 而本机实际装的是 `ddn-hub-funasr-osx-arm64-v1.1.0` ⇒ 旧规则**扫不到**。
        if (!/funasr/i.test(entry.name)) continue;
        try {
          const configFile = await readTextFile(`${root}/${entry.name}/config.json`, {
            baseDir: BaseDirectory.Document,
          });
          const config = JSON.parse(configFile);

          const functions: string[] = Array.isArray(config.functions) ? config.functions : [];
          const easyFunctions = config.easyServer?.functions ?? {};
          const isAsr =
            config.name === 'server-funasr' ||
            functions.includes('asr') ||
            Object.prototype.hasOwnProperty.call(easyFunctions, 'asr');

          if (isAsr) {
            models.push({
              name: config.title || config.name || entry.name,
              version: config.version || 'unknown',
              path: `${root}/${entry.name}`,
              description: config.description || '本地 FunASR 语音识别模型',
            });
          }
        } catch {
          // Skip directories without valid config.json
        }
      }
    }
  } catch {
    // Tauri FS API not available（浏览器形态）⇒ 没有可扫的目录。
  }

  return models;
}
