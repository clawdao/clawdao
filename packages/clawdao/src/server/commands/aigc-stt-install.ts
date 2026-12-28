/**
 * `aigc_install_stt_model` —— 「下载并准备」本地语音识别模型（plan 150 F5 / plan 151）。
 *
 * ## 用户的原话与演进
 *
 * > 「FunASR 要用户自己下载安装，体验不好：希望借鉴 DeepSeek —— 点下载就直接装好并启用。」
 * > （2026-11-26）「**不要考虑 FunASR 模型，不是必须有它才行，SenseVoice 同等位置。**」
 *
 * ⇒ 第一版把「能不能装」绑死在「用户电脑上恰好有那个 FunASR 包」上 ⇒ 用户不接受。
 * ⇒ 现在**彻底解耦**：
 *
 * | 东西 | 谁管 | 落位 |
 * |---|---|---|
 * | **模型权重** | ClawDao 自己下（ModelScope 纯 HTTP，**不需要 python**） | `<appData>/models/stt/` |
 * | **Python 运行时** | ClawDao 自己找 / 自己建（`funasr-onnx`） | `<appData>/runtimes/stt/venv` |
 * | **桥接脚本** | ClawDao 自己写 | `<appData>/models/stt/bridge/` |
 *
 * ⇒ **不再需要用户装任何模型包** ⇒ SenseVoice 与其它本地模型同等位置。
 *
 * ## 为什么是 ONNX 后端（不是 torch）
 *
 * 真机实测（2026-11-26，macOS arm64）：
 *
 * | 后端 | 运行时 | 模型 | 合计 | 推理（4s 音频，热态） |
 * |---|---|---|---|---|
 * | torch（FunASR 包自带） | 1.4 GB | 900 MB | 2.3 GB | ~0.8 s |
 * | **ONNX（`funasr-onnx`）** | 611 MB | 241 MB | **853 MB** | **0.07 s** |
 *
 * ## ⭐ 标点
 *
 * ONNX 版 SenseVoice 默认 `textnorm="woitn"` ⇒ **输出没有标点**；
 * 传 `"withitn"` ⇒ 标点回来（与 torch 版逐字一致）。
 * ⇒ 桥接脚本里写死 `withitn`（见 `bridges/funasr-sensevoice-onnx-bridge.ts`）。
 *
 * ## 幂等
 *
 * 模型文件已存在且**不小于期望大小** ⇒ 跳过（不重下 241 MB）。
 * 运行时已就绪 ⇒ 跳过（不重装 611 MB 的包）。
 *
 * ## ⭐ 为什么只导出 `aigcInstallSttModel` 一个函数
 *
 * `commands/` 下的每个导出都**必须**是已注册的命令，否则
 * `__tests__/command-registry-integrity.test.ts` 会红
 * （「导出了但没人用 ⇒ 功能悄悄消失」）。
 * ⇒ 路径 / 下载 / 运行时 helper 全部放在 `server/` 下的**其它模块**里。
 */

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoAppDataDir } from '../paths';
import {
  SENSEVOICE_ONNX_BRIDGE_PY,
  SENSEVOICE_ONNX_BRIDGE_SCRIPT_NAME,
} from '../bridges/funasr-sensevoice-onnx-bridge';
import { ensureSttRuntime, sttRuntimeRoot } from '../stt-runtime';
import {
  downloadModelFiles,
  DOWNLOAD_SPECS,
  SENSEVOICE_BPE_REPO,
  SENSEVOICE_REPO,
  sttBridgeDir,
  sttModelRoot,
  sttModelsReady,
  VAD_CMVN_REPO,
  VAD_REPO,
  type ModelFileSpec,
} from '../stt-model-download';

/* ------------------------------------------------------------------ 类型 */

/** 命令返回值（前端 `services/sttModelInstall.ts` 按这个形状映射）。 */
export interface SttInstallResult {
  ok: boolean;
  /** ⭐ **Python 解释器绝对路径**（前端用它当模型包的启动入口）。 */
  pythonPath?: string;
  /** ⭐ **模型目录**（SenseVoice + VAD 的父目录）。 */
  modelDir?: string;
  /** ⭐ **桥接脚本绝对路径**。 */
  bridgeScript?: string;
  /** 运行时根目录（诊断用）。 */
  runtimeRoot?: string;
  /** 已就位的模型仓库 id。 */
  installedModels?: string[];
  /** 人话错误原因（前端直接展示，不做二次翻译）。 */
  error?: string;
  /** 机器可读的错误分类。 */
  errorCode?: SttInstallErrorCode;
}

/** 错误分类（前端可据此决定文案，勿随意改）。 */
export type SttInstallErrorCode =
  | 'runtime_not_found'
  | 'runtime_bootstrap_failed'
  | 'download_failed'
  | 'bridge_write_failed';

