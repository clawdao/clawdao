/**
 * v1.0.26 — 策略引擎测试（plan 32 Stage B B-5）。
 */
import { describe, expect, it } from 'vitest';
import { CommandPolicy, matchesPattern } from '../command-policy';
import { FileWritePolicy, matchGlob, normalizePath } from '../file-policy';
import { NetworkPolicy } from '../network-policy';
import { DEFAULT_FILE_POLICY, DEFAULT_POLICIES } from '../default-policies';

const HOME = '/Users/tester';

// ── matchesPattern ──────────────────────────────────────────────────

describe('matchesPattern', () => {
  it('子串匹配（无通配符）', () => {
    expect(matchesPattern('rm -rf /tmp/x', 'rm -rf')).toBe(true);
    expect(matchesPattern('ls -la', 'rm -rf')).toBe(false);
  });

  it('尾部 * 前缀匹配', () => {
    expect(matchesPattern('sudo apt install', 'sudo *')).toBe(true);
    expect(matchesPattern('su root', 'sudo *')).toBe(false);
  });

  it('中段通配符', () => {
    expect(matchesPattern('git push origin main --force', 'git push * --force')).toBe(true);
    expect(matchesPattern('git push origin main', 'git push * --force')).toBe(false);
  });

  it('空 pattern 不命中', () => {
    expect(matchesPattern('anything', '')).toBe(false);
  });
});

// ── CommandPolicy ───────────────────────────────────────────────────

describe('CommandPolicy（默认规则）', () => {
  const review = new CommandPolicy(DEFAULT_POLICIES.review);
  const restricted = new CommandPolicy(DEFAULT_POLICIES.restricted);
  const trusted = new CommandPolicy(DEFAULT_POLICIES.trusted);

  it('安全命令直接放行', () => {
    expect(review.evaluate('ls -la').decision).toBe('allow');
    expect(review.evaluate('git status').decision).toBe('allow');
    expect(review.evaluate('cat README.md').decision).toBe('allow');
  });

  it('危险命令 review 档 prompt', () => {
    expect(review.evaluate('rm -rf /tmp/build').decision).toBe('prompt');
    expect(review.evaluate('sudo systemctl restart x').decision).toBe('prompt');
    expect(review.evaluate('dd if=/dev/zero of=/dev/sda').decision).toBe('prompt');
    expect(review.evaluate('git push origin main --force').decision).toBe('prompt');
  });

  it('restricted 档 forbidden 覆盖 prompt（最严格优先）', () => {
    expect(restricted.evaluate('sudo apt update').decision).toBe('forbidden');
    expect(restricted.evaluate('dd if=a of=b').decision).toBe('forbidden');
    expect(restricted.evaluate('rm -rf /').decision).toBe('forbidden');
    // rm -rf 非根目录在 restricted 仍只是 prompt（review 规则）
    expect(restricted.evaluate('rm -rf ./dist').decision).toBe('prompt');
  });

  it('trusted 档全放行', () => {
    expect(trusted.evaluate('rm -rf /').decision).toBe('allow');
  });

  it('justification 汇总命中规则', () => {
    const verdict = review.evaluate('sudo rm -rf /var');
    expect(verdict.matchedRules.length).toBeGreaterThanOrEqual(2);
    expect(verdict.justification).toContain('提权');
    expect(verdict.justification).toContain('批量删除');
  });

  it('disabled 规则不命中', () => {
    const policy = new CommandPolicy([
      { ...DEFAULT_POLICIES.review[0], enabled: false },
    ]);
    expect(policy.evaluate('rm -rf /tmp/x').decision).toBe('allow');
  });
});

// ── matchGlob / normalizePath ───────────────────────────────────────

