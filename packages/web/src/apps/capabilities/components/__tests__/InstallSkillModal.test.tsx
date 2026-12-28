/**
 * InstallSkillModal —— 「安装技能」弹窗的行为守卫。
 *
 * 钉住的是**用户数据安全**与**可操作性**：
 *  ① 三类来源都在（文件夹 / .zip / Git·URL），且**没准备前**「安装」是 disabled；
 *  ② 目标 id 已存在 ⇒ **必须先问**（出现「覆盖 / 取消」），点「覆盖」才真的写盘
 *     —— 这是用户自己的技能目录，静默覆盖 = 删数据；
 *  ③ 安装成功走 `onInstalled` 回调（父组件据此重读列表 + 弹提示），
 *     而不是自己再写一套刷新。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

const pickDirectory = vi.fn();
vi.mock('@/services/fs/directoryPicker', () => ({
  pickDirectory: (...args: unknown[]) => pickDirectory(...args),
}));

const platformOpen = vi.fn();
vi.mock('@/services/platform', () => ({
  platformDialog: { open: (...args: unknown[]) => platformOpen(...args) },
}));

const prepareSkillFromSource = vi.fn();
const isSkillIdTaken = vi.fn();
const commitSkillInstall = vi.fn();
vi.mock('@/services/skills/installSkillFromSource', () => ({
  prepareSkillFromSource: (...args: unknown[]) => prepareSkillFromSource(...args),
  isSkillIdTaken: (...args: unknown[]) => isSkillIdTaken(...args),
  commitSkillInstall: (...args: unknown[]) => commitSkillInstall(...args),
  describeSource: () => '来源',
}));

import InstallSkillModal from '../InstallSkillModal';

const PREPARED = {
  files: [
    { path: 'SKILL.md', content: '---\nname: web-fetcher\n---\n' },
    { path: 'scripts/run.py', content: 'print(1)' },
  ],
  name: 'web-fetcher',
  description: '抓正文',
  suggestedId: 'web-fetcher',
  skipped: ['assets/logo.png（二进制文件，技能安装只搬文本文件）'],
  rootHint: 'my-skill',
};

function renderModal() {
  const onClose = vi.fn();
  const onInstalled = vi.fn();
  render(<InstallSkillModal onClose={onClose} onInstalled={onInstalled} />);
  return { onClose, onInstalled };
}

/** 走一遍「选文件夹 → 准备完成」。 */
async function pickFolder() {
  pickDirectory.mockResolvedValue('C:\\skills\\my-skill');
  prepareSkillFromSource.mockResolvedValue(PREPARED);
  fireEvent.click(screen.getByTestId('skill-install-pick-btn'));
  await screen.findByTestId('skill-install-id-input');
}

beforeEach(() => {
  pickDirectory.mockReset();
  platformOpen.mockReset();
  prepareSkillFromSource.mockReset();
  isSkillIdTaken.mockReset();
  commitSkillInstall.mockReset();
  commitSkillInstall.mockResolvedValue({ written: 2, failed: [], registryRefreshed: true });
});

