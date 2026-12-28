/**
 * path-guard 单元测试 —— 安全审计 2026-12-07。
 * 与 Rust `core/security/path_guard.rs` 的测试场景一一对应（判据同源）。
 */

import { describe, expect, it } from 'vitest';
import { join } from 'path';

import { guardUserHomePath } from '../path-guard';
import { getHomeDirectory } from '../../paths';

const home = getHomeDirectory();

describe('guardUserHomePath', () => {
  it('rejects empty / relative / null-byte paths', () => {
    expect(() => guardUserHomePath('')).toThrow(/non-empty/);
    expect(() => guardUserHomePath('relative/path')).toThrow(/absolute/);
    expect(() => guardUserHomePath(`${home}/x\0y`)).toThrow(/null byte/);
  });

  it('rejects outside-home paths', () => {
    expect(() => guardUserHomePath('/etc/passwd')).toThrow(/outside home/);
    expect(() => guardUserHomePath('/tmp/clawdao-audit-test')).toThrow(/outside home/);
  });

  it('rejects sensitive dirs under home', () => {
    expect(() => guardUserHomePath(join(home, '.ssh', 'id_rsa'))).toThrow(/blocked sensitive/);
    expect(() => guardUserHomePath(join(home, '.aws', 'credentials'))).toThrow(/blocked sensitive/);
    expect(() => guardUserHomePath(join(home, '.gnupg'))).toThrow(/blocked sensitive/);
    // 两段式：GitHub CLI 凭据目录（Windows 分隔符 \ 也必须命中）
    expect(() => guardUserHomePath(join(home, '.config', 'gh', 'hosts.yml'))).toThrow(/blocked sensitive/);
  });

  it('rejects dotdot escape (lexical normalize before check)', () => {
    // `.clawdao/../.ssh/evil` 归一化后落在 `$HOME/.ssh/evil` ⇒ 黑名单命中。
    const escape = join(home, '.clawdao', '..', '.ssh', 'evil');
    expect(() => guardUserHomePath(escape)).toThrow(/blocked sensitive/);
    // 多退一级逃出 home ⇒ 由 home 边界拒绝（两种都 fail-closed）。
    const escape2 = join(home, '.clawdao', '..', '..', '.ssh', 'evil');
    expect(() => guardUserHomePath(escape2)).toThrow(/outside home/);
  });

  it('allows a nonexistent child under home', () => {
    const p = join(home, 'ClawDao', 'audit-nonexistent-child', 'x.txt');
    expect(guardUserHomePath(p)).toBe(p);
  });
});
