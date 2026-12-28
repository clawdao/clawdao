/**
 * services/bus/__tests__/installAppBridge.test.ts — v1.0.33 / fix-09 + fix-46
 *
 * 钉住桌面端桥接的**授权分治**（fix-46）：
 *
 *   | 这次安装是谁发起的        | 目录     | 结果                          |
 *   |--------------------------|----------|-------------------------------|
 *   | 应用市场 / 应用页（已批准）| 任意     | **直接执行**（用户自己挑的）  |
 *   | AI 自发 + 目录越界        | 越界     | **拒绝**（连弹窗都不弹）      |
 *   | AI 自发 + 目录合法 + 拒绝 | 合法     | 拒绝                          |
 *   | AI 自发 + 目录合法 + 批准 | 合法     | 执行 + **登记**（之后免弹窗） |
 *   | AI 自发 + 🔓 始终授权     | 合法     | 执行（免弹窗）                |
 *
 * ⭐ 核心不变量：**AI 自发时，不能在不惊动用户的情况下写磁盘**；
 *   而**用户批准过**的安装（无论目录在哪）都必须能装成。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async () => ({ ok: true, path: '/tmp/app', method: 'archive' })));
const fetchWithAuth = vi.hoisted(() => vi.fn(async () => ({ ok: true, status: 200 })));
const roots = vi.hoisted(() => ({ list: [] as string[] }));
const requestInstallApproval = vi.hoisted(() =>
  vi.fn(async () => ({ approved: true as boolean, reason: undefined as string | undefined })),
);

vi.mock('../../tauri', () => ({ invoke }));
vi.mock('../../http/gatewayService', () => ({ fetchWithAuth }));
// ⭐ 只替换「根从哪来」，**路径判定逻辑用真的**（保真度）。
vi.mock('../../marketplace/installTargetPolicy', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../marketplace/installTargetPolicy')>();
  return { ...actual, managedInstallRoots: async () => roots.list };
});
vi.mock('../../security/requestInstallApproval', () => ({ requestInstallApproval }));

import {
  handleInstallAppRequest,
  handleInstallAppRequestEvent,
} from '../installAppBridge';
import { approveInstall, clearApprovedInstalls } from '../../marketplace/installApproval';

const URL = 'https://gitee.com/clawdao/clawdao-limschain-mcp';
/** 已被用户批准过的安装用的目录（Windows 写法，验证「用户挑的目录不受策略约束」）。 */
const DIR = 'C:\\Users\\yanxing\\ClawDao\\projects\\app';
/** 受管根里的目录（AI 自发时可用）。 */
const SKILL_DIR = '/home/me/.clawdao/skills/html-ppt-skill';

beforeEach(() => {
  invoke.mockClear();
  fetchWithAuth.mockClear();
  requestInstallApproval.mockClear();
  clearApprovedInstalls();
  roots.list = ['/home/me/.clawdao/skills', '/home/me/ClawDao/projects'];
  requestInstallApproval.mockResolvedValue({ approved: true, reason: undefined });
  invoke.mockResolvedValue({ ok: true, path: '/tmp/app', method: 'archive' });
  fetchWithAuth.mockResolvedValue({ ok: true, status: 200 } as any);
});

/** 取最后一次回填给 sidecar 的 result。 */
function lastSubmitted(): any {
  const calls = fetchWithAuth.mock.calls;
  const body = calls[calls.length - 1]?.[1]?.body;
  return body ? JSON.parse(body).result : undefined;
}

/** 只数「真的去装」的调用（目录解析也算 invoke ⇒ 这里按命令名过滤）。 */
function installCalls(): unknown[][] {
  return invoke.mock.calls.filter((c) => c[0] === 'install_remote_app');
}

describe('installAppBridge —— 已批准（应用市场 / 应用页）', () => {
  it('① ⭐⭐ 已授权 ⇒ 调 install_remote_app 并回填成功', async () => {
    approveInstall(URL, DIR);
    await handleInstallAppRequest({ callId: 'c1', url: URL, targetDir: DIR });
    expect(installCalls()).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith('install_remote_app', {
      args: { url: URL, targetDir: DIR },
    });
    const res = lastSubmitted();
    expect(res.ok).toBe(true);
    expect(res.path).toBe('/tmp/app');
    expect(res.method).toBe('archive');
  });

  it('② ⭐⭐⭐ 用户批准过的目录**不受路径策略约束**（他自己挑的，不能拦）', async () => {
    // 这个目录**不在**任何受管根里（连 /tmp 都不是）
    approveInstall(URL, '/tmp/somewhere/else');
    await handleInstallAppRequest({ callId: 'c1b', url: URL, targetDir: '/tmp/somewhere/else' });
    expect(installCalls()).toHaveLength(1);
    expect(requestInstallApproval).not.toHaveBeenCalled();
    expect(lastSubmitted().ok).toBe(true);
  });

  it('③ ⭐ Rust 失败 ⇒ 回填人话错误 + 手动下载链接', async () => {
    approveInstall(URL, DIR);
    invoke.mockResolvedValue({
      ok: false,
      errorCode: 'INSTALL_FAILED',
      errorMessage: '未检测到 Git，且自动下载源码包失败。',
      manualDownloadUrl: 'https://gitee.com/clawdao/clawdao-limschain-mcp',
    });
    await handleInstallAppRequest({ callId: 'c2', url: URL, targetDir: DIR });
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('未检测到 Git');
    expect(res.error).toContain('https://gitee.com/clawdao/clawdao-limschain-mcp');
    expect(res.manualDownloadUrl).toContain('gitee.com');
  });

  it('④ ⭐ 落地目录用「登记时」那个（LLM 改了写法也必须落到用户确认的地方）', async () => {
    approveInstall(URL, DIR);
    await handleInstallAppRequest({
      callId: 'c3',
      url: URL,
      targetDir: 'c:/users/yanxing/clawdao/projects/app/',
    });
    expect(invoke).toHaveBeenCalledWith('install_remote_app', {
      args: { url: URL, targetDir: DIR },
    });
  });
});

