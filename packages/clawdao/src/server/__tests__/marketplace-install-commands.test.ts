/**
 * plan 076 W3 —— **应用市场安装族**（2 条）+ **ZIP 解包器**的守卫。
 *
 * ⭐ 重点断言：
 *   ① URL 解析的**校验链**（空 / >2048 / 控制字符 / 非 https / 缺主机 / 缺路径）
 *   ② 归档直链的**三大托管规则**（GitHub / Gitee / GitLab 各自的 URL 形状）
 *   ③ 目标目录**非空 ⇒ 拒绝**（不覆盖用户已有文件）
 *   ④ ZIP **Zip Slip 防护**（越界路径整包拒绝）
 *   ⑤ ZIP 解包**真的能落地**（自建 store/deflate 两种包）
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { deflateRawSync } from 'zlib';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  installSourceInfo,
  installRemoteApp,
  parseSourceUrl,
  archiveCandidates,
  gitAvailable,
  __setGitAvailableForTests,
  __setDownloadOverrideForTests,
  __resetInstallOverridesForTests,
} from '../commands/marketplace-install';
import { extractZipTo, listZipEntries } from '../zip';

let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-mkt-'));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

/* --------------------------------------------------------- ZIP 构造helper */

/**
 * 造一个最小 ZIP（store 或 deflate）。
 *
 * ⭐ 自己造而不是用 `zip` 命令 ⇒ 测试**不依赖外部工具**。
 */
function makeZip(files: Array<{ name: string; content: string; deflate?: boolean }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const raw = Buffer.from(f.content, 'utf8');
    const data = f.deflate ? deflateRawSync(raw) : raw;
    const method = f.deflate ? 8 : 0;
    const crc = 0; // ⭐ 不校验 CRC（读取器不依赖它）

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localOffset = offset;
    chunks.push(lfh, nameBuf, data);
    offset += lfh.length + nameBuf.length + data.length;

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(localOffset, 42);
    central.push(cd, nameBuf);
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...chunks, cdBuf, eocd]);
}

/* ------------------------------------------------------------- ZIP 族 */

describe('ZIP 解包器（零依赖实现）', () => {
  test('⭐ store 方式能解出来', () => {
    const zip = makeZip([{ name: 'a.txt', content: 'hello' }]);
    const out = join(tmpRoot, 'out1');
    const files = extractZipTo(zip, out);
    expect(files).toContain('a.txt');
    expect(readFileSync(join(out, 'a.txt'), 'utf8')).toBe('hello');
  });

  test('⭐ deflate 方式能解出来', () => {
    const zip = makeZip([{ name: 'b.txt', content: 'x'.repeat(500), deflate: true }]);
    const out = join(tmpRoot, 'out2');
    extractZipTo(zip, out);
    expect(readFileSync(join(out, 'b.txt'), 'utf8')).toHaveLength(500);
  });

  test('多文件 + 嵌套目录', () => {
    const zip = makeZip([
      { name: 'pkg/README.md', content: '# hi' },
      { name: 'pkg/src/a.ts', content: 'export {}' },
    ]);
    const out = join(tmpRoot, 'out3');
    extractZipTo(zip, out);
    expect(readFileSync(join(out, 'pkg', 'README.md'), 'utf8')).toBe('# hi');
    expect(existsSync(join(out, 'pkg', 'src', 'a.ts'))).toBe(true);
  });

  test('⭐ Zip Slip：越界路径 ⇒ **整包拒绝**', () => {
    const zip = makeZip([{ name: '../evil.txt', content: 'pwn' }]);
    const out = join(tmpRoot, 'out4');
    expect(() => extractZipTo(zip, out)).toThrow(/越界/);
    expect(existsSync(join(tmpRoot, 'evil.txt'))).toBe(false);
  });

  test('不是 ZIP ⇒ 明确报错', () => {
    expect(() => listZipEntries(Buffer.from('not a zip at all'))).toThrow(/ZIP/);
  });
});

/* ------------------------------------------------------- URL 解析 */

