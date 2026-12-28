/**
 * plan 098 G4/G5 —— 扫码即用 + 老板页 IM 快捷入口。
 *
 * 这两件事都很难用纯组件单测覆盖（一个跨 6 个 QR 面板 + 网关 thunk，
 * 一个跨 stage header + 员工设置弹窗），所以这里分两层：
 *   - **纯函数行为**：applyQrLink / buildGatewayConfig / 状态映射；
 *   - **接线守卫**：所有 QR 面板必须走 onLinked；老板页徽标必须真的能打开
 *     IM Tab 且定位平台。
 *
 * ⚠️ 读源码的守卫先剥注释（本仓已踩过多次）。
 */

import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { stripSourceComments } from '../test-utils/stripSourceComments';
import {
  applyQrLink,
  buildGatewayConfig,
  channelStatusFromRuntime,
} from '../stage/components/imGatewayStart';

const SRC_ROOT = join(__dirname, '..');
const COMPONENTS = join(SRC_ROOT, 'stage', 'components');

function readStripped(file: string): string {
  return stripSourceComments(readFileSync(file, 'utf-8'));
}

function rel(file: string): string {
  return relative(SRC_ROOT, file).split(sep).join('/');
}

const QR_PANELS = [
  'FeishuQrPanel.tsx',
  'DingTalkQrPanel.tsx',
  'WecomQrPanel.tsx',
  'PopoQrPanel.tsx',
  'NimQrPanel.tsx',
  'WechatyQrPanel.tsx',
];

describe('plan 098 G4 — 扫码成功后自动启动（纯函数行为）', () => {
  it('applyQrLink：强制 enabled、状态先置 connecting、清掉旧错误', () => {
    const before = [
      {
        type: 'feishu' as const,
        enabled: false,
        status: 'error' as const,
        errorMessage: 'old error',
        token: 'stale',
      },
    ];
    const { channels, channel } = applyQrLink(before, 'feishu', {
      token: 'cli_new',
      advanced: { appSecret: 'secret' },
    });

    expect(channel.enabled).toBe(true);
    expect(channel.status).toBe('connecting');
    expect(channel.errorMessage).toBeUndefined();
    expect(channel.token).toBe('cli_new');
    expect(channels).toHaveLength(1);
    expect(channels[0]).toBe(channel);
  });

  it('applyQrLink：不存在时追加新 channel', () => {
    const { channels } = applyQrLink(undefined, 'dingtalk', { token: 'ding' });
    expect(channels).toHaveLength(1);
    expect(channels[0].type).toBe('dingtalk');
    expect(channels[0].enabled).toBe(true);
  });

  it('buildGatewayConfig：凭证 / 高级字段 / accountId 都映射进 credentials', () => {
    const config = buildGatewayConfig(
      'feishu',
      {
        type: 'feishu',
        enabled: true,
        token: 'cli_1',
        advanced: { appSecret: 'sec', domain: 'feishu' },
        autoReply: false,
        mentionTrigger: true,
        groups: ['g1'],
      },
      'emp-1',
    );

    expect(config.platform).toBe('feishu');
    expect(config.credentials).toMatchObject({
      token: 'cli_1',
      appSecret: 'sec',
      domain: 'feishu',
    });
    expect(config.accountId).toBe('emp-1');
    expect(config.autoReply).toBe(false);
    expect(config.mentionTrigger).toBe(true);
    expect(config.allowFrom).toEqual(['g1']);
  });

  it('buildGatewayConfig：钉钉扫码凭证要映射成适配器认的 appKey/appSecret', () => {
    const config = buildGatewayConfig('dingtalk', {
      type: 'dingtalk',
      enabled: true,
      token: 'ding-client-id',
      advanced: { clientSecret: 'ding-client-secret' },
    });
    // dingtalk.ts 的 validate 读 appKey/appSecret，不是 token/clientSecret
    expect(config.credentials.appKey).toBe('ding-client-id');
    expect(config.credentials.appSecret).toBe('ding-client-secret');
  });

  it('channelStatusFromRuntime：只有 running 才是 connected', () => {
    expect(channelStatusFromRuntime('running')).toBe('connected');
    expect(channelStatusFromRuntime('starting')).toBe('connecting');
    expect(channelStatusFromRuntime('error')).toBe('error');
    expect(channelStatusFromRuntime('stopped')).toBe('disconnected');
    expect(channelStatusFromRuntime('unknown')).toBeUndefined();
  });
});

describe('plan 098 G4 — 六个 QR 面板都必须走 onLinked（接线守卫）', () => {
  for (const panel of QR_PANELS) {
    it(`${panel}：成功分支调用 onLinked（缺省才回落 onConfigChange）`, () => {
      const file = join(COMPONENTS, panel);
      const src = readStripped(file);
      expect(src, `${rel(file)} 缺 onLinked prop`).toContain('onLinked');
      expect(
        src,
        `${rel(file)} 的扫码成功分支没有调用 onLinked ⇒ 只会填凭证、不会自动启动`,
      ).toContain('if (onLinked) onLinked(update);');
      expect(
        src,
        `${rel(file)} 仍把扫码成功写成 status: 'connected'（假成功）`,
      ).not.toContain("status: 'connected'");
    });
  }

  it('ImSettingsTab：扫码成功路径真的调用 startGateway，且用真实状态映射', () => {
    const file = join(COMPONENTS, 'ImSettingsTab.tsx');
    const src = readStripped(file);
    expect(src).toContain('handleQrLinked');
    expect(src).toContain('onLinked={handleQrLinked}');
    expect(src).toContain('buildGatewayConfig');
    // 自动启动必须真的 dispatch startGateway（不是只改 UI 文案）
    expect(src).toContain('startGateway(buildGatewayConfig');
    // 不能再在 spawn 返回时就写 connected
    expect(src).toContain('channelStatusFromRuntime(status?.status)');
    // 失败可重试
    expect(src).toContain('重试启动');
    expect(src).toContain('handleRetryAutoStart');
  });
});

describe('plan 098 G5 — 老板页 IM 徽标必须能打开 IM 设置', () => {
  it('main-stage：ImStatusBar 是按钮，并挂 CharacterSettingsModal（IM Tab）', () => {
    const file = join(COMPONENTS, 'main-stage.tsx');
    const src = readStripped(file);
    expect(src).toContain('onOpenIm');
    expect(src).toContain('onClick={() => onOpenIm(employee.id, channel.type)}');
    expect(src).toContain('initialTab="im"');
    expect(src).toContain('initialImPlatform={imSettingsTarget.platform}');
  });

  it('CharacterSettingsModal：支持 initialTab / initialImPlatform，并把扫码落库接上', () => {
    const file = join(COMPONENTS, 'CharacterSettingsModal.tsx');
    const src = readStripped(file);
    expect(src).toContain('initialTab');
    expect(src).toContain('initialImPlatform');
    expect(src).toContain('onPersistChannels={persistChannelsOnly}');
  });
});
