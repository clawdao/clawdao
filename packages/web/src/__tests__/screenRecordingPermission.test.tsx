/**
 * 屏幕录制权限（macOS TCC）—— **行为级**守卫。
 *
 * ── 这条守卫守的是哪段事故（2026-11-03 真机，plan 088）────────────────────
 *   用户用 OpenScreen 做短片制作时提示条反复出现，**反复授权也不成功、
 *   重启客户端多次也没用**。
 *
 *   ⭐ 真机 tccd 取证结论：屏幕录制授权绑定在**代码签名**上 ——
 *   系统里那条记录是 Developer ID 版本写的，日常跑的却是 ad-hoc 构建
 *   ⇒ 代码需求永远匹配不上；且 macOS 15+ 的屏幕录制**不允许应用主动弹窗**
 *   ⇒ 「申请授权」必然没有反应。上一版 UI 让人反复点那个按钮 = 死循环。
 *
 *   ⭐ 真正被钉住的不变量（不是「某行代码长这样」）：
 *   ① **探测绝不弹窗** —— 挂载 / 聚焦复探只允许调 `screen_recording_permission`
 *      （Rust 侧走 `CGPreflightScreenCaptureAccess`，**不**弹窗）；
 *   ② **申请只由用户点击触发** —— 任何自动路径调 `request_screen_recording`
 *      都是回归；
 *   ③ **ad-hoc 构建不给「申请授权」** —— 给了也是空操作，必须改给
 *      「重置授权」（tccutil reset）+ 签名不匹配的说明；
 *   ④ **重置是破坏性操作** ⇒ 必须二次确认，且**确认前不许调用**；
 *   ⑤ 文案里**不许**再出现「授权一次长期有效 / 无需重启」这套**假话**。
 *
 *   ⚠️ 另有两条**结构**不变量：
 *   ⑥ `request_screen_recording` / `reset_screen_recording_permission`
 *      在整个 web 侧**只有一个调用点**（service 里那一个）；
 *   ⑦ service 对失败**安静降级**（返回 null，不抛异常）。
 *
 * ── 判据纪律 ────────────────────────────────────────────────────────────
 *   源码级断言一律走仓内**唯一实现** `test-utils/stripSourceComments`
 *   （不剥注释就会匹配到文档里的示例文本 ⇒ 守卫恒绿 ⇒ 变异直接漏过；
 *   本仓已在同坑踩过三次）。
 *
 * @module __tests__/screenRecordingPermission
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('react-i18next', () => ({
  // `t` 直接回显 key ⇒ 断言可以只认 key，不必把中文文案抄进测试里。
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { invoke } from '../services/tauri';
import {
  getScreenRecordingPermission,
  isUnsignedBuild,
  needsScreenRecordingPermission,
  openScreenRecordingSettings,
  requestScreenRecordingPermission,
  resetScreenRecordingPermission,
  type ScreenRecordingPermission,
} from '../services/screenRecording';
import ScreenRecordingNoticeHost from '../components/common/ScreenRecordingNoticeHost';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const invokeMock = vi.mocked(invoke);

/** Developer ID 签名（正常发布形态）。 */
const SIGNED = { signed: true, teamId: 'ZP974V22XW', identifier: 'net.clawdao' };
/** ad-hoc 构建（本机 `yarn build:mac:*` 没带证书时的形态）。 */
const ADHOC = { signed: false, teamId: null, identifier: 'clawdao-a416935609d4f10c' };

const GRANTED: ScreenRecordingPermission = { status: 'granted', detail: '已授权', signing: SIGNED };
const NOT_GRANTED: ScreenRecordingPermission = {
  status: 'notGranted',
  detail: '未授权',
  signing: SIGNED,
};
const NOT_GRANTED_ADHOC: ScreenRecordingPermission = {
  status: 'notGranted',
  detail: '签名不匹配',
  signing: ADHOC,
};
const UNSUPPORTED: ScreenRecordingPermission = {
  status: 'unsupported',
  detail: '不适用',
  signing: ADHOC,
};

/** 按命令名分派 mock 返回值；未登记的命令一律抛错（这样「多调了一个命令」会被抓到）。 */
function mockByCommand(map: Record<string, unknown>): void {
  invokeMock.mockImplementation((async (cmd: string) => {
    if (!(cmd in map)) throw new Error(`unexpected command: ${cmd}`);
    return map[cmd];
  }) as unknown as typeof invoke);
}

beforeEach(() => {
  invokeMock.mockReset();
  cleanup();
});