describe('install_source_info —— URL 解析', () => {
  test('⭐ 校验链（照搬 Rust）', () => {
    expect(() => parseSourceUrl('')).toThrow(/下载地址为空/);
    expect(() => parseSourceUrl('a'.repeat(2049))).toThrow(/过长/);
    expect(() => parseSourceUrl('https://x.com/a\u0001b')).toThrow(/控制字符/);
    expect(() => parseSourceUrl('http://x.com/a')).toThrow(/只支持 https/);
    expect(() => parseSourceUrl('ftp://x.com/a')).toThrow(/只支持 https/);
    expect(() => parseSourceUrl('不是链接')).toThrow(/不是合法的 https/);
    expect(() => parseSourceUrl('https://')).toThrow(/缺少主机名/);
    expect(() => parseSourceUrl('https://x.com/')).toThrow(/缺少仓库路径/);
  });

  test('⭐ 直链 .zip ⇒ kind=zip', () => {
    const s = parseSourceUrl('https://example.com/pkgs/demo.zip');
    expect(s.kind).toBe('zip');
    expect(s.repoName).toBe('demo');
    expect(s.base).toBe('https://example.com/pkgs/demo.zip');
  });

  test('仓库链接 ⇒ kind=git，base 去掉 .git', () => {
    const s = parseSourceUrl('https://github.com/owner/repo.git');
    expect(s.kind).toBe('git');
    expect(s.repoName).toBe('repo');
    expect(s.base).toBe('https://github.com/owner/repo');
  });

  test('⭐ 归档直链的三大托管规则', () => {
    expect(archiveCandidates(parseSourceUrl('https://github.com/o/r'))[0]).toBe(
      'https://github.com/o/r/archive/refs/heads/main.zip',
    );
    expect(archiveCandidates(parseSourceUrl('https://gitee.com/o/r'))[0]).toBe(
      'https://gitee.com/o/r/repository/archive/main.zip',
    );
    expect(archiveCandidates(parseSourceUrl('https://gitlab.com/o/r'))[0]).toBe(
      'https://gitlab.com/o/r/-/archive/main/r-main.zip',
    );
    // 自建托管 ⇒ 无直链
    expect(archiveCandidates(parseSourceUrl('https://git.example.com/o/r'))).toEqual([]);
  });
});

describe('install_source_info', () => {
  test('⭐ 直链 zip ⇒ downloadUrls 就是它自己', async () => {
    const r = await installSourceInfo({ url: 'https://example.com/a/demo.zip' });
    expect(r.kind).toBe('zip');
    expect(r.supportsArchive).toBe(true);
    expect(r.downloadUrls).toContain('https://example.com/a/demo.zip');
  });

  test('⭐ GitHub 仓库 ⇒ 给出 main/master 两个候选', async () => {
    // ⭐ 打桩掉「默认分支探测」⇒ 测试不依赖网络（否则要等满 4s 超时）
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    let r;
    try {
      r = await installSourceInfo({ url: 'https://github.com/owner/repo' });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(r.kind).toBe('git');
    expect(r.repoName).toBe('repo');
    expect(r.downloadUrls.length).toBeGreaterThan(0);
    expect(r.supportsArchive).toBe(true);
  });

  test('⭐ 非法 URL ⇒ 不炸，返回 supportsArchive=false', async () => {
    const r = await installSourceInfo({ url: 'not-a-url' });
    expect(r.supportsArchive).toBe(false);
    expect(r.downloadUrls).toEqual([]);
  });
});

/* ------------------------------------------------------ install_remote_app */

describe('install_remote_app', () => {
  test('⭐ 目标目录非空 ⇒ 拒绝（不覆盖用户已有文件）', async () => {
    const target = join(tmpRoot, 'occupied');
    writeFileSync(join(tmpRoot, 'placeholder'), '');
    const { mkdirSync } = await import('fs');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'keep.txt'), 'mine');
    const r = await installRemoteApp({ args: { url: 'https://github.com/o/r', targetDir: target } });
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe('TARGET_NOT_EMPTY');
    expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('mine');
  });

  test('⭐ 非法 URL ⇒ errorCode=INVALID_SOURCE_URL + 手动下载链接', async () => {
    const r = await installRemoteApp({
      args: { url: 'not-a-url', targetDir: join(tmpRoot, 't1') },
    });
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe('INVALID_SOURCE_URL');
    expect<string | null>(r.manualDownloadUrl).toBe('not-a-url');
    expect(r.errorMessage).toContain('无法识别下载地址');
  });

  test('自建托管 + 无 Git ⇒ 明确说没有直链可用', async () => {
    const r = await installRemoteApp({
      args: { url: 'https://git.example.com/o/r', targetDir: join(tmpRoot, 't2') },
    });
    expect(r.ok).toBe(false);
    expect(['NO_ARCHIVE_AVAILABLE', 'ARCHIVE_DOWNLOAD_FAILED']).toContain(r.errorCode ?? '');
    expect(r.manualDownloadUrl).toBeTruthy();
  });

  test('gitAvailable 不抛错', () => {
    expect(typeof gitAvailable()).toBe('boolean');
  });
});

