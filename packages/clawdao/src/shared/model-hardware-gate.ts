/**
 * model-hardware-gate.ts —— 端侧全双工语音模型的**硬件门禁纯函数**
 *（plan 197 §18.2.2 ② / §19.1 A6）
 *
 * ⭐⭐ 门禁必须在**下载之前**：不通过就**不渲染下载按钮**，
 *   而不是让用户下完 8.3 GB 才发现跑不起来。
 *
 * ## 阈值来源与校准
 *
 * 初值来自厂商与第三方口径（plan 197 §18.2.2 ②），并在 plan 197 §20 A0
 * 实测中校准：Apple M4 Pro / 64 GB 统一内存，MiniCPM-o 4.5 Q4_K_M GGUF
 * 全套 8.3 GB，llama.cpp-omni (Metal) 实测物理内存 3.6 GB（峰值 3.9 GB），
 * 首帧音频 523 ms。因此「可用磁盘 ≥ 12 GB」留有足够余量。
 *
 * ⚠️ 这是**纯函数**：零 I/O、零 DOM、零 Bun API —— sidecar 与 web 共用，
 *   可单测、可 ABAB 变异验证。真实硬件数值由上层探测命令填入
 *   （探测命令本身尚未接入，见 plan 197 §20 未实施清单）。
 *
 * @module shared/model-hardware-gate
 */

export type GatePlatform = 'macos' | 'windows' | 'linux' | 'unknown';

/** 端侧全双工语音套件的硬件能力快照（单位：GB）。未知字段为 `null`。 */
export interface HardwareCapabilities {
  platform: GatePlatform;
  /** `arm64` / `x86_64` / … */
  arch: string;
  /** macOS 上是否通过 Rosetta 转译运行。 */
  rosetta: boolean;
  /** Apple Silicon 统一内存总量（GB），非 Apple Silicon 为 `null`。 */
  unifiedMemoryGb: number | null;
  /** NVIDIA 独显显存（GB），无 NVIDIA 独显为 `null`。 */
  nvidiaVramGb: number | null;
  /** Linux ROCm 设备（如 Strix Halo）存在时为 `true`。 */
  hasRocm?: boolean;
  /** 当前可用磁盘空间（GB）。 */
  availableDiskGb: number | null;
}

export interface OmniGateDecision {
  /** 是否允许渲染下载按钮。`false` ⇒ 不渲染，只展示原因。 */
  allowed: boolean;
  /** 是否允许原生全双工（llama.cpp-omni）。 */
  fullDuplex: boolean;
  /** 是否允许半双工。 */
  halfDuplex: boolean;
  /** 推荐运行时；不允许时为 `null`。 */
  runtime: 'llama.cpp-omni' | null;
  /** 需要多少磁盘空间（GB）。 */
  requiredDiskGb: number;
  /** 给用户看的中文原因（拒绝时必填，允许时为「可安装」说明）。 */
  reason: string;
}

/** macOS Apple Silicon 全双工最低统一内存（GB，厂商口径）。 */
export const MIN_UNIFIED_MEMORY_FULL_DUPLEX_GB = 24;
/** macOS Apple Silicon 半双工最低统一内存（GB，厂商口径）。 */
export const MIN_UNIFIED_MEMORY_HALF_DUPLEX_GB = 16;
/** Windows / Linux NVIDIA 全双工最低显存（GB）。 */
export const MIN_NVIDIA_VRAM_GB = 12;
/** 套件最低可用磁盘（GB）：Q4_K_M 全套 8.3 GB + 余量。 */
export const MIN_FREE_DISK_GB = 12;

function isAppleSilicon(caps: HardwareCapabilities): boolean {
  return caps.platform === 'macos' && caps.arch === 'arm64' && !caps.rosetta;
}

function deny(reason: string): OmniGateDecision {
  return {
    allowed: false,
    fullDuplex: false,
    halfDuplex: false,
    runtime: null,
    requiredDiskGb: MIN_FREE_DISK_GB,
    reason,
  };
}

