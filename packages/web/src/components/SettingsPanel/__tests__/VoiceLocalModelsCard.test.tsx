// @vitest-environment jsdom
/**
 * `components/SettingsPanel/__tests__/VoiceLocalModelsCard.test.ts` —— plan 151。
 *
 * ⭐ 直接钉住用户 2026-11-26 截图里那副**自相矛盾**的样子：
 *
 * ```
 *   SenseVoiceSmall v1.0.0    本地 · 当前使用中
 *   当前实际生效：浏览器语音识别
 * ```
 *
 * ⇒ 「当前使用中」之前只看**配置**（选了谁）⇒ 服务没起也写「当前使用中」；
 * ⇒ 现在统一看「**服务跑没跑**」⇒ 两句话不会再打架。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { VoiceLocalModelsCard, isLocalEngineRunning } from '../VoiceLocalModelsCard';
import type { ModelEntry } from '../../../services/llm';

const ENTRY = {
  id: 'local-stt-sensevoice',
  name: 'SenseVoiceSmall',
  version: '1.0.0',
  type: 'stt',
  category: 'local',
  models: ['SenseVoiceSmall'],
  defaultModel: 'SenseVoiceSmall',
  functions: ['asr'],
  enabled: true,
  localPath: '/app/models/stt',
  configJson: { name: 'local-stt-sensevoice', functions: ['asr'] },
} as unknown as ModelEntry;

function renderCard(props: Partial<React.ComponentProps<typeof VoiceLocalModelsCard>> = {}) {
  const onToggle = vi.fn();
  const onInstall = vi.fn();
  render(
    <VoiceLocalModelsCard
      engines={[ENTRY]}
      instances={[]}
      selectedEngineId={ENTRY.id}
      localIsEffective={false}
      senseVoiceInstalled={false}
      installing={false}
      installMessage={null}
      onInstall={onInstall}
      onToggle={onToggle}
      {...props}
    />,
  );
  return { onToggle, onInstall };
}

describe('isLocalEngineRunning', () => {
  it('⭐ 没有实例 ⇒ 没跑', () => {
    expect(isLocalEngineRunning('x', [])).toBe(false);
  });

  it('⭐⭐ 有端口且状态正常 ⇒ 跑着', () => {
    expect(
      isLocalEngineRunning('x', [{ id: 'x', status: 'running', port: 59098 } as never]),
    ).toBe(true);
  });

  it('⭐⭐ 状态是 stopped / error / stopping ⇒ 不算跑着', () => {
    for (const status of ['stopped', 'error', 'stopping']) {
      expect(
        isLocalEngineRunning('x', [{ id: 'x', status, port: 59098 } as never]),
      ).toBe(false);
    }
  });

  it('⭐⭐ 没有端口（还在启动）⇒ 不算跑着', () => {
    expect(
      isLocalEngineRunning('x', [{ id: 'x', status: 'starting', port: null } as never]),
    ).toBe(false);
  });
});

describe('VoiceLocalModelsCard —— 徽标如实反映', () => {
  it('⭐⭐⭐ 服务没跑 ⇒ **不写**「当前使用中」（哪怕配置里选了它）', () => {
    renderCard({ instances: [], localIsEffective: false });

    const state = screen.getByTestId(`stt-engine-state-${ENTRY.id}`);
    expect(state.textContent).toContain('未运行');
    expect(state.textContent).not.toContain('当前使用中');
  });

  it('⭐⭐⭐ 服务跑了且**实际生效** ⇒ 写「运行中 · 当前使用中」', () => {
    renderCard({
      instances: [{ id: ENTRY.id, status: 'running', port: 59098 } as never],
      localIsEffective: true,
    });

    const state = screen.getByTestId(`stt-engine-state-${ENTRY.id}`);
    expect(state.textContent).toContain('运行中');
    expect(state.textContent).toContain('当前使用中');
  });

  it('⭐⭐ 服务跑了但**实际生效的是别的**（降级中）⇒ 不写「当前使用中」', () => {
    renderCard({
      instances: [{ id: ENTRY.id, status: 'running', port: 59098 } as never],
      localIsEffective: false,
    });

    const state = screen.getByTestId(`stt-engine-state-${ENTRY.id}`);
    expect(state.textContent).toContain('运行中');
    expect(state.textContent).not.toContain('当前使用中');
  });
});

describe('VoiceLocalModelsCard —— 启停按钮', () => {
  it('⭐⭐ 没跑 ⇒ 按钮是「启动」，点了回调 onToggle(entry, false)', () => {
    const { onToggle } = renderCard({ instances: [] });

    fireEvent.click(screen.getByTestId(`stt-toggle-${ENTRY.id}`));
    expect(onToggle).toHaveBeenCalledWith(ENTRY, false);
  });

  it('⭐⭐ 在跑 ⇒ 按钮是「停止」，点了回调 onToggle(entry, true)', () => {
    const { onToggle } = renderCard({
      instances: [{ id: ENTRY.id, status: 'running', port: 59098 } as never],
    });

    fireEvent.click(screen.getByTestId(`stt-toggle-${ENTRY.id}`));
    expect(onToggle).toHaveBeenCalledWith(ENTRY, true);
  });
});

describe('VoiceLocalModelsCard —— 安装按钮文案', () => {
  it('⭐⭐ 没装 ⇒ 「下载并准备」', () => {
    renderCard({ senseVoiceInstalled: false });
    expect(screen.getByTestId('stt-install-button').textContent).toBe('下载并准备');
  });

  it('⭐⭐⭐ 已装 ⇒ 「重新下载并修复」（用户 2026-11-26 标注：「已经下载就不应显示这个了」）', () => {
    renderCard({ senseVoiceInstalled: true });
    expect(screen.getByTestId('stt-install-button').textContent).toBe('重新下载并修复');
  });

  it('⭐ 安装中 ⇒ 按钮禁用 + 「正在下载并准备…」', () => {
    renderCard({ installing: true });
    const btn = screen.getByTestId('stt-install-button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('正在下载');
  });
});
