/**
 * model-hardware-gate.test.ts —— 端侧全双工语音的硬件门禁矩阵（plan 197 §18.2.2 ② / A6）
 *
 * 钉住「门禁在下载之前」：不通过 ⇒ `allowed = false`（UI 不渲染下载按钮），
 * 而不是「下载 8.3 GB 之后才报错」。
 */
import { describe, expect, it } from 'bun:test';

import {
  evaluateOmniHardwareGate,
  MIN_FREE_DISK_GB,
  MIN_NVIDIA_VRAM_GB,
  MIN_UNIFIED_MEMORY_FULL_DUPLEX_GB,
  MIN_UNIFIED_MEMORY_HALF_DUPLEX_GB,
  type HardwareCapabilities,
} from '../model-hardware-gate';

function caps(over: Partial<HardwareCapabilities> = {}): HardwareCapabilities {
  return {
    platform: 'macos',
    arch: 'arm64',
    rosetta: false,
    unifiedMemoryGb: 64,
    nvidiaVramGb: null,
    availableDiskGb: 100,
    ...over,
  };
}

describe('硬件门禁矩阵（plan 197 §18.2.2 ②）', () => {
  it('macOS Apple Silicon ≥24 GB 统一内存 ⇒ 允许全双工', () => {
    const d = evaluateOmniHardwareGate(caps({ unifiedMemoryGb: MIN_UNIFIED_MEMORY_FULL_DUPLEX_GB }));
    expect(d.allowed).toBe(true);
    expect(d.fullDuplex).toBe(true);
    expect(d.halfDuplex).toBe(true);
    expect(d.runtime).toBe('llama.cpp-omni');
  });

  it('macOS Apple Silicon 16–23 GB ⇒ 允许下载，只给半双工', () => {
    const d = evaluateOmniHardwareGate(caps({ unifiedMemoryGb: 16 }));
    expect(d.allowed).toBe(true);
    expect(d.fullDuplex).toBe(false);
    expect(d.halfDuplex).toBe(true);
    expect(d.reason).toContain('半双工');

    const d23 = evaluateOmniHardwareGate(caps({ unifiedMemoryGb: 23.9 }));
    expect(d23.fullDuplex).toBe(false);
  });

  it('macOS Apple Silicon <16 GB ⇒ 不渲染下载按钮', () => {
    const d = evaluateOmniHardwareGate(caps({ unifiedMemoryGb: 15.9 }));
    expect(d.allowed).toBe(false);
    expect(d.runtime).toBeNull();
    expect(d.reason).toContain('16');
  });

  it('macOS Intel / Rosetta ⇒ 不渲染下载按钮', () => {
    expect(evaluateOmniHardwareGate(caps({ arch: 'x86_64' })).allowed).toBe(false);
    expect(evaluateOmniHardwareGate(caps({ rosetta: true })).allowed).toBe(false);
  });

  it('Windows x64 + NVIDIA ≥12 GB 显存 ⇒ 允许全双工', () => {
    const d = evaluateOmniHardwareGate(caps({
      platform: 'windows',
      arch: 'x86_64',
      unifiedMemoryGb: null,
      nvidiaVramGb: MIN_NVIDIA_VRAM_GB,
    }));
    expect(d.allowed).toBe(true);
    expect(d.fullDuplex).toBe(true);
  });

  it('Windows x64 无独显 / 显存不足 / ARM ⇒ 不渲染下载按钮', () => {
    expect(evaluateOmniHardwareGate(caps({
      platform: 'windows', arch: 'x86_64', unifiedMemoryGb: null, nvidiaVramGb: 11.9,
    })).allowed).toBe(false);
    expect(evaluateOmniHardwareGate(caps({
      platform: 'windows', arch: 'x86_64', unifiedMemoryGb: null, nvidiaVramGb: null,
    })).allowed).toBe(false);
    expect(evaluateOmniHardwareGate(caps({
      platform: 'windows', arch: 'arm64', unifiedMemoryGb: null, nvidiaVramGb: 24,
    })).allowed).toBe(false);
  });

  it('Linux x64 + NVIDIA ≥12 GB ⇒ 允许；ROCm / 无独显 ⇒ 灰掉', () => {
    expect(evaluateOmniHardwareGate(caps({
      platform: 'linux', arch: 'x86_64', unifiedMemoryGb: null, nvidiaVramGb: 12,
    })).allowed).toBe(true);
    expect(evaluateOmniHardwareGate(caps({
      platform: 'linux', arch: 'x86_64', unifiedMemoryGb: null, nvidiaVramGb: null, hasRocm: true,
    })).allowed).toBe(false);
    expect(evaluateOmniHardwareGate(caps({
      platform: 'linux', arch: 'x86_64', unifiedMemoryGb: null, nvidiaVramGb: null,
    })).allowed).toBe(false);
  });

  it('⭐ 任意平台可用磁盘 <12 GB ⇒ 优先拒绝，且原因提示需要多少空间', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const d = evaluateOmniHardwareGate(caps({
        platform,
        arch: platform === 'macos' ? 'arm64' : 'x86_64',
        nvidiaVramGb: platform === 'macos' ? null : 24,
        availableDiskGb: MIN_FREE_DISK_GB - 0.1,
      }));
      expect(d.allowed).toBe(false);
      expect(d.reason).toContain('磁盘空间不足');
      expect(d.requiredDiskGb).toBe(MIN_FREE_DISK_GB);
    }
  });

  it('探测值未知（null）⇒ fail-closed，不放行', () => {
    expect(evaluateOmniHardwareGate(caps({ unifiedMemoryGb: null })).allowed).toBe(false);
    expect(evaluateOmniHardwareGate(caps({ platform: 'unknown', arch: 'unknown' })).allowed).toBe(false);
    // 允许磁盘未知（不因探测不到剩余空间就挡住所有 Mac），但内存未知必须挡住。
    expect(evaluateOmniHardwareGate(caps({ availableDiskGb: null })).allowed).toBe(true);
  });
});