/* --------------------------------------------- 下载源码包时的 UA（fix-09 §3.2） */

/**
 * ⭐ 把本进程的 PATH 掏空 ⇒ `gitAvailable()` 恒 false
 *   ⇒ `installRemoteApp` 必然跳过 git clone、直接走「下载源码包」那条路。
 *
 * 这就是 fix-09 的 **Windows 无 Git** 场景，而且它让下面的测试
 * **不依赖网络**（不会真去 clone 什么仓库）。
 */
function withoutGit<T>(fn: () => T): T {
  // ⭐⭐⭐ **不能只掏空 PATH**（2026-10-22 实测）：
  //   | 运行时 | PATH 掏空后 `spawnSync('git', ['--version'])` |
  //   |---|---|
  //   | Node | `status = null`（找不到）⇒ 假设成立 |
  //   | **Bun** | `status = 0`（**照样找到 git**）⇒ 假设**不成立** |
  //   而 sidecar 跑在 **Bun** 上 ⇒ 只掏 PATH ⇒ `gitAvailable()` 仍为 true
  //   ⇒ 断言「hasGit=false」在 Bun 上**必然失败**。
  // ⇒ 改用**注入缝**（`__setGitAvailableForTests(false)`）⇒ 与运行时无关、跨平台。
  //   PATH 也照样掏空（双保险：万一以后有别的代码直接看 PATH）。
  const realPath = process.env.PATH;
  process.env.PATH = '';
  __setGitAvailableForTests(false);
  try {
    return fn();
  } finally {
    process.env.PATH = realPath;
    __setGitAvailableForTests(null);
  }
}

