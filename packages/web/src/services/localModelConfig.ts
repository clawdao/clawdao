/**
 * Local Model Config Parser
 *
 * Parses and validates VideoPanel-style config.json for local models.
 * Reference: /Users/devuser/Documents/projects/ai/apps/aigcpanel
 */

export interface LocalModelConfig {
  /** Schema URL */
  $schema?: string;
  /** Server identifier name */
  name: string;
  /** Cloud service name */
  cloudName?: string;
  /** Version */
  version: string;
  /** Display title */
  title: string;
  /** Description */
  description: string;
  /** Target platform name: win, osx, linux */
  platformName: string;
  /** Target platform arch: x64, arm64 */
  platformArch: string;
  /** Required app version, e.g. ">=0.10.0" */
  serverRequire: string;
  /** Hardware requirements description */
  deviceDescription: string;
  /** Entry type, e.g. "__EasyServer__" */
  entry: string;
  /** Supported functions */
  functions: string[];
  /** Launcher config */
  launcher?: {
    entry: string;
    entryArgs: string[];
    envs: string[];
  };
  /** EasyServer config */
  easyServer?: Record<string, any>;
  /** Watch mode config */
  mode?: {
    type: string;
    watchDelay?: number;
  };
  /** Model settings */
  settings?: any[];
  /** Build time */
  buildTime?: string;
  /** Raw config data */
  [key: string]: any;
}

export interface ParseResult {
  success: boolean;
  config?: LocalModelConfig;
  error?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Parse raw JSON string into LocalModelConfig
 */
export function parseLocalModelConfig(raw: string): ParseResult {
  try {
    const json = JSON.parse(raw);

    if (!json || typeof json !== 'object') {
      return { success: false, error: '配置文件格式错误，不是有效的 JSON 对象' };
    }

    const requiredFields = ['name', 'version', 'title', 'description', 'platformName', 'platformArch', 'entry', 'functions'];
    const missing = requiredFields.filter((f) => !json[f]);
    if (missing.length > 0) {
      return { success: false, error: `配置文件缺少必填字段: ${missing.join(', ')}` };
    }

    return {
      success: true,
      config: json as LocalModelConfig,
    };
  } catch (e) {
    return { success: false, error: 'JSON 解析失败，请检查 config.json 文件格式是否正确' };
  }
}

/**
 * Validate parsed config against current platform and app version
 */
export function validateLocalModelConfig(
  config: LocalModelConfig,
  currentPlatform: string,
  currentArch: string,
  appVersion: string
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (config.platformName && config.platformName !== currentPlatform) {
    errors.push(`平台不匹配: 模型适配 ${config.platformName}，当前系统为 ${currentPlatform}`);
  }

  if (config.platformArch && config.platformArch !== currentArch) {
    errors.push(`架构不匹配: 模型适配 ${config.platformArch}，当前系统为 ${currentArch}`);
  }

  if (config.serverRequire && config.serverRequire !== '*') {
    const req = config.serverRequire.trim();
    if (!checkVersionRequirement(appVersion, req)) {
      errors.push(`版本不匹配: 模型要求 ${req}，当前版本 ${appVersion}`);
    }
  }

  if (!Array.isArray(config.functions) || config.functions.length === 0) {
    warnings.push('模型未声明任何功能');
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Simplified semver version check.
 * Supports: >=x.y.z, >x.y.z, =x.y.z, <=x.y.z, <x.y.z, ^x.y.z, ~x.y.z
 */
function checkVersionRequirement(current: string, requirement: string): boolean {
  const cleanReq = requirement.replace(/^[>=<^~]+/, '');
  const operator = requirement.substring(0, requirement.length - cleanReq.length);

  const currentParts = current.split('.').map(Number);
  const reqParts = cleanReq.split('.').map(Number);

  for (let i = 0; i < Math.max(currentParts.length, reqParts.length); i++) {
    const c = currentParts[i] || 0;
    const r = reqParts[i] || 0;

    if (c > r) {
      return (
        operator.includes('>') || operator.includes('=') || operator === '' || operator === '^' || operator === '~'
      );
    }
    if (c < r) {
      return operator.includes('<');
    }
  }

  return operator.includes('=') || operator === '' || operator === '^' || operator === '~' || operator === '>=';
}

/**
 * Get human-readable function labels
 */
export function getFunctionLabels(functions: string[]): string[] {
  const labelMap: Record<string, string> = {
    videoGen: '视频生成',
    asr: '语音识别',
    soundClone: '声音克隆',
    soundTts: '语音合成',
    tts: '语音合成',
    stt: '语音识别',
    llm: '大语言模型',
    imageGen: '图像生成',
    textGen: '文本生成',
    lipSync: '对口型',
    faceSwap: '换脸',
    translate: '翻译',
  };

  return functions.map((f) => labelMap[f] || f);
}

/**
 * Map VideoPanel functions to ClawDao ModelType
 */
export function mapFunctionsToModelType(functions: string[]): 'llm' | 'stt' | 'tts' | 'vision' | 'image' {
  const typeMap: Record<string, 'llm' | 'stt' | 'tts' | 'vision' | 'image'> = {
    asr: 'stt',
    soundClone: 'tts',
    soundTts: 'tts',
    tts: 'tts',
    stt: 'stt',
    llm: 'llm',
    imageGen: 'image',
    textGen: 'llm',
    videoGen: 'vision',
    lipSync: 'vision',
    faceSwap: 'image',
  };

  for (const f of functions) {
    if (typeMap[f]) return typeMap[f];
  }
  return 'llm';
}

/**
 * Map VideoPanel functions to capability strings from CAPABILITY_CATALOG.
 *
 * Replaces the lossy `mapFunctionsToModelType` (which collapsed videoGen → 'vision',
 * lipSync → 'vision', faceSwap → 'image') with a 1-to-N mapping.
 *
 * Multiple functions mapping to the same capability are deduplicated.
 * Unknown functions are silently ignored (return empty array).
 */
export function functionsToCapabilities(functions: string[]): string[] {
  const capMap: Record<string, string> = {
    asr: 'speech-recognition',
    soundTts: 'speech-synthesis',
    soundClone: 'speech-synthesis',
    tts: 'speech-synthesis',
    stt: 'speech-recognition',
    llm: 'text-generation',
    imageGen: 'image-generation',
    textGen: 'text-generation',
    videoGen: 'video-generation',
    lipSync: 'video-generation',
    faceSwap: 'image-generation',
  };

  const result = new Set<string>();
  for (const f of functions) {
    const cap = capMap[f];
    if (cap) {
      result.add(cap);
    }
  }
  return Array.from(result);
}

/**
 * Get platform display name
 */
export function getPlatformDisplayName(platformName: string, platformArch: string): string {
  const nameMap: Record<string, string> = {
    win: 'Windows',
    osx: 'macOS',
    linux: 'Linux',
  };
  const name = nameMap[platformName] || platformName;
  return `${name} ${platformArch}`;
}