describe('installAppBridge —— AI 自发（fix-46 的新增能力）', () => {
  it('⑤ ⭐⭐⭐ 目录越界 ⇒ 直接拒绝，**不调 Rust、不弹窗**', async () => {
    await handleInstallAppRequest({
      callId: 'c4',
      url: URL,
      targetDir: '/etc/whatever',
    });
    expect(installCalls()).toHaveLength(0);
    expect(requestInstallApproval).not.toHaveBeenCalled();
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('TARGET_NOT_ALLOWED');
    // ⭐ 必须告诉模型「该装哪」⇒ 否则它只会换个目录再试（烧 token）
    expect(res.error).toContain('/home/me/.clawdao/skills');
  });

  it('⑥ ⭐⭐⭐ 用户拒绝 ⇒ 拒绝，不调 Rust', async () => {
    requestInstallApproval.mockResolvedValue({ approved: false, reason: 'user_denied' });
    await handleInstallAppRequest({ callId: 'c5', url: URL, targetDir: SKILL_DIR });
    expect(installCalls()).toHaveLength(0);
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('NOT_APPROVED');
    expect(res.error).toContain('本次允许');
  });

  it('⑦ ⭐⭐⭐ 用户批准 ⇒ 装成 + **登记进登记表**（同一 (url,目录) 第二次免弹窗）', async () => {
    await handleInstallAppRequest({ callId: 'c6', url: URL, targetDir: SKILL_DIR });
    expect(requestInstallApproval).toHaveBeenCalledTimes(1);
    expect(requestInstallApproval).toHaveBeenCalledWith(
      expect.objectContaining({ url: URL, targetDir: SKILL_DIR }),
    );
    expect(installCalls()).toHaveLength(1);
    expect(lastSubmitted().ok).toBe(true);

    // ⭐ 第二次同样的安装 ⇒ 已经登记过了 ⇒ 不再弹窗
    await handleInstallAppRequest({ callId: 'c6b', url: URL, targetDir: SKILL_DIR });
    expect(requestInstallApproval).toHaveBeenCalledTimes(1);
    expect(installCalls()).toHaveLength(2);
  });

  it('⑧ ⭐⭐⭐ 🔓 始终授权 ⇒ 免弹窗，直接装（与 bash/write 同一套语义）', async () => {
    await handleInstallAppRequest({
      callId: 'c7',
      url: URL,
      targetDir: SKILL_DIR,
      alwaysApprove: true,
    });
    expect(requestInstallApproval).not.toHaveBeenCalled();
    expect(installCalls()).toHaveLength(1);
    expect(lastSubmitted().ok).toBe(true);
  });

  it('⑨ ⭐ 路径越界时**即使** 🔓 开着也拒绝（授权开关不放宽路径边界）', async () => {
    await handleInstallAppRequest({
      callId: 'c8',
      url: URL,
      targetDir: '/etc/whatever',
      alwaysApprove: true,
    });
    expect(installCalls()).toHaveLength(0);
    expect(lastSubmitted().errorCode).toBe('TARGET_NOT_ALLOWED');
  });
});

describe('installAppBridge —— bus 分发', () => {
  it('⑩ ⭐ 同一个 callId 只处理一次（bus 可能重放）', async () => {
    approveInstall(URL, DIR);
    handleInstallAppRequestEvent({ callId: 'c9', url: URL, targetDir: DIR });
    handleInstallAppRequestEvent({ callId: 'c9', url: URL, targetDir: DIR });
    await new Promise((r) => setTimeout(r, 10));
    expect(installCalls()).toHaveLength(1);
  });

  it('⑪ 载荷不合法 ⇒ 静默丢弃（不调 Rust、不回填）', async () => {
    handleInstallAppRequestEvent({ callId: 'c10' });
    await new Promise((r) => setTimeout(r, 10));
    expect(installCalls()).toHaveLength(0);
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});
