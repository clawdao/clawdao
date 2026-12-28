/**
 * services/voice/omniHardwareGate.ts —— Rust `omni_hardware_probe` 结果到
 * `shared/model-hardware-gate.ts` 纯函数门禁的**唯一适配层**。
 *
 * 探测与判定分离：Rust 只给真实硬件数值，门禁矩阵只在共享层有一份真值
 * （coding-standards §10 单一机制）。
 */

import {
  evaluateOmniHardwareGate,
  type HardwareCapabilities,
  type OmniGateDecision,
} from '@clawdao/clawdao/shared/model-hardware-gate';

export interface HardwareProbe {
  platform: string;
  arch: string;
  rosetta: boolean;
  unifiedMemoryGb: number | null;
  nvidiaVramGb: number | null;
  availableDiskGb: number | null;
}

export function toHardwareCapabilities(probe: HardwareProbe | null): HardwareCapabilities {
  return {
    platform:
      probe?.platform === 'macos' || probe?.platform === 'windows' || probe?.platform === 'linux'
      ? probe.platform
      : 'unknown',
    arch: probe?.arch ?? '',
    rosetta: probe?.rosetta ?? false,
    unifiedMemoryGb: probe?.unifiedMemoryGb ?? null,
    nvidiaVramGb: probe?.nvidiaVramGb ?? null,
    availableDiskGb: probe?.availableDiskGb ?? null,
  };
}

export function evaluateOmniGateFromProbe(probe: HardwareProbe | null): OmniGateDecision {
  return evaluateOmniHardwareGate(toHardwareCapabilities(probe));
}
