/**
 * computerUseCapabilities.test.ts —— plan 197 §24
 *
 * 钉住「电脑操控」开关打开后给用户的权限提示语义：
 * 探测结果必须翻译成**人话 + 可操作路径**（系统设置 › 隐私与安全性），
 * 不允许「开了开关却静默失败」。
 */
import { describe, expect, it } from 'vitest';
import { computerUseBlockReason } from '../computerUseCapabilities';

describe('computerUseBlockReason', () => {
  it('探测失败 ⇒ 如实提示，不假装可用', () => {
    expect(computerUseBlockReason(null)).toBe('无法探测桌面权限');
  });

  it('平台不支持 ⇒ 用服务端给出的 detail', () => {
    expect(computerUseBlockReason({
      platform: 'linux',
      supported: false,
      screenRecording: false,
      accessibility: false,
      detail: 'linux 暂未实现',
    })).toBe('linux 暂未实现');
  });

  it('缺 TCC 权限 ⇒ 列全缺项并给出打开路径', () => {
    const reason = computerUseBlockReason({
      platform: 'macos',
      supported: true,
      screenRecording: false,
      accessibility: true,
      detail: '屏幕录制未授权',
    });
    expect(reason).toContain('屏幕录制');
    expect(reason).not.toContain('辅助功能');
    expect(reason).toContain('隐私与安全性');
  });

  it('两项权限齐备 ⇒ null（无阻塞）', () => {
    expect(computerUseBlockReason({
      platform: 'macos',
      supported: true,
      screenRecording: true,
      accessibility: true,
      detail: 'ok',
    })).toBeNull();
  });
});
