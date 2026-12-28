// @vitest-environment jsdom
/**
 * OmniVoiceInstallSection.test.tsx —— plan 197 §25
 *
 * 钉住用户截图批注的两条修复：
 * ① 云端备选不再折叠藏起来，且**必须给出申请 API Key 的网址与路径**；
 * ② 勾选云端但没填 Key 时给可见提示，不让人以为保存就生效。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock('../../../services/tauri', () => ({ listen: async () => () => {} }));

import { OmniVoiceInstallSection } from '../OmniVoiceInstallSection';

const HW = {
  platform: 'macos',
  arch: 'arm64',
  rosetta: false,
  unifiedMemoryGb: 64,
  nvidiaVramGb: null,
  availableDiskGb: 100,
};
const DL = {
  downloading: false,
  installed: false,
  downloadedBytes: 0,
  totalBytes: 8_306_742_400,
  percent: 0,
  currentFile: null,
  completedFiles: 0,
  totalFiles: 10,
  error: null,
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'omni_hardware_probe') return HW;
    if (cmd === 'omni_download_status') return DL;
    if (cmd === 'omni_voice_probe') return { available: false };
    if (cmd === 'omni_cloud_config_get') return { enabled: false, apiKey: '' };
    return undefined;
  });
});

describe('OmniVoiceInstallSection', () => {
  it('⭐ 云端备选直接可见，给出 ModelBest 申请网址与三步路径', async () => {
    render(<OmniVoiceInstallSection />);
    const link = await screen.findByTestId('omni-cloud-key-url') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://platform.modelbest.cn/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText(/登录控制台 → API Keys → 创建密钥并复制/)).toBeTruthy();
    // 不需要先点展开就能看到输入框和保存按钮
    expect(screen.getByTestId('omni-cloud-enabled')).toBeTruthy();
    expect(screen.getByTestId('omni-cloud-api-key')).toBeTruthy();
    expect(screen.getByTestId('omni-cloud-save')).toBeTruthy();
  });

  it('⭐ 勾选云端但没填 Key ⇒ 提示保存后仍用本机，不谎报生效', async () => {
    render(<OmniVoiceInstallSection />);
    await screen.findByTestId('omni-cloud-enabled');
    fireEvent.click(screen.getByTestId('omni-cloud-enabled'));
    expect(screen.getByTestId('omni-cloud-key-missing').textContent).toContain('仍会使用本机语音');
  });

  it('硬件门禁通过且未安装 ⇒ 显示一键下载按钮与体积/磁盘需求', async () => {
    render(<OmniVoiceInstallSection />);
    const btn = await screen.findByTestId('omni-voice-download');
    expect(btn.textContent).toContain('一键下载并自动校验');
    expect(screen.getByText(/需要至少 .* GB 可用磁盘/)).toBeTruthy();
  });
});