describe('matchGlob', () => {
  it('** 跨目录', () => {
    expect(matchGlob('/a/b/.ssh/config', '**/.ssh/**')).toBe(true);
    expect(matchGlob('/home/u/.ssh/id_rsa', '**/.ssh/**')).toBe(true);
    expect(matchGlob('/a/b/c.txt', '**/.ssh/**')).toBe(false);
  });

  it('* 不跨目录', () => {
    expect(matchGlob('/app/x.env', '**/*.env*')).toBe(true);
    expect(matchGlob('/app/deep/.env.local', '**/.env*')).toBe(true);
    expect(matchGlob('/app/deep/readme.md', '**/*.env*')).toBe(false);
  });

  it('~ 展开', () => {
    expect(matchGlob('~/Documents/a.md', '~/Documents/**', HOME)).toBe(true);
    expect(matchGlob(`${HOME}/Documents/a.md`, '~/Documents/**', HOME)).toBe(true);
    expect(matchGlob('/etc/hosts', '~/Documents/**', HOME)).toBe(false);
  });

  it('normalizePath 统一分隔符', () => {
    expect(normalizePath('C:\\Users\\x\\a.txt')).toBe('C:/Users/x/a.txt');
    expect(normalizePath('/a/b/')).toBe('/a/b');
  });
});

// ── FileWritePolicy ─────────────────────────────────────────────────

describe('FileWritePolicy（三档）', () => {
  const review = new FileWritePolicy(DEFAULT_FILE_POLICY.review, HOME);
  const restricted = new FileWritePolicy(DEFAULT_FILE_POLICY.restricted, HOME);
  const trusted = new FileWritePolicy(DEFAULT_FILE_POLICY.trusted, HOME);

  it('forbidden 优先：~/.ssh 与 /etc 直拒', () => {
    expect(review.check('~/.ssh/config').allowed).toBe(false);
    expect(review.check('/etc/hosts').allowed).toBe(false);
    expect(review.check('/usr/bin/x').allowed).toBe(false);
  });

  it('review 档：workspace / Documents / .clawdao 放行', () => {
    expect(review.check('/repo/workspace/out.txt').allowed).toBe(true);
    expect(review.check('~/Documents/note.md').allowed).toBe(true);
    expect(review.check('~/.clawdao/skills/x.md').allowed).toBe(true);
  });

  it('review 档：.env / 密钥文件需审批', () => {
    const env = review.check('/repo/workspace/prod.env');
    expect(env.allowed).toBe(true);
    expect(env.needsApproval).toBe(true);
    const key = review.check('~/Documents/api-key.txt');
    expect(key.needsApproval).toBe(true);
  });

  it('未匹配路径默认拒绝', () => {
    expect(review.check('/var/log/x').allowed).toBe(false);
  });

  it('restricted 档：仅 workspace / .clawdao', () => {
    expect(restricted.check('/repo/workspace/out.txt').allowed).toBe(true);
    expect(restricted.check('~/.clawdao/skills/x.md').allowed).toBe(true);
    expect(restricted.check('~/Documents/note.md').allowed).toBe(false);
    expect(restricted.check('~/Desktop/a.txt').allowed).toBe(false);
  });

  it('trusted 档全放行', () => {
    expect(trusted.check('/etc/hosts').allowed).toBe(true);
  });
});

// ── NetworkPolicy ───────────────────────────────────────────────────

describe('NetworkPolicy', () => {
  const review = new NetworkPolicy(DEFAULT_POLICIES.review);
  const restricted = new NetworkPolicy(DEFAULT_POLICIES.restricted);

  it('内网地址 prompt', () => {
    expect(review.evaluate('http://127.0.0.1:8080/api', 'GET').decision).toBe('prompt');
    expect(review.evaluate('http://192.168.1.10/x', 'GET').decision).toBe('prompt');
  });

  it('外网 GET 放行', () => {
    expect(review.evaluate('https://example.com/data', 'GET').decision).toBe('allow');
  });

  it('POST/PUT/DELETE prompt', () => {
    expect(review.evaluate('https://api.example.com/x', 'POST').decision).toBe('prompt');
    expect(review.evaluate('https://api.example.com/x', 'DELETE').decision).toBe('prompt');
    expect(review.evaluate('https://api.example.com/x', 'GET').decision).toBe('allow');
  });

  it('restricted：http 直拒（最严格优先覆盖 POST prompt）', () => {
    expect(restricted.evaluate('http://example.com', 'GET').decision).toBe('forbidden');
    expect(restricted.evaluate('http://example.com', 'POST').decision).toBe('forbidden');
    expect(restricted.evaluate('https://example.com', 'POST').decision).toBe('prompt');
  });
});
