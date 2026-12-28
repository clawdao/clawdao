/**
 * `src/server/stt-runtime.ts` —— 本地语音识别的 **Python 运行时**（发现 + 自建）。
 *
 * ## 为什么单独有这个模块（用户 2026-11-26：「不要考虑 FunASR 模型，不是必须有它才行」）
 *
 * 之前的实现把「能不能用本地语音识别」绑死在**用户电脑上恰好有那个 FunASR 包**上：
 * 找不到那个包 ⇒ 一键安装直接返回 `runtime_not_found` ⇒ 用户必须自己先去装一个包。
 * ⇒ **SenseVoice 不是一等公民**，这正是用户不接受的地方。
 *
 * ⇒ 现在：**ClawDao 自己管运行时**。
 *
 * ## 运行时从哪来（按优先级）
 *
 * 1. **ClawDao 自管的 venv**（`<appData>/runtimes/stt/venv`）
 *    —— 上次装过就直接用（0 下载、0 等待）。
 * 2. **用户自己的 python 环境**里已经装了 `funasr_onnx`
 *    —— 0 下载（用户自己搞过 ⇒ 用他的）。
 * 3. **用系统 python 自建一个 venv**（`python -m venv` + `pip install funasr-onnx`）
 *    —— 这是「一键」的含义：用户只需要有 python3 就能装好。
 * 4. 都没有 ⇒ `runtime_not_found` + 人话错误（告诉用户缺什么、怎么办）。
 *
 * ## ⭐ 为什么是 **ONNX** 后端（不是 torch）
 *
 * 真机实测（2026-11-26，macOS arm64）：
 *
 * | 后端 | 运行时 | 模型 | 合计 | 推理（4s 音频，热态） |
 * |---|---|---|---|---|
 * | torch（FunASR 包自带） | 1.4 GB | 900 MB | **2.3 GB** | ~0.8 s |
 * | **ONNX（`funasr-onnx`）** | 611 MB | 241 MB | **853 MB** | **0.07 s** |
 *
 * ⇒ ONNX 轻 2.7 倍、快 10 倍 ⇒ 一键安装的等待时间可以接受。
 *
 * ⭐ **标点**（ONNX 版 SenseVoice 默认**不带**标点）：
 *   `funasr_onnx` 的 `textnorm` 默认是 `"woitn"`（不带 ITN）⇒ 输出无标点；
 *   传 `textnorm="withitn"` ⇒ 标点回来（实测与 torch 版逐字一致）。
 *   ⇒ 桥接脚本必须显式传 `withitn`（见 `bridges/funasr-sensevoice-onnx-bridge.ts`）。
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';

import { getClawdaoAppDataDir } from './paths';

/* ------------------------------------------------------------------ 类型 */

/** 一个可用的 STT 运行时。 */
export interface SttRuntime {
  /** python 可执行文件的**绝对路径**。 */
  python: string;
  /** 这个运行时是哪来的（诊断用）。 */
  origin: 'self-managed' | 'user-env';
  /** 运行时根目录（自管 venv 的 `<appData>/runtimes/stt`）。 */
  root: string;
}

/** 找不到 / 建不起来时的错误分类。 */
export type SttRuntimeErrorCode = 'runtime_not_found' | 'runtime_bootstrap_failed';

/** 错误分类 + 人话原因。 */
export interface SttRuntimeResult {
  ok: boolean;
  runtime?: SttRuntime;
  errorCode?: SttRuntimeErrorCode;
  error?: string;
}

/* ------------------------------------------------------------------ 路径 */

/** ClawDao 自管的运行时根目录（`<appData>/runtimes/stt`）。 */
export function sttRuntimeRoot(): string {
  return join(getClawdaoAppDataDir(), 'runtimes', 'stt');
}

/** venv 里的 python（POSIX `bin/python`，Windows `Scripts/python.exe`）。 */
export function venvPythonPath(venvDir: string): string {
  return process.platform === 'win32'
    ? join(venvDir, 'Scripts', 'python.exe')
    : join(venvDir, 'bin', 'python');
}

/* ------------------------------------------------------------------ 探测 */

/**
 * 这个 python 能不能跑 ONNX 版 FunASR？
 *
 * 判据 = `import funasr_onnx` 成功（**不检查 torch** ⇒
 * 只要有 onnxruntime 就够 ⇒ 装得轻）。
 */
