/**
 * file-policy 沙箱注入回归 —— 用户报的 bug：
 * `触发词手册.md 不在允许写入的路径列表中`（沙箱内写文件被拒）。
 *
 * 两层原因：渲染进程拿不到 HOME（`~/...` 模式全成死规则）+ 沙箱根从没
 * 被注入 allowedPaths。本测试钉住：当前应用目录下**一切可写**，
 * 系统目录仍然 forbidden（沙箱不等于放行一切）。
 */
import { describe, it, expect } from 'vitest';
import { FileWritePolicy, withSandboxRoot } from '../file-policy';
import { DEFAULT_FILE_POLICY } from '../default-policies';

const HOME = '/Users/devuser';
const APP = '/Users/devuser/Documents/projects/Agents/选题智能体';

function policyFor(mode: 'review' | 'restricted', sandboxRoot?: string) {
  return new FileWritePolicy(withSandboxRoot(DEFAULT_FILE_POLICY[mode], sandboxRoot), HOME);
}

describe('withSandboxRoot', () => {
  it('把沙箱根下的一切加入 allowedPaths（不需要 HOME 展开）', () => {
    const p = policyFor('review', APP);
    expect(p.check(`${APP}/触发词手册.md`).allowed).toBe(true);
    expect(p.check(`${APP}/outputs/scan-report.json`).allowed).toBe(true);
    expect(p.check(`${APP}/deep/nested/file.txt`).allowed).toBe(true);
  });

  it('restricted 模式同样生效（沙箱内 = 完整权限）', () => {
    const p = policyFor('restricted', APP);
    expect(p.check(`${APP}/out/a.md`).allowed).toBe(true);
      });

  it('沙箱之外仍然默认拒绝 / forbidden（沙箱 ≠ 放行一切）', () => {
    const p = policyFor('review', APP);
    expect(p.check('/Users/devuser/其它目录/x.md').allowed).toBe(false);
    // forbidden 优先级最高：即使落在…（沙箱外的系统目录）
    expect(p.check('/etc/hosts').allowed).toBe(false);
    expect(p.check('/Users/devuser/.ssh/config').allowed).toBe(false);
  });

  it('沙箱内的 .ssh 仍被 forbidden（沙箱不覆盖系统级禁区）', () => {
    const p = policyFor('review', '/Users/devuser/proj');
    const check = p.check('/Users/devuser/proj/.ssh/config');
    expect(check.allowed).toBe(false);
  });

  it('~ 模式在拿到真实 home 时生效（修渲染进程 HOME 缺失）', () => {
    const p = policyFor('review');
    expect(p.check('/Users/devuser/Documents/notes.md').allowed).toBe(true);
  });

  it('未给沙箱根时行为与旧版一致（不加规则）', () => {
    const base = DEFAULT_FILE_POLICY.review;
    expect(withSandboxRoot(base, undefined)).toBe(base);
    expect(withSandboxRoot(base, '')).toBe(base);
  });
});
