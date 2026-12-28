import { describe, expect, it } from 'vitest';
import { evaluateOmniGateFromProbe, toHardwareCapabilities } from '../omniHardwareGate';

describe('omniHardwareGate —— Rust 硬件探测到共享门禁的适配', () => {
  it('M4 Pro 64GB + 充足磁盘 ⇒ 允许全双工', () => {
    const decision = evaluateOmniGateFromProbe({
      platform: 'macos',
      arch: 'arm64',
      rosetta: false,
      unifiedMemoryGb: 64,
      nvidiaVramGb: null,
      availableDiskGb: 180,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.fullDuplex).toBe(true);
    expect(decision.runtime).toBe('llama.cpp-omni');
  });

  it('16GB Apple Silicon ⇒ 只允许半双工', () => {
    const decision = evaluateOmniGateFromProbe({
      platform: 'macos',
      arch: 'arm64',
      rosetta: false,
      unifiedMemoryGb: 16,
      nvidiaVramGb: null,
      availableDiskGb: 50,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.fullDuplex).toBe(false);
  });

  it('磁盘 < 12GB 或探测为空 ⇒ 拒绝且给中文原因', () => {
    const low = evaluateOmniGateFromProbe({
      platform: 'macos',
      arch: 'arm64',
      rosetta: false,
      unifiedMemoryGb: 64,
      nvidiaVramGb: null,
      availableDiskGb: 8,
    });
    expect(low.allowed).toBe(false);
    expect(low.reason).toContain('磁盘空间不足');
    const unknown = evaluateOmniGateFromProbe(null);
    expect(unknown.allowed).toBe(false);
    expect(toHardwareCapabilities(null).platform).toBe('unknown');
  });
});