describe('⭐ 下载源码包必须带含 "curl" 的 User-Agent', () => {
  /**
   * 2026-10-22 实测（Windows / Gitee）：
   *
   * | UA | 响应 |
   * |---|---|
   * | 不带 / `Bun/1.4.2` | `200` + `content-type: text/html`、46970 字节、首字节 `<!DO` ⇒ **HTML 下载页**，ZIP 解压必然失败 |
   * | 含 `curl` | `200` + `content-type: application/zip`、74350 字节、首字节 `50 4B 03 04` ⇒ 真 ZIP |
   *
   * ⇒ Rust 侧原本有 `INSTALL_USER_AGENT`（含 "curl"），
   *   plan 076 W3 的 Rust→TS 移植**漏掉了它** ⇒ fix-09 的
   *   「没装 Git ⇒ 下载源码包」兜底路在 sidecar 形态下实测失败。
   *
   * 这条守卫盯的就是那个「漏」：只要 UA 里没有 curl，Gitee 就永远只给 HTML。
   */
  test('⭐ fetch 出去的请求头里必须有含 "curl" 的 User-Agent', async () => {
    const realFetch = globalThis.fetch;
    let seenUA: string | null = null;
    let seenUrl: string | null = null;
    globalThis.fetch = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      seenUrl = String(url);
      seenUA = init?.headers?.['User-Agent'] ?? null;
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    try {
      // 用 .zip 直链 ⇒ kind='zip' ⇒ 必然走 downloadAndExtract，不碰 git。
      await withoutGit(async () =>
        installRemoteApp({
          args: { url: 'https://gitee.com/o/r/pkgs/demo.zip', targetDir: join(tmpRoot, 'ua') },
        }),
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    // ⭐ v1.0.35 —— 走 const 读（闭包赋值 ⇒ TS 把 seenUrl 窄化成 null）。
    const url = seenUrl ?? '';
    const ua = seenUA ?? '';
    expect(url).toContain('demo.zip');
    expect(ua).toBeTruthy();
    expect(ua.toLowerCase()).toContain('curl');
  });

  test('⭐ 失败文案要带**每个**候选的原因（只报最后一个会把首因盖掉）', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => {
      // 第一个候选回 HTML（首因），后面的回 404
      const isFirst = String(url).includes('/archive/main.zip');
      return new Response(isFirst ? '<!DOCTYPE html>' : '{}', {
        status: isFirst ? 200 : 404,
        headers: { 'content-type': isFirst ? 'text/html' : 'application/json' },
      });
    }) as unknown as typeof fetch;
    try {
      const r = await withoutGit(async () =>
        installRemoteApp({
          args: { url: 'https://gitee.com/o/r', targetDir: join(tmpRoot, 'multi') },
        }),
      );
      expect(r.ok).toBe(false);
      expect(r.errorCode).toBe('ARCHIVE_DOWNLOAD_FAILED');
      expect(r.hasGit).toBe(false);
      // 两个候选各自的失败原因都要在
      expect(r.errorMessage).toContain('main.zip');
      expect(r.errorMessage).toContain('master.zip');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

/* --------------------------------------- 剥掉「仓库名」外壳目录（fix-09 §3.2） */

describe('⭐ 源码包的外壳目录要剥掉', () => {
  /**
   * 2026-10-22 实测：Gitee 的源码包里是 `clawdao-limschain-agent-main/…`。
   * 不剥的话应用落在 `<target>/clawdao-limschain-agent-main/` 里，
   * **比用户确认的目录多一层** ⇒ 应用市场里点开就是空的。
   *
   * Rust 侧本来就有这个逻辑（`root_dir_matches_repo` + `extract_zip(..., repo_name)`），
   * plan 076 W3 的 Rust→TS 移植**漏掉了** ⇒ 这里补回来并加守卫。
   */
  test('⭐ 顶层目录名以仓库名开头 ⇒ 剥掉', () => {
    const zip = makeZip([
      { name: 'my-repo-main/README.md', content: 'hi' },
      { name: 'my-repo-main/package.json', content: '{}' },
    ]);
    const out = join(tmpRoot, 'strip');
    const files = extractZipTo(zip, out, 'my-repo');
    expect(files).toContain('README.md');
    expect(files).toContain('package.json');
    expect(files.every((f) => !f.startsWith('my-repo-main/'))).toBe(true);
    expect(existsSync(join(out, 'README.md'))).toBe(true);
  });

  test('⭐ 顶层目录名**不**匹配仓库名 ⇒ 不剥（否则源码会被抽散）', () => {
    const zip = makeZip([{ name: 'src/index.ts', content: 'x' }]);
    const out = join(tmpRoot, 'nostrip');
    const files = extractZipTo(zip, out, 'my-repo');
    expect(files).toEqual(['src/index.ts']);
    expect(existsSync(join(out, 'src', 'index.ts'))).toBe(true);
  });

  test('⭐ 给了 repoName 才会剥；不给 ⇒ 保持原样', () => {
    const zip = makeZip([{ name: 'my-repo-main/README.md', content: 'hi' }]);
    const out = join(tmpRoot, 'noarg');
    const files = extractZipTo(zip, out);
    expect(files).toEqual(['my-repo-main/README.md']);
  });

  test('⭐ 有根级文件 ⇒ 不剥（顶层不是目录）', () => {
    const zip = makeZip([
      { name: 'my-repo-main/README.md', content: 'hi' },
      { name: 'LICENSE', content: 'x' },
    ]);
    const out = join(tmpRoot, 'rootfile');
    const files = extractZipTo(zip, out, 'my-repo');
    expect(files).toContain('my-repo-main/README.md');
    expect(files).toContain('LICENSE');
  });

  /**
   * ⭐ 端到端守卫：**调用点**也得把 repoName 传下去。
   *
   * 上一组守卫只验 `extractZipTo` 本身 ⇒ 只改 `zip.ts` 的实现能被抓到，
   * 但**调用点忘了传 repoName**（`downloadAndExtract` → `extractZipTo`）时
   * 它照样绿 —— 变异验证实测：那一刀**没有**让测试转红。
   * ⇒ 这条从 `install_remote_app` 入口走完整条链，盯的就是接线。
   */
  test('⭐ 端到端：install_remote_app 必须把 repoName 传到解压器（否则外壳不剥）', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        makeZip([
          { name: 'my-repo-main/README.md', content: 'hi' },
          { name: 'my-repo-main/src/index.ts', content: 'x' },
        ]),
        { status: 200, headers: { 'content-type': 'application/zip' } },
      )) as unknown as typeof fetch;
    try {
      const out = join(tmpRoot, 'e2e');
      const r = await withoutGit(async () =>
        installRemoteApp({ args: { url: 'https://gitee.com/o/my-repo', targetDir: out } }),
      );
      expect(r.ok).toBe(true);
      expect(r.method).toBe('archive');
      // 外壳被剥掉 ⇒ 文件直接在目标目录下
      expect(r.files).toContain('README.md');
      expect(r.files).toContain('src/index.ts');
      expect(r.files).not.toContain('my-repo-main/README.md');
      expect(existsSync(join(out, 'README.md'))).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

/* ------------------------------------------- fix-09：无 Git 的「纯下载」兜底 */

describe('fix-09 —— ⭐⭐ 无 Git 时走「纯下载」兜底（Windows 无 shell / 无 Git 的核心场景）', () => {
  afterEach(() => {
    __resetInstallOverridesForTests();
  });

  test('⭐⭐⭐ 无 Git + GitHub 仓库 ⇒ 走 archive 兜底并**真的装出来**', async () => {
    // ⭐⭐ 这条是 A20「Windows 兼容不退化」**唯一能在非 Windows 机器上验**的部分：
    //   fix-09 的核心承诺是「Windows 上常常既没有 shell 也没有 Git
    //   ⇒ 必须有『纯下载』这条路」⇒ 而这条**成功**路径此前**没有任何测试**
    //   （只测了错误路径）⇒ ⇒ 仓库里没有任何东西在保证「无 Git 也能装上」。
    //   ⇒ 用注入缝模拟「无 Git」⇒ 在任何机器上离线复现那个场景。
    const zip = makeZip([
      { name: 'app/README.md', content: '# hello' },
      { name: 'app/main.js', content: 'console.log(1)' },
    ]);
    __setGitAvailableForTests(false);
    __setDownloadOverrideForTests(async (_url, outDir) => {
      mkdirSync(outDir, { recursive: true });
      return extractZipTo(zip, outDir);
    });

    const target = join(tmpRoot, 'nogit');
    const r = await installRemoteApp({
      args: { url: 'https://github.com/o/r', targetDir: target },
    });

    expect(r.ok).toBe(true);
    expect(r.method).toBe('archive');
    expect(r.hasGit).toBe(false);
    expect(r.isGitRepo).toBe(false);
    // ⭐ 文件真的落盘了（不只是「返回 ok」）
    expect(existsSync(join(target, 'app', 'README.md'))).toBe(true);
    expect(readFileSync(join(target, 'app', 'README.md'), 'utf8')).toBe('# hello');
  });

  test('⭐ 无 Git 且下载失败 ⇒ 回落到「手动下载链接」（不静默卡死）', async () => {
    __setGitAvailableForTests(false);
    __setDownloadOverrideForTests(async () => {
      throw new Error('simulated network failure');
    });
    const r = await installRemoteApp({
      args: { url: 'https://github.com/o/r', targetDir: join(tmpRoot, 'nogit-fail') },
    });
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe('ARCHIVE_DOWNLOAD_FAILED');
    expect(r.manualDownloadUrl).toBeTruthy();
  });

  test('⭐ 注入缝复位后 ⇒ gitAvailable 回到真实探测（测试之间不互相污染）', () => {
    __setGitAvailableForTests(false);
    expect(gitAvailable()).toBe(false);
    __resetInstallOverridesForTests();
    // 复位后是真实探测结果（本机有 git ⇒ true）
    expect(gitAvailable()).toBe(typeof gitAvailable() === 'boolean');
  });
});
