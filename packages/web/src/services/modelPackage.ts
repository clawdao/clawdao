/**
 * services/modelPackage.ts —— 「模型条目 → aigc 模型包」的**唯一**转换口。
 *
 * ## 为什么抽出来（coding-standards §10 单一机制）
 *
 * 修复前 `toModelPackage()` 是 `SettingsPanel/ModelTab.tsx` 里的**私有函数**
 * —— 「模型管理」页用它把条目变成 `ModelPackage` 去启动模型服务。
 * plan 150 F5 要在**语音设置页**也用同一份转换（注册 + 启动 SenseVoice）
 * ⇒ 复制一份就是「同一机制两个实现」⇒ 必须抽成共享模块。
 *
 * ## 桥接脚本名为什么改成「由条目声明」
 *
 * 修复前 FunASR 分支把桥接脚本**写死**成 `funasr_http_bridge.py`
 * （那是 paraformer 用的）。SenseVoice 需要**自己的**桥接脚本
 * （三个模型：识别 / VAD / 标点）⇒ 脚本名必须能由模型条目声明。
 *
 * ⭐ 声明位置：**`configJson.bridgeScript`**（`configJson` 就是模型包自带的
 *   `config.json` 原文）⇒ 不给 `ModelEntry` 加新字段（那会牵动持久化格式），
 *   也**不需要**新增一套类型。
 *
 * ## ⭐⭐ 启动契约（不许改）
 *
 * ```
 * easyServer: {
 *   entry: '_aienv/bin/python',
 *   entryArgs: ['<bridgeScript>', '--port', '${PORT}'],
 *   envs: [`MODELSCOPE_CACHE=<localPath>/_cache/modelscope`],
 * }
 * ```
 *
 * `${PORT}` 占位符是**端口归属**的判据（plan 150 F1：端口有没有被注入进
 * 进程参数）⇒ sidecar 才知道该把实例端口报给前端。
 */

import type { ModelPackage } from './aigc';
import type { ModelEntry } from './llm';

/** FunASR 系模型的默认桥接脚本（paraformer；历史默认值，保持不变）。 */
export const DEFAULT_FUNASR_BRIDGE_SCRIPT = 'funasr_http_bridge.py';

/** 条目可以声明自己的桥接脚本（顶层字段优先，其次 `configJson`）。 */
export interface BridgeScriptEntry {
  bridgeScript?: string;
}

/**
 * 这个条目该用哪个桥接脚本。
 *
 * 顺序：顶层 `bridgeScript` → `configJson.bridgeScript` → 默认值。
 */
export function resolveBridgeScript(entry: ModelEntry): string {
  const direct = (entry as ModelEntry & BridgeScriptEntry).bridgeScript;
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();
  const fromConfig = entry.configJson?.bridgeScript;
  if (typeof fromConfig === 'string' && fromConfig.trim().length > 0) return fromConfig.trim();
  return DEFAULT_FUNASR_BRIDGE_SCRIPT;
}

/**
 * 模型条目 → aigc 模型包（`null` = 这个条目还不能当模型包启动）。
 *
 * ⭐ 「能不能启动」的判据 = **有 `configJson` 且有 `localPath`**：
 *   前端拿不到模型包的 `config.json` 原文，就不知道它怎么启动。
 */
export function toModelPackage(entry: ModelEntry): ModelPackage | null {
  if (!entry.configJson || !entry.localPath) return null;
  const cfg = entry.configJson;
  const funcs = (cfg.functions as string[]) || entry.functions || entry.models || [];

  // 兼容各版本 config.json 的字段名（有的用 `name`，有的只有 `title`）。
  const buildConfig = (overrides: Partial<ModelPackage['config']> = {}): ModelPackage['config'] => ({
    name: (cfg.name as string) || entry.name,
    version: (cfg.version as string) || entry.version || '1.0.0',
    title: (cfg.title as string) || entry.title || entry.name,
    description: (cfg.description as string) || entry.description || '',
    entry: (cfg.entry as string) || '',
    deviceDescription: cfg.deviceDescription as string | undefined,
    platformName: cfg.platformName as string | undefined,
    platformArch: cfg.platformArch as string | undefined,
    functions: funcs,
    settings: cfg.settings as ModelPackage['config']['settings'],
    easyServer: cfg.easyServer as ModelPackage['config']['easyServer'],
    ...overrides,
  });

  const base = {
    id: entry.id,
    name: (cfg.name as string) || entry.name,
    version: entry.version || (cfg.version as string) || '1.0.0',
    title: entry.title || entry.name,
    description: entry.description || '',
    path: entry.localPath,
    functions: funcs,
  };

  // ⭐ FunASR 判据：**声明了 'asr' 能力** 且（包名带 'funasr' **或** 条目自带
  //   桥接脚本名）。
  //   后半句是 plan 150 F5 加的：SenseVoice 那个包的 `config.json` 名字未必
  //   带 'funasr'，但它**自带桥接脚本** ⇒ 同样是「python 起桥接脚本」这一类。
  const isFunASR =
    funcs.includes('asr') &&
    ((cfg.name as string)?.includes('funasr') === true ||
      typeof (entry as ModelEntry & BridgeScriptEntry).bridgeScript === 'string' ||
      typeof cfg.bridgeScript === 'string');

  if (isFunASR) {
    // ⭐ v1.0.37 / plan 151 —— **尊重条目自己声明的启动契约**。
    //
    // 判据 = `easyServer.entryArgs` 里带 `${PORT}` ⇒ 这个启动契约是**完整且显式**的
    // （ClawDao 自管运行时就是这样：入口是自管 venv 里的 python 绝对路径，
    //  参数是桥接脚本绝对路径 + `${PORT}`）⇒ 直接用它，别覆盖。
    //
    // 反之（既有 FunASR 包自带 `config.json` 里的 `easyServer` 是 launcher 形态，
    // 参数是 `${CONFIG}`）⇒ 走下面的桥接脚本契约。
    const declared = cfg.easyServer as ModelPackage['config']['easyServer'];
    const declaredHasPort =
      !!declared &&
      Array.isArray(declared.entryArgs) &&
      declared.entryArgs.some((a) => typeof a === 'string' && a.includes('${PORT}'));

    if (declaredHasPort && declared) {
      return {
        ...base,
        config: buildConfig({ easyServer: declared }),
      };
    }

    return {
      ...base,
      config: buildConfig({
        easyServer: {
          entry: '_aienv/bin/python',
          entryArgs: [resolveBridgeScript(entry), '--port', '${PORT}'],
          envs: [`MODELSCOPE_CACHE=${entry.localPath}/_cache/modelscope`],
        },
      }),
    };
  }

  // CosyVoice: use built-in FastAPI (aigcpanel/api.py) instead of launcher
  // This bypasses the aigcpanelapp self-test which fails on missing promptAudio
  const isCosyVoice =
    funcs.includes('soundTts') &&
    ((cfg.name as string)?.toLowerCase().includes('cosyvoice') ||
      (cfg.title as string)?.toLowerCase().includes('cosyvoice'));

  if (isCosyVoice) {
    return {
      ...base,
      config: buildConfig({
        easyServer: {
          entry: '_aienv/bin/python',
          entryArgs: ['cosyvoice_http_bridge.py', '--port', '${PORT}'],
          envs: [],
        },
      }),
    };
  }

  return { ...base, config: buildConfig() };
}
