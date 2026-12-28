/**
 * services/__tests__/installApproval.test.ts — v1.0.33 / fix-09
 *
 * 钉住「只有用户确认过的那次安装才允许执行」这条闸门。
 *
 * ⚠️ 这条闸门是本次改动的安全底座：安装动作由 **AI 员工**触发，
 *   员工的入参不可信 —— 如果 URL / 目标目录都由 LLM 自己挑，
 *   就等于给了它一个任意下载 + 任意写文件的口子。
 */
import { describe, it, expect, beforeEach } from 'vitest';

import {
  approveInstall,
  isApprovedInstall,
  clearApprovedInstalls,
  approvedInstallCount,
  normalizeInstallUrl,
  normalizeInstallDir,
} from '../marketplace/installApproval';

beforeEach(() => {
  clearApprovedInstalls();
});

describe('normalizeInstallUrl', () => {
  it('去空白 / 去末尾斜杠 / 去 .git / 转小写', () => {
    expect(normalizeInstallUrl('  https://gitee.com/o/r  ')).toBe('https://gitee.com/o/r');
    expect(normalizeInstallUrl('https://gitee.com/o/r/')).toBe('https://gitee.com/o/r');
    expect(normalizeInstallUrl('https://gitee.com/o/r.git')).toBe('https://gitee.com/o/r');
    expect(normalizeInstallUrl('HTTPS://GITEE.COM/O/R')).toBe('https://gitee.com/o/r');
  });
});

describe('normalizeInstallDir', () => {
  it('统一分隔符 / 去末尾分隔符 / 转小写（Windows 路径大小写不敏感）', () => {
    expect(normalizeInstallDir('C:\\Users\\YanXing\\ClawDao\\projects')).toBe(
      'c:/users/yanxing/clawdao/projects',
    );
    expect(normalizeInstallDir('/home/me/app/')).toBe('/home/me/app');
  });
});

describe('安装授权闸门', () => {
  it('① 用户确认过的那次 ⇒ 放行', () => {
    approveInstall('https://gitee.com/o/r', 'C:\\Users\\me\\ClawDao\\projects\\r');
    expect(isApprovedInstall('https://gitee.com/o/r', 'C:\\Users\\me\\ClawDao\\projects\\r')).toBe(true);
  });

  it('② ⭐ 换一个目录 ⇒ 拒绝（LLM 不能自己挑目录）', () => {
    approveInstall('https://gitee.com/o/r', 'C:\\Users\\me\\ClawDao\\projects\\r');
    expect(isApprovedInstall('https://gitee.com/o/r', 'C:\\Windows\\System32\\r')).toBe(false);
  });

  it('③ ⭐ 换一个 URL ⇒ 拒绝（LLM 不能自己挑地址）', () => {
    approveInstall('https://gitee.com/o/r', 'C:\\Users\\me\\app');
    expect(isApprovedInstall('https://evil.example.com/x', 'C:\\Users\\me\\app')).toBe(false);
  });

  it('④ ⭐ 没登记过 ⇒ 拒绝', () => {
    expect(isApprovedInstall('https://gitee.com/o/r', 'C:\\Users\\me\\app')).toBe(false);
  });

  it('⑤ 后缀 / 斜杠 / 大小写差异不算「换一个」（同一个仓库、同一目录）', () => {
    approveInstall('https://gitee.com/o/r', 'C:\\Users\\me\\ClawDao\\projects\\r');
    expect(isApprovedInstall('https://gitee.com/o/r.git', 'c:/users/me/clawdao/projects/r/')).toBe(true);
  });

  it('⑥ 登记条数可观测（便于排查）', () => {
    expect(approvedInstallCount()).toBe(0);
    approveInstall('https://gitee.com/o/r', '/tmp/r');
    expect(approvedInstallCount()).toBe(1);
  });
});