describe('services/screenRecording —— 安静降级', () => {
  it('命令失败时返回 null 而不是把异常抛给 UI', async () => {
    invokeMock.mockRejectedValue(new Error('command not found'));
    await expect(getScreenRecordingPermission()).resolves.toBeNull();
    await expect(requestScreenRecordingPermission()).resolves.toBeNull();
    await expect(resetScreenRecordingPermission()).resolves.toBeNull();
    await expect(openScreenRecordingSettings()).resolves.toBe(false);
  });

  it('只有 notGranted 才算「需要权限」—— granted / unsupported / null 都不算', () => {
    expect(needsScreenRecordingPermission(NOT_GRANTED)).toBe(true);
    expect(needsScreenRecordingPermission(GRANTED)).toBe(false);
    expect(needsScreenRecordingPermission(UNSUPPORTED)).toBe(false);
    expect(needsScreenRecordingPermission(null)).toBe(false);
  });

  it('isUnsignedBuild：signing 缺失时**不能**当成未签名（「不知道」≠「ad-hoc」）', () => {
    expect(isUnsignedBuild(NOT_GRANTED_ADHOC)).toBe(true);
    expect(isUnsignedBuild(NOT_GRANTED)).toBe(false);
    // 旧版后端不返回 signing ⇒ 不许误判。
    expect(isUnsignedBuild({ status: 'notGranted', detail: '?' })).toBe(false);
    expect(isUnsignedBuild(null)).toBe(false);
  });
});

describe('ScreenRecordingNoticeHost —— 探测绝不弹窗', () => {
  it('挂载时只探测，不申请（申请必须由用户点按钮触发）', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED });
    render(<ScreenRecordingNoticeHost />);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('screen_recording_permission');
    });
    // ⭐ 核心断言：整个挂载过程**没有**申请过。
    const requested = invokeMock.mock.calls.filter((c) => c[0] === 'request_screen_recording');
    expect(requested).toHaveLength(0);
  });

  it('窗口重新获得焦点时复探一次（用户在系统设置里授权完要能自动收敛）', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED });
    render(<ScreenRecordingNoticeHost />);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => {
      const probes = invokeMock.mock.calls.filter((c) => c[0] === 'screen_recording_permission');
      expect(probes.length).toBe(2);
    });
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'request_screen_recording')).toHaveLength(0);
  });
});

describe('ScreenRecordingNoticeHost —— 呈现与出口', () => {
  it('未授权时渲染提示条；已授权 / 不适用 / 命令不可用时**什么都不渲染**', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.noticeTitle')).toBeInTheDocument();
    });

    cleanup();
    invokeMock.mockReset();

    mockByCommand({ screen_recording_permission: GRANTED });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalled();
    });
    expect(screen.queryByText('screenRecording.noticeTitle')).toBeNull();

    cleanup();
    invokeMock.mockReset();

    mockByCommand({ screen_recording_permission: UNSUPPORTED });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalled();
    });
    expect(screen.queryByText('screenRecording.noticeTitle')).toBeNull();

    cleanup();
    invokeMock.mockReset();

    invokeMock.mockRejectedValue(new Error('not available'));
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalled();
    });
    expect(screen.queryByText('screenRecording.noticeTitle')).toBeNull();
  });

  it('已签名：点「申请授权」才调 request；点「打开系统设置」调 open', async () => {
    mockByCommand({
      screen_recording_permission: NOT_GRANTED,
      request_screen_recording: NOT_GRANTED,
      open_screen_recording_settings: undefined,
    });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.noticeTitle')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('screenRecording.requestPermission'));
    await waitFor(() => {
      expect(invokeMock.mock.calls.filter((c) => c[0] === 'request_screen_recording').length).toBe(1);
    });

    fireEvent.click(screen.getByText('screenRecording.openSettings'));
    await waitFor(() => {
      expect(
        invokeMock.mock.calls.filter((c) => c[0] === 'open_screen_recording_settings').length,
      ).toBe(1);
    });
  });

  it('已签名但系统没弹窗 ⇒ 必须补一句「为什么没反应」，而不是让用户反复点', async () => {
    mockByCommand({
      screen_recording_permission: NOT_GRANTED,
      request_screen_recording: NOT_GRANTED,
    });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.requestPermission')).toBeInTheDocument();
    });
    // 一开始不显示（还没试过）。
    expect(screen.queryByText('screenRecording.requestNoPromptHint')).toBeNull();

    fireEvent.click(screen.getByText('screenRecording.requestPermission'));
    await waitFor(() => {
      expect(screen.getByText('screenRecording.requestNoPromptHint')).toBeInTheDocument();
    });
  });

  it('ad-hoc 构建：**没有**「申请授权」，改给「重置授权」+ 签名不匹配说明', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED_ADHOC });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.noticeTitle')).toBeInTheDocument();
    });

    // ⭐ 核心：空操作的按钮必须**不存在**（它正是上一版死循环的来源）。
    expect(screen.queryByText('screenRecording.requestPermission')).toBeNull();
    expect(screen.getByText('screenRecording.resetPermission')).toBeInTheDocument();
    // 文案必须是「签名不匹配」那一句，而不是「去勾选」。
    expect(screen.getByText('screenRecording.noticeBodyUnsigned')).toBeInTheDocument();
  });

  it('重置是破坏性操作：先二次确认，**确认前不许**调用；确认后返回的新状态必须生效', async () => {
    mockByCommand({
      screen_recording_permission: NOT_GRANTED_ADHOC,
      // 重置成功后（用户随后在系统设置里用 + 添加）状态会变成已授权。
      reset_screen_recording_permission: GRANTED,
    });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.resetPermission')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('screenRecording.resetPermission'));
    // 走到确认面板，但**还没**调用。
    await waitFor(() => {
      expect(screen.getByText('screenRecording.resetExplain')).toBeInTheDocument();
    });
    expect(
      invokeMock.mock.calls.filter((c) => c[0] === 'reset_screen_recording_permission'),
    ).toHaveLength(0);

    fireEvent.click(screen.getByText('screenRecording.resetConfirm'));
    await waitFor(() => {
      expect(
        invokeMock.mock.calls.filter((c) => c[0] === 'reset_screen_recording_permission'),
      ).toHaveLength(1);
    });
    // 命令返回的新状态必须被采用（否则重置完界面还停在「未授权 + 重置」）。
    await waitFor(() => {
      expect(screen.queryByText('screenRecording.noticeTitle')).toBeNull();
    });
  });

  it('取消重置 ⇒ 回到按钮态，且一次都没调用 reset', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED_ADHOC });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.resetPermission')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('screenRecording.resetPermission'));
    await waitFor(() => {
      expect(screen.getByText('screenRecording.cancel')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('screenRecording.cancel'));
    await waitFor(() => {
      expect(screen.getByText('screenRecording.resetPermission')).toBeInTheDocument();
    });
    expect(
      invokeMock.mock.calls.filter((c) => c[0] === 'reset_screen_recording_permission'),
    ).toHaveLength(0);
  });

  it('点关闭后提示条消失', async () => {
    mockByCommand({ screen_recording_permission: NOT_GRANTED });
    render(<ScreenRecordingNoticeHost />);
    await waitFor(() => {
      expect(screen.getByText('screenRecording.noticeTitle')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('screenRecording.dismiss'));
    await waitFor(() => {
      expect(screen.queryByText('screenRecording.noticeTitle')).toBeNull();
    });
  });
});