export function probeRuntimePython(python: string): boolean {
  try {
    const r = spawnSync(
      python,
      ['-c', 'import funasr_onnx, onnxruntime; print("ok")'],
      { encoding: 'utf8', timeout: 60000, windowsHide: true },
    );
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * 候选的系统 python（按优先级）。
 *
 * ⚠️ **不假设 `python3` 一定在 PATH 里** ⇒ 每个候选都实测
 *   （有的发行版只给 `python`，有的 conda 只给 `python3.12`）。
 */
export function systemPythonCandidates(): string[] {
  const candidates = [
    process.platform === 'win32' ? 'python' : 'python3',
    'python',
    'python3.12',
    'python3.11',
    'python3.10',
    'python3.9',
  ];
  const found: string[] = [];
  for (const name of candidates) {
    try {
      const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (r.status === 0) {
        const p = (r.stdout ?? '').split('\n')[0]?.trim();
        if (p) found.push(p);
      }
    } catch {
      /* 这个没有 */
    }
  }
  return found;
}

/* ------------------------------------------------------------------ 自建 */

/** pip 镜像（国内加速优先，失败回落到官方源）。 */
const PIP_INDEXES = [
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://pypi.org/simple',
];

/**
 * 用系统 python 建一个 venv 并装上 `funasr-onnx`。
 *
 * ⭐ 走**镜像优先**：本机实测 `pypi.org` 首字节 12s，官方源直接 pip 会很慢。
 */
export async function bootstrapRuntime(): Promise<SttRuntimeResult> {
  const root = sttRuntimeRoot();
  const venvDir = join(root, 'venv');

  const sysList = systemPythonCandidates();
  if (sysList.length === 0) {
    return {
      ok: false,
      errorCode: 'runtime_not_found',
      error:
        '没找到可用的 Python。装一个 Python 3.9+（macOS/Linux 一般自带 python3，' +
        'Windows 可从 python.org 下载）之后再来点「下载并准备」。',
    };
  }

  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  } catch {
    /* 目录建不出来 ⇒ 后面 venv 会失败，报人话错误 */
  }

  let lastErr = '';
  for (const sys of sysList) {
    // ① 先建 venv
    const venv = spawnSync(sys, ['-m', 'venv', venvDir], {
      encoding: 'utf8',
      timeout: 180000,
      windowsHide: true,
    });
    const python = venvPythonPath(venvDir);
    if (venv.status !== 0 || !existsSync(python)) {
      lastErr = (venv.stderr || venv.stdout || 'venv 创建失败').trim().split('\n').slice(-3).join('\n');
      continue;
    }

    // ② 再装 funasr-onnx（镜像优先，失败回落官方源）
    let installed = false;
    for (const index of PIP_INDEXES) {
      const pip = spawnSync(
        python,
        ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-i', index, 'funasr-onnx'],
        { encoding: 'utf8', timeout: 900000, windowsHide: true },
      );
      if (pip.status === 0) {
        installed = true;
        break;
      }
      lastErr = (pip.stderr || pip.stdout || '').trim().split('\n').slice(-3).join('\n');
    }
    if (!installed) continue;

    if (probeRuntimePython(python)) {
      return { ok: true, runtime: { python, origin: 'self-managed', root } };
    }
    lastErr = '装好了但 import funasr_onnx 失败';
  }

  return {
    ok: false,
    errorCode: 'runtime_bootstrap_failed',
    error: `本地语音运行环境准备失败：${lastErr || '未知原因'}。可以手动执行：python3 -m venv ${venvDir} && ${venvDir}/bin/pip install funasr-onnx`,
  };
}

/* -------------------------------------------------------------- 测试缝 */

/**
 * ⭐ 测试缝：**替换**「找/建运行时」的整段逻辑。
 *
 * 为什么需要：真跑一次要 `pip install funasr-onnx`（611 MB / 数十秒）
 * ⇒ 单测里必须能直接塞一个「就绪的运行时」。
 * （沿用仓库既有模式：`install-app` 的 `__setDownloadOverrideForTests`。）
 */
let runtimeOverride: SttRuntimeResult | null = null;

/** 测试用：钉死运行时（传 `null` 取消）。 */
export function __setSttRuntimeOverrideForTests(value: SttRuntimeResult | null): void {
  runtimeOverride = value;
}

/* -------------------------------------------------------------- 对外入口 */

/**
 * ⭐ **拿到一个能跑本地语音的运行时**（找不到就现建）。
 *
 * 顺序：自管 venv → 用户自己的 python（已装 funasr_onnx）→ 自建 venv。
 */
export async function ensureSttRuntime(): Promise<SttRuntimeResult> {
  if (runtimeOverride) return runtimeOverride;

  // ① 自管 venv（装过就直接用）
  const root = sttRuntimeRoot();
  const managed = venvPythonPath(join(root, 'venv'));
  if (existsSync(managed) && probeRuntimePython(managed)) {
    return { ok: true, runtime: { python: managed, origin: 'self-managed', root } };
  }

  // ② 用户自己的 python 环境（他已经装过 funasr-onnx ⇒ 0 下载）
  for (const candidate of systemPythonCandidates()) {
    if (probeRuntimePython(candidate)) {
      return {
        ok: true,
        runtime: { python: candidate, origin: 'user-env', root: sttRuntimeRoot() },
      };
    }
  }

  // ③ 自建
  return bootstrapRuntime();
}

/** 运行时是否已经就绪（不触发自建）。 */
export function sttRuntimeReady(): boolean {
  const managed = venvPythonPath(join(sttRuntimeRoot(), 'venv'));
  if (existsSync(managed) && probeRuntimePython(managed)) return true;
  return systemPythonCandidates().some((p) => probeRuntimePython(p));
}

/** 读一下运行时里 funasr_onnx 的版本（诊断用；读不到返回空串）。 */
export function readRuntimeVersion(python: string): string {
  try {
    const r = spawnSync(python, ['-c', 'import funasr_onnx,importlib.metadata as m;print(m.version("funasr-onnx"))'], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    return r.status === 0 ? (r.stdout ?? '').trim() : '';
  } catch {
    return '';
  }
}
