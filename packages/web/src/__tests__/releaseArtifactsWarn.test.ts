/**
 * fix-07 —— `scripts/check-release-artifacts.mjs` 的守卫。
 *
 * ── 承重的那一条：它**永远不能阻断** ──────────────────────────────────────
 * 用户明确纠正过：「同一版本目录有多种产物上正常的，比如 Mac 电脑就有多个输出，
 * 所以**最多告警**」。本文件把这句话变成一条可执行断言：
 *   **无论告警有几条、级别多高，退出码恒为 0。**
 * 理由不是客气话：一旦它能返回非零，就会有人把它串进 `&&` 链，于是
 * 「macOS 构建产出了 .app + .dmg + universal」这种**完全正常**的状态
 * 会让发布流程红掉 —— 而为了让它绿，唯一的出路就是加豁免，然后豁免越堆越多，
 * 最后连真正该报的 W1/W4 也一起失效。
 *
 * ── 为什么 W4（架构不同 + 时间落差）值得单独立一条 ────────────────────────
 * 它是 v1.0.27「aarch64 MSI 残留混在 x64 正式包旁边」那一类的形状，
 * 也是本轮在 `release/1.0.32/` 见到的形状。而**「产物不止一个」本身不是缺陷**，
 * 所以判据必须是「矛盾」（架构不同 + 时间差）而不是「数量」。
 *
 * ── 测试性接缝 `--root` ────────────────────────────────────────────────────
 * 拿真 `release/` 去测，就得先往交付物目录里塞假文件 —— 那是污染。
 * 与本仓 `MOJIBAKE_SCAN_DIRS` / `FILE_LENGTH_EXEMPT_FILE` 同一套理由。
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-release-artifacts.mjs');

interface Finding { level: string; dir: string; code: string; msg: string; detail: string }

/** 造一棵假的 release 树并跑一次检查。`rel` 是相对 `release/` 的文件清单。 */
function runTree(
  rel: Record<string, string>,
  mtimes: Record<string, string> = {},
  args: string[] = [],
): { code: number | null; findings: Finding[]; out: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'relwarn-'));
  try {
    const dirs = new Set(Object.keys(rel).map((p) => path.dirname(p).replace(/^\.$/, '')));
    for (const d of dirs) mkdirSync(path.join(root, d), { recursive: true });
    for (const [p, content] of Object.entries(rel)) {
      const abs = path.join(root, p);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    for (const [p, iso] of Object.entries(mtimes)) {
      const t = new Date(iso);
      utimesSync(path.join(root, p), t, t);
    }
    const r = spawnSync(process.execPath, [
      SCRIPT, '--root', root, '--json', ...args,
    ], { encoding: 'utf8' });
    const stdout = r.stdout || '';
    let findings: Finding[] = [];
    try {
      findings = JSON.parse(stdout).findings ?? [];
    } catch {
      // 留给断言去报「输出不是 JSON」，这里不吞
    }
    return { code: r.status, findings, out: `${stdout}${r.stderr || ''}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const manifest = (version: string, file: string) => JSON.stringify({
  version,
  notes: '',
  pub_date: '2026-10-13T03:39:42.209Z',
  // 七牛云绑定域名形态：桶 `ddn-hub` 绑定在 `s3.limschain.com` ⇒ 公共地址里没有桶名。
  platforms: { 'windows-aarch64': { url: `https://s3.limschain.com/clawdao/${version}/${file}` } },
});

describe('fix-07 release/ 一致性告警：只告警，不阻断', () => {
  it('① 脚本存在且可执行（判据的观察面）', () => {
    expect(() => runTree({ '1.0.32/.keep': '' })).not.toThrow();
  });

  it('② ⭐⭐ 承重：有告警时退出码**必须仍是 0**（串进 && 链就会让正常构建变红）', () => {
    const r = runTree(
      { '1.0.32/ClawDao_1.0.32_arm64_zh-CN.msi': 'x' },
      {},
      [],
    );
    // 先证明「确实有告警」—— 否则下面那句 exit 0 是空转的
    expect(r.findings.length, `这条断言需要先有告警才对：\n${r.out}`).toBeGreaterThan(0);
    expect(r.code, `有告警却返回了非零退出码：\n${r.out}`).toBe(0);
  });

  it('③ ⭐ 承重：macOS 的「一个版本多个产物」是**正常**的，一条告警都不该有', () => {
    // .app / .dmg / aarch64 / x86_64 / universal 全都同时间产出 —— 正常构建的样子
    const r = runTree({
      '1.0.33/ClawDao.app.dmg': 'a',
      '1.0.33/ClawDao_1.0.33_aarch64.dmg': 'a',
      '1.0.33/ClawDao_1.0.33_x64.dmg': 'a',
      '1.0.33/ClawDao_1.0.33_universal.dmg': 'a',
    });
    expect(
      r.findings,
      `同一版本多个产物被判成了告警 —— 这就是用户明确否决的那条：\n${JSON.stringify(r.findings, null, 2)}`,
    ).toEqual([]);
  });

  it('④ ⭐ W4 正例：同格式、跨架构、时间落差大 ⇒ 报「疑似上一轮残留」', () => {
    // v1.0.27 事故的形状：老 aarch64 MSI 残留 + 新 x64 正式包
    const r = runTree(
      {
        '1.0.27/ClawDao_1.0.27_aarch64_zh-CN.msi': 'x',
        '1.0.27/ClawDao_1.0.27_x64-setup.exe': 'y',
      },
      {
        '1.0.27/ClawDao_1.0.27_aarch64_zh-CN.msi': '2026-01-01T00:00:00Z',
        '1.0.27/ClawDao_1.0.27_x64-setup.exe': '2026-10-13T12:00:00Z',
      },
    );
    const codes = r.findings.map((f) => f.code);
    expect(codes, `没报 W4：\n${r.out}`).toContain('W4');
  });

  it('⑤ W4 反例：跨架构但**时间几乎相同**（一次构建的正常多架构输出）⇒ 不报', () => {
    const r = runTree(
      {
        '1.0.33/ClawDao_1.0.33_arm64_zh-CN.msi': 'x',
        '1.0.33/ClawDao_1.0.33_x64-setup.exe': 'y',
      },
      {
        '1.0.33/ClawDao_1.0.33_arm64_zh-CN.msi': '2026-10-13T12:00:00Z',
        '1.0.33/ClawDao_1.0.33_x64-setup.exe': '2026-10-13T12:05:00Z',
      },
    );
    expect(
      r.findings.filter((f) => f.code === 'W4').map((f) => f.msg),
      '5 分钟之内的两个架构被当成了残留 —— 阈值判据失灵',
    ).toEqual([]);
  });

  it('⑥ W1 正例：目录名与文件名里的版本不一致 ⇒ 必须报', () => {
    const r = runTree({ '1.0.32/ClawDao_1.0.31_x64-setup.exe': 'x' });
    expect(r.findings.map((f) => f.code), `没报 W1：\n${r.out}`).toContain('W1');
  });

  it('⑦ W2 正例：latest json 的 version 与目录名不一致 ⇒ 必须报', () => {
    const r = runTree({
      '1.0.32/latest-windows.json': manifest('1.0.31', 'ClawDao_1.0.31_x64-setup.exe'),
      '1.0.32/ClawDao_1.0.32_x64-setup.exe': 'x',
    });
    expect(r.findings.map((f) => f.code), `没报 W2：\n${r.out}`).toContain('W2');
  });

  it('⑧ --version 只缩小输出、不改变规则（它不是「只查某个版本」的开关）', () => {
    // 两棵都违规的目录，只指定其中一个 ⇒ 只有那棵树被扫到
    const r = runTree(
      {
        '1.0.31/ClawDao_1.0.31_x64-setup.exe': 'x',
        '1.0.32/ClawDao_1.0.31_x64-setup.exe': 'y',
      },
      {},
      ['--version', '1.0.32'],
    );
    expect(new Set(r.findings.map((f) => f.dir))).toEqual(new Set(['1.0.32']));
    expect(r.findings.map((f) => f.code)).toContain('W1');
  });
});