describe('文案守护 —— 不许再写「无需重启」这套假话', () => {
  const locales = ['zh-CN', 'en-US'] as const;

  for (const locale of locales) {
    it(`${locale}：screenRecording.* 里不许出现「无需重启 / no restart needed」`, () => {
      const file = join(__dirname, '..', 'i18n', 'locales', `${locale}.json`);
      const data = JSON.parse(readFileSync(file, 'utf8')) as {
        screenRecording: Record<string, string>;
      };
      // ⭐ 2026-11-03 真机事故的教训：那句话让用户以为「点一下就好了」，
      //   而 macOS 实际上要求**退出并重新打开应用**，且 15+ 不再弹窗。
      for (const value of Object.values(data.screenRecording)) {
        expect(value).not.toMatch(/无需重启|no restart needed/i);
      }
      // 反向断言：必须存在「要重启」的那句说明（否则把文案删光也能过）。
      expect(JSON.stringify(data.screenRecording)).toMatch(/退出并重新打开|quit and reopen/i);
    });
  }
});

describe('结构不变量 —— 申请 / 重置只有一个调用点', () => {
  it('两条命令在生产代码里只出现在 services/screenRecording', () => {
    const srcRoot = join(__dirname, '..');
    const servicePath = join(srcRoot, 'services', 'screenRecording.ts');

    // 服务自己那两处是**预期内**的 ⇒ 先确认它们确实有（否则守卫会因重构而恒绿）。
    const serviceSrc = stripSourceComments(readFileSync(servicePath, 'utf8'));
    expect(serviceSrc.includes('request_screen_recording')).toBe(true);
    expect(serviceSrc.includes('reset_screen_recording_permission')).toBe(true);

    // 允许出现的两处（都是**声明**而非调用点）：
    //   · service —— 唯一的调用点；
    //   · gatewayCommands.ts —— 自动生成的命令**清单**（只登记名字，不会调它）。
    const allowed = new Set([servicePath, join(srcRoot, 'services', 'gatewayCommands.ts')]);
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name === '__tests__' || name === 'node_modules') continue;
          walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
        if (allowed.has(full)) continue;
        const stripped = stripSourceComments(readFileSync(full, 'utf8'));
        if (
          stripped.includes('request_screen_recording') ||
          stripped.includes('reset_screen_recording_permission')
        ) {
          offenders.push(full);
        }
      }
    };
    walk(srcRoot);

    expect(offenders).toEqual([]);
  });
});