function allow(fullDuplex: boolean, suffix: string): OmniGateDecision {
  return {
    allowed: true,
    fullDuplex,
    halfDuplex: true,
    runtime: 'llama.cpp-omni',
    requiredDiskGb: MIN_FREE_DISK_GB,
    reason: fullDuplex
      ? `此设备支持端侧全双工语音（${suffix}）。`
      : `此设备仅支持端侧半双工语音（${suffix}）。`,
  };
}

/**
 * 门禁判定 —— 不通过就**不渲染下载按钮**。
 *
 * 判据顺序（磁盘不足优先于一切）：
 *   1. 可用磁盘 < 12 GB ⇒ 拒绝；
 *   2. macOS Intel / Rosetta ⇒ 拒绝；
 *   3. macOS Apple Silicon：≥24 GB 统一内存 ⇒ 全双工；16–23 GB ⇒ 只给半双工；<16 GB ⇒ 拒绝；
 *   4. Windows x64 + NVIDIA ≥12 GB ⇒ 全双工；否则拒绝（Windows ARM 明确拒绝）；
 *   5. Linux x64 + NVIDIA ≥12 GB ⇒ 全双工；ROCm / 无 NVIDIA ⇒ 拒绝（待验证，灰掉）；
 *   6. 其它 ⇒ 拒绝。
 */
export function evaluateOmniHardwareGate(caps: HardwareCapabilities): OmniGateDecision {
  if (caps.availableDiskGb !== null && caps.availableDiskGb < MIN_FREE_DISK_GB) {
    return deny(
      `磁盘空间不足：端侧全双工语音模型全套需要约 ${MIN_FREE_DISK_GB} GB 可用空间，` +
      `当前仅 ${caps.availableDiskGb.toFixed(1)} GB。`,
    );
  }

  if (caps.platform === 'macos') {
    if (caps.rosetta || caps.arch !== 'arm64') {
      return deny('此 Mac 不是 Apple Silicon（或在 Rosetta 下运行），不支持端侧全双工语音运行时。');
    }
    const mem = caps.unifiedMemoryGb;
    if (mem === null) {
      return deny('无法探测统一内存大小，保守起见不开放端侧全双工语音下载。');
    }
    if (mem >= MIN_UNIFIED_MEMORY_FULL_DUPLEX_GB) {
      return allow(true, `${mem.toFixed(0)} GB 统一内存`);
    }
    if (mem >= MIN_UNIFIED_MEMORY_HALF_DUPLEX_GB) {
      return allow(false, `${mem.toFixed(0)} GB 统一内存，未达 ${MIN_UNIFIED_MEMORY_FULL_DUPLEX_GB} GB 全双工门槛`);
    }
    return deny(
      `统一内存 ${mem.toFixed(0)} GB 低于半双工最低要求 ${MIN_UNIFIED_MEMORY_HALF_DUPLEX_GB} GB。`,
    );
  }

  if (caps.platform === 'windows') {
    if (caps.arch !== 'x86_64') {
      return deny('Windows ARM 暂不支持端侧全双工语音运行时（待验证）。');
    }
    if (caps.nvidiaVramGb === null || caps.nvidiaVramGb < MIN_NVIDIA_VRAM_GB) {
      return deny(
        `Windows 需要 NVIDIA 独立显存 ≥ ${MIN_NVIDIA_VRAM_GB} GB；` +
        '无独显或显存不足时不支持下载。',
      );
    }
    return allow(true, `NVIDIA ${caps.nvidiaVramGb.toFixed(0)} GB 显存`);
  }

  if (caps.platform === 'linux') {
    if (caps.arch !== 'x86_64') {
      return deny('Linux 非 x64 架构暂不支持端侧全双工语音运行时。');
    }
    if (caps.hasRocm && caps.nvidiaVramGb === null) {
      return deny('Linux ROCm 后端仍在验证中，暂不开放下载。');
    }
    if (caps.nvidiaVramGb === null || caps.nvidiaVramGb < MIN_NVIDIA_VRAM_GB) {
      return deny(
        `Linux 需要 NVIDIA 独立显存 ≥ ${MIN_NVIDIA_VRAM_GB} GB；` +
        'Wayland / 无独显环境暂不支持下载。',
      );
    }
    return allow(true, `NVIDIA ${caps.nvidiaVramGb.toFixed(0)} GB 显存`);
  }

  return deny('无法识别当前平台，暂不开放端侧全双工语音下载。');
}
