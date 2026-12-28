/**
 * services/sttModelInstall.ts —— 「下载并准备」本地语音模型的前端入口。
 *
 * ## 为什么单独一层（而不是在 VoiceTab 里直接 invoke）
 *
 * ① **错误文案只有一份**：sidecar 那边返回的是**人话**原因
 *    （「没找到可用的 Python…」）；这一层负责把
 *    「后端没回 / 回的不是预期形状」也翻译成人话 ⇒ UI 不用各写一遍。
 * ② **可单测**：sidecar 调用被 mock 掉 ⇒ 这一层的映射规则能被钉住
 *    （见 `__tests__/sttModelInstall.test.ts`）。
 *
 * ## ⭐ v1.0.37 / plan 151：返回的三个路径
 *
 * | 字段 | 是什么 | 谁用 |
 * |---|---|---|
 * | `pythonPath` | Python 解释器**绝对路径**（ClawDao 自管运行时） | 模型条目的启动入口 |
 * | `modelDir` | 模型目录（SenseVoice + VAD 的父目录） | 模型条目的 `localPath` |
 * | `bridgeScript` | 桥接脚本**绝对路径** | 模型条目的 `entryArgs[0]` |
 *
 * ⇒ **不再需要用户装 FunASR 包**（用户 2026-11-26 的原话）。
 */

import { invoke } from './tauri';

/** sidecar 的原始返回（字段与 `packages/clawdao/.../aigc-stt-install.ts` 一致）。 */
export interface SttModelInstallResponse {
  ok: boolean;
  pythonPath?: string;
  modelDir?: string;
  bridgeScript?: string;
  runtimeRoot?: string;
  installedModels?: string[];
  error?: string;
  errorCode?: string;
}

/** 成功。 */
export interface SttModelInstallSuccess {
  ok: true;
  /** Python 解释器绝对路径。 */
  pythonPath: string;
  /** 模型目录。 */
  modelDir: string;
  /** 桥接脚本绝对路径。 */
  bridgeScript: string;
  /** 已就位的模型 id。 */
  installedModels: string[];
  /** 给用户看的一句话。 */
  message: string;
}

/** 失败。 */
export interface SttModelInstallFailure {
  ok: false;
  /** 给用户看的一句话（**已经是人话**，UI 直接显示）。 */
  message: string;
  /** 机器可读的错误分类（前端可据此决定是否再给个「怎么办」的提示）。 */
  errorCode?: string;
}

export type SttModelInstallResult = SttModelInstallSuccess | SttModelInstallFailure;

/** sidecar 没回预期形状时的兜底文案。 */
const UNKNOWN_FAILURE_MESSAGE = '本地语音模型准备失败：本地服务没有返回可识别的结果，请稍后重试。';

/**
 * 调 sidecar 的 `aigc_install_stt_model`，把返回映射成判别联合。
 *
 * ⚠️ **不抛异常**：这一层的契约是「永远返回一个可展示的结果」⇒
 *   UI 不必写 try/catch 才知道该显示什么。
 */
export async function installSttModel(): Promise<SttModelInstallResult> {
  let raw: unknown;
  try {
    raw = await invoke<SttModelInstallResponse>('aigc_install_stt_model');
  } catch (err) {
    return {
      ok: false,
      message: `本地语音模型准备失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!raw || typeof raw !== 'object') {
    return { ok: false, message: UNKNOWN_FAILURE_MESSAGE };
  }

  const res = raw as SttModelInstallResponse;
  if (res.ok !== true) {
    return {
      ok: false,
      message: res.error && res.error.length > 0 ? res.error : UNKNOWN_FAILURE_MESSAGE,
      errorCode: res.errorCode,
    };
  }

  // ⭐ 三个路径缺一不可（少一个就起不来）⇒ 缺了就当失败。
  if (!res.pythonPath || !res.modelDir || !res.bridgeScript) {
    return { ok: false, message: UNKNOWN_FAILURE_MESSAGE, errorCode: 'install_incomplete' };
  }

  const installedModels = res.installedModels ?? [];
  return {
    ok: true,
    pythonPath: res.pythonPath,
    modelDir: res.modelDir,
    bridgeScript: res.bridgeScript,
    installedModels,
    message: `本地语音模型已就绪（${installedModels.length} 个组件），已自动注册并启动。`,
  };
}
