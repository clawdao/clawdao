// @vitest-environment jsdom
/**
 * `components/SettingsPanel/__tests__/VoiceVadSection.test.tsx` —— plan 197 §28。
 *
 * ⭐ 钉住用户 2026-12-26 真机截图里那条 bug：VAD「出字节奏」滑块标签漏出了
 *   **原始 i18n key**（`settings.voice.segmentSilence`）。根因：i18next 对
 *   缺失 key **返回 key 本身**（truthy）⇒ `t(key) || 兜底` 的兜底永远不触发。
 *   ⇒ `tr()` 帮手：返回值等于 key 本身视为缺失，走中文兜底。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { VoiceVadSection } from '../VoiceVadSection';

const base = { vadThreshold: 0.02, segmentSilenceMs: 1500, updateVoice: vi.fn() };

describe('VoiceVadSection —— i18n 缺 key 不漏原始 key', () => {
  it('⭐⭐⭐ t 返回 key 本身（缺失）⇒ 用中文兜底，而不是显示 key', () => {
    // 模拟 i18next 缺 key 的真实行为：原样返回 key。
    const brokenT = (key: string) => key;
    render(<VoiceVadSection {...base} t={brokenT} />);
    expect(screen.getByText('语音活动检测 (VAD)')).toBeTruthy();
    expect(screen.getByText('出字节奏（安静 1.5 秒算一句说完）')).toBeTruthy();
    // 全页面不许出现任何 settings.voice.* 原始 key
    expect(document.body.textContent).not.toContain('settings.voice.');
  });

  it('⭐ t 正常返回译文 ⇒ 用译文（含 {{value}} 插值）', () => {
    const t = (key: string, params?: Record<string, unknown>) =>
      key === 'settings.voice.segmentSilence' ? `cadence ${params?.value}s` : `译:${key}`;
    render(<VoiceVadSection {...base} t={t as any} />);
    expect(screen.getByText('cadence 1.5s')).toBeTruthy();
  });
});

describe('VoiceVadSection —— embedded 模式', () => {
  it('⭐ embedded：去外框、标题降级为小节名；滑块仍可调', () => {
    const updateVoice = vi.fn();
    render(<VoiceVadSection {...base} updateVoice={updateVoice} embedded />);
    const root = screen.getByText('识别节奏（VAD）').parentElement!;
    expect(root.tagName).toBe('DIV');
    expect(root.className).not.toContain('border');
    const sliders = document.querySelectorAll('input[type="range"]');
    expect(sliders.length).toBe(2);
    fireEvent.change(sliders[1], { target: { value: '2000' } });
    expect(updateVoice).toHaveBeenCalledWith({ sttSegmentSilenceMs: 2000 });
  });
});