describe('InstallSkillModal —— 结构与初始状态', () => {
  it('三类来源都在（一个弹窗三个 Tab）', () => {
    renderModal();
    expect(screen.getByTestId('skill-install-tab-folder')).toBeDefined();
    expect(screen.getByTestId('skill-install-tab-zip')).toBeDefined();
    expect(screen.getByTestId('skill-install-tab-url')).toBeDefined();
  });

  it('什么都没准备时「安装」是 disabled', () => {
    renderModal();
    const confirm = screen.getByTestId('skill-install-confirm-btn') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
  });

  it('点右上角关闭 / 取消都调 onClose', () => {
    const { onClose } = renderModal();
    fireEvent.click(screen.getByTestId('skill-install-close'));
    fireEvent.click(screen.getByTestId('skill-install-cancel-btn'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('URL 来源：空输入时「读取地址」disabled', () => {
    renderModal();
    fireEvent.click(screen.getByTestId('skill-install-tab-url'));
    const prepareBtn = screen.getByTestId('skill-install-prepare-btn') as HTMLButtonElement;
    expect(prepareBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('skill-install-input'), {
      target: { value: 'https://github.com/u/r' },
    });
    expect((screen.getByTestId('skill-install-prepare-btn') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('InstallSkillModal —— 选来源与预览', () => {
  it('选完文件夹后显示建议 ID、文件数，并允许安装', async () => {
    renderModal();
    await pickFolder();

    expect(prepareSkillFromSource).toHaveBeenCalledWith('folder', 'C:\\skills\\my-skill');
    expect((screen.getByTestId('skill-install-id-input') as HTMLInputElement).value).toBe('web-fetcher');
    expect(screen.getByTestId('skill-install-summary').textContent).toContain('2 个文件');
    expect(screen.getByText(/有 1 项未安装/)).toBeDefined();
    expect((screen.getByTestId('skill-install-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('选到非法 ID ⇒ 内联报错且「安装」disabled', async () => {
    renderModal();
    await pickFolder();
    fireEvent.change(screen.getByTestId('skill-install-id-input'), { target: { value: 'Bad ID' } });
    expect(screen.getByText(/ID 只能包含小写字母/)).toBeDefined();
    expect((screen.getByTestId('skill-install-confirm-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('读取失败 ⇒ 如实报错（不假装成功）', async () => {
    renderModal();
    pickDirectory.mockResolvedValue('C:\\skills\\nope');
    prepareSkillFromSource.mockRejectedValue(new Error('里面找不到 SKILL.md'));
    fireEvent.click(screen.getByTestId('skill-install-pick-btn'));
    const alert = await screen.findByTestId('skill-install-error');
    expect(alert.textContent).toContain('找不到 SKILL.md');
    expect((screen.getByTestId('skill-install-confirm-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('用户取消选文件夹 ⇒ 什么都不发生', async () => {
    renderModal();
    pickDirectory.mockResolvedValue(null);
    fireEvent.click(screen.getByTestId('skill-install-pick-btn'));
    await waitFor(() => expect(pickDirectory).toHaveBeenCalled());
    expect(prepareSkillFromSource).not.toHaveBeenCalled();
  });

  it('选 .zip（浏览器形态拿不到路径）⇒ 明确说明并给替代方案', async () => {
    renderModal();
    fireEvent.click(screen.getByTestId('skill-install-tab-zip'));
    platformOpen.mockResolvedValue('pack.zip'); // 只有文件名，不是绝对路径
    fireEvent.click(screen.getByTestId('skill-install-pick-btn'));
    const alert = await screen.findByTestId('skill-install-error');
    expect(alert.textContent).toContain('本地文件夹');
  });
});

describe('InstallSkillModal —— 冲突与安装', () => {
  it('无冲突 ⇒ 直接装，并调 onInstalled（父组件据此刷新列表）', async () => {
    const { onInstalled } = renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(false);

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));

    await waitFor(() => expect(commitSkillInstall).toHaveBeenCalledTimes(1));
    expect(commitSkillInstall.mock.calls[0][1]).toBe('web-fetcher');
    await waitFor(() =>
      expect(onInstalled).toHaveBeenCalledWith({
        id: 'web-fetcher',
        written: 2,
        failed: [],
        registryRefreshed: true,
      }),
    );
    expect(screen.queryByTestId('skill-install-conflict')).toBeNull();
  });

  it('同名已存在 ⇒ **先问**，不点「覆盖」就不写盘', async () => {
    const { onInstalled } = renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(true);

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));

    const conflict = await screen.findByTestId('skill-install-conflict');
    expect(conflict.textContent).toContain('已存在同名技能');
    expect(commitSkillInstall).not.toHaveBeenCalled();
    expect(onInstalled).not.toHaveBeenCalled();
  });

  it('点「覆盖」才写盘', async () => {
    const { onInstalled } = renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(true);

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));
    await screen.findByTestId('skill-install-conflict');
    fireEvent.click(screen.getByTestId('skill-install-overwrite-btn'));

    await waitFor(() => expect(commitSkillInstall).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onInstalled).toHaveBeenCalled());
  });

  it('点「取消」不写盘，并明确告知未改动', async () => {
    renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(true);

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));
    await screen.findByTestId('skill-install-conflict');
    fireEvent.click(screen.getByTestId('skill-install-conflict-cancel-btn'));

    expect(screen.queryByTestId('skill-install-conflict')).toBeNull();
    expect(commitSkillInstall).not.toHaveBeenCalled();
    expect(screen.getByTestId('skill-install-error').textContent).toContain('未做任何改动');
  });

  it('改 ID 后重新判定冲突（换成不冲突的名字就能装）', async () => {
    renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(true);

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));
    await screen.findByTestId('skill-install-conflict');

    isSkillIdTaken.mockResolvedValue(false);
    fireEvent.change(screen.getByTestId('skill-install-id-input'), {
      target: { value: 'web-fetcher-2' },
    });
    expect(screen.queryByTestId('skill-install-conflict')).toBeNull();

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));
    await waitFor(() => expect(commitSkillInstall).toHaveBeenCalledTimes(1));
    expect(commitSkillInstall.mock.calls[0][1]).toBe('web-fetcher-2');
  });

  it('写盘失败 ⇒ 显示原因，不调 onInstalled', async () => {
    const { onInstalled } = renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(false);
    commitSkillInstall.mockRejectedValue(new Error('Skill id must not start with -'));

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));

    const alert = await screen.findByTestId('skill-install-error');
    expect(alert.textContent).toContain('安装失败');
    expect(onInstalled).not.toHaveBeenCalled();
  });

  it('注册表刷新失败 ⇒ 如实把 registryRefreshed=false 传给父组件（不假装成功）', async () => {
    const { onInstalled } = renderModal();
    await pickFolder();
    isSkillIdTaken.mockResolvedValue(false);
    commitSkillInstall.mockResolvedValue({ written: 2, failed: [], registryRefreshed: false });

    fireEvent.click(screen.getByTestId('skill-install-confirm-btn'));

    await waitFor(() =>
      expect(onInstalled).toHaveBeenCalledWith({
        id: 'web-fetcher',
        written: 2,
        failed: [],
        registryRefreshed: false,
      }),
    );
  });
});