/* ------------------------------------------------------------------ 日志 */

/** pino 风格日志行（level 与 `aigc.ts` 保持一致：30=info / 50=error）。 */
function appendInstallLog(level: number, msg: string): void {
  const dir = join(getClawdaoAppDataDir(), 'logs', 'models');
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const line = {
      level,
      time: Date.now(),
      pid: process.pid,
      hostname: 'localhost',
      name: 'stt-install',
      msg,
    };
    appendFileSync(join(dir, 'stt-install.log'), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    /* 日志写不了不该拖垮命令 */
  }
}

/* ------------------------------------------------------------ 命令实现 */

/**
 * `aigc_install_stt_model` —— 找/建运行时 + 下模型 + 落桥接脚本。
 *
 * @param args `modelRoot?: string` —— 覆盖模型根目录（测试用）。
 */
export async function aigcInstallSttModel(
  args: Record<string, unknown> = {},
): Promise<SttInstallResult> {
  const modelRootOverride =
    typeof args.modelRoot === 'string' && args.modelRoot.length > 0
      ? args.modelRoot
      : null;

  /* ── ① 运行时（找不到就现建） ───────────────────────────── */
  appendInstallLog(30, '准备本地语音运行时（funasr-onnx）…');
  const runtime = await ensureSttRuntime();
  if (!runtime.ok || !runtime.runtime) {
    appendInstallLog(50, `运行时不可用：${runtime.error ?? '未知原因'}`);
    return {
      ok: false,
      errorCode: runtime.errorCode ?? 'runtime_not_found',
      error: runtime.error ?? '本地语音运行环境不可用',
    };
  }
  appendInstallLog(30, `运行时就绪：${runtime.runtime.python}（${runtime.runtime.origin}）`);

  /* ── ② 模型（纯 HTTP 下载，不需要 python） ───────────────── */
  const modelRoot = modelRootOverride ?? sttModelRoot();
  const svDir = join(modelRoot, 'sensevoice');
  const vadDir = join(modelRoot, 'vad');

  if (sttModelsReady(svDir, vadDir)) {
    appendInstallLog(30, '模型已存在，跳过下载');
  } else {
    appendInstallLog(30, '开始下载本地语音模型（ModelScope）…');
    // ⚠️ 两个目录各下一半 ⇒ 同名文件（`model_quant.onnx` / `config.yaml`）
    //   必须分开落，否则后一个会把前一个覆盖掉。
    const svSpecs: ModelFileSpec[] = [];
    const vadSpecs: ModelFileSpec[] = [];
    for (const spec of DOWNLOAD_SPECS) {
      if (spec.modelId === SENSEVOICE_REPO || spec.modelId === SENSEVOICE_BPE_REPO) {
        svSpecs.push(spec);
      } else if (spec.modelId === VAD_REPO || spec.modelId === VAD_CMVN_REPO) {
        vadSpecs.push(spec);
      }
    }

    const svRes = await downloadModelFiles(svSpecs, svDir);
    if (!svRes.ok) {
      appendInstallLog(50, `模型下载失败：${svRes.error}`);
      return { ok: false, errorCode: 'download_failed', error: svRes.error };
    }
    const vadRes = await downloadModelFiles(vadSpecs, vadDir);
    if (!vadRes.ok) {
      appendInstallLog(50, `模型下载失败：${vadRes.error}`);
      return { ok: false, errorCode: 'download_failed', error: vadRes.error };
    }
    appendInstallLog(30, '模型下载完成');
  }

  /* ── ③ 桥接脚本 ─────────────────────────────────────────── */
  const bridgeDir = modelRootOverride
    ? join(modelRoot, 'bridge')
    : sttBridgeDir();
  const bridgePath = join(bridgeDir, SENSEVOICE_ONNX_BRIDGE_SCRIPT_NAME);
  try {
    mkdirSync(bridgeDir, { recursive: true, mode: 0o700 });
    writeFileSync(bridgePath, SENSEVOICE_ONNX_BRIDGE_PY, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendInstallLog(50, `桥接脚本写入失败：${detail}`);
    return {
      ok: false,
      errorCode: 'bridge_write_failed',
      error: `写入本地语音桥接脚本失败：${detail}`,
    };
  }
  appendInstallLog(30, `桥接脚本已就位：${bridgePath}`);

  return {
    ok: true,
    pythonPath: runtime.runtime.python,
    modelDir: modelRoot,
    bridgeScript: bridgePath,
    runtimeRoot: runtime.runtime.root ?? sttRuntimeRoot(),
    installedModels: [SENSEVOICE_REPO, VAD_REPO],
  };
}
