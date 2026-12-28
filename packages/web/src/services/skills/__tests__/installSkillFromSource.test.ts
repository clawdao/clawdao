/**
 * installSkillFromSource —— 「三类来源 → 同一份落盘」的编排守卫。
 *
 * 钉住的是**编排层的硬约束**（不是重复测纯逻辑）：
 *  ① 三条来源最终都收敛到 `installSkillAsset`（**唯一**的「写盘 + 刷新注册表」）；
 *  ② Git / URL 走**已有的** `install_remote_app` 命令（不新造下载链路），
 *    且临时目录**无论成功失败**都会被 `remove_directory` 清掉；
 *  ③ 落盘**不判冲突**（覆盖是用户的决定，由 UI 问过才调进来）——
 *     这里只钉「传下去的 asset 形状对不对」。
 */

import { describe, expect, it, vi } from 'vitest';

import {
  baseNameOf,
  buildPrepared,
  commitSkillInstall,
  isSkillIdTaken,
  prepareSkillFromFolder,
  prepareSkillFromUrl,
  prepareSkillFromZip,
  stripExtension,
} from '../installSkillFromSource';
import type { SkillSourceFile } from '../skillInstallPlan';

const SKILL_MD = '---\nname: 网页抓取 Fetcher\ndescription: 抓正文\n---\n\n# 正文\n';

const FOLDER_FILES: SkillSourceFile[] = [
  { path: 'my-skill-main/SKILL.md', content: SKILL_MD },
  { path: 'my-skill-main/scripts/run.py', content: 'print(1)' },
  { path: 'my-skill-main/assets/logo.png', content: '' },
  { path: 'other/notes.md', content: '别人的文件' },
];

describe('buildPrepared —— 三条来源的公共收敛点', () => {
  it('剥外壳目录、只留技能根之下的文件、id 来自 frontmatter', () => {
    const prepared = buildPrepared(FOLDER_FILES, ['x.bin（二进制）'], 'fallback');
    expect(prepared.rootHint).toBe('my-skill-main');
    expect(prepared.files.map((f) => f.path)).toEqual([
      'SKILL.md',
      'assets/logo.png',
      'scripts/run.py',
    ]);
    expect(prepared.files[0].content).toBe(SKILL_MD);
    // 「网页抓取 Fetcher」⇒ 保留 ASCII 部分
    expect(prepared.suggestedId).toBe('fetcher');
    expect(prepared.name).toBe('网页抓取 Fetcher');
    expect(prepared.description).toBe('抓正文');
    expect(prepared.skipped).toContain('x.bin（二进制）');
  });

  it('没有 SKILL.md ⇒ 明确报错（不是装个空技能）', () => {
    expect(() => buildPrepared([{ path: 'README.md', content: '# x' }], [], 'fb')).toThrow(
      /找不到 SKILL\.md/,
    );
  });

  it('SKILL.md 是空的 ⇒ 明确报错', () => {
    expect(() => buildPrepared([{ path: 'SKILL.md', content: '  \n' }], [], 'fb')).toThrow(
      /SKILL\.md 是空的/,
    );
  });

  it('多技能包 ⇒ 取最浅的那个技能根', () => {
    const prepared = buildPrepared(
      [
        { path: 'skills/a/SKILL.md', content: '---\nname: a\n---\n' },
        { path: 'skills/b/SKILL.md', content: '---\nname: b\n---\n' },
      ],
      [],
      'fb',
    );
    expect(prepared.rootHint).toBe('skills/a');
    expect(prepared.files.map((f) => f.path)).toEqual(['SKILL.md']);
    expect(prepared.suggestedId).toBe('a');
  });
});

describe('prepareSkillFromFolder', () => {
  it('读到的文件交给 buildPrepared，兜底名用文件夹名', async () => {
    const prepared = await prepareSkillFromFolder('C:\\tmp\\my-skill', {
      readFolder: async () => ({
        files: [
          { path: 'SKILL.md', content: '---\nname: Web Scraper\n---\n' },
          { path: 'scripts/a.py', content: 'a' },
        ],
        skipped: [],
      }),
    });
    expect(prepared.suggestedId).toBe('web-scraper');
    expect(prepared.files.length).toBe(2);
  });

  it('没选文件夹 ⇒ 直接报错（不发 IPC）', async () => {
    const readFolder = vi.fn();
    await expect(prepareSkillFromFolder('', { readFolder })).rejects.toThrow(/请先选择/);
    expect(readFolder).not.toHaveBeenCalled();
  });
});

describe('prepareSkillFromZip', () => {
  it('读字节 → 解压 → 同一套收敛逻辑', async () => {
    const prepared = await prepareSkillFromZip('C:\\tmp\\pack.zip', {
      readBytes: async () => new Uint8Array([1]),
      readZip: async () => ({
        files: [
          { path: 'pack-main/SKILL.md', content: '---\nname: zip-skill\n---\n' },
          { path: 'pack-main/scripts/x.sh', content: 'echo' },
        ],
        skipped: ['a.bin（二进制文件）'],
      }),
    });
    expect(prepared.suggestedId).toBe('zip-skill');
    expect(prepared.rootHint).toBe('pack-main');
    expect(prepared.files.map((f) => f.path)).toEqual(['SKILL.md', 'scripts/x.sh']);
  });

  it('不是 .zip ⇒ 报错', async () => {
    await expect(
      prepareSkillFromZip('C:\\tmp\\pack.rar', {
        readBytes: async () => new Uint8Array(),
        readZip: async () => ({ files: [], skipped: [] }),
      }),
    ).rejects.toThrow(/只支持 \.zip/);
  });

  it('包里一个文本文件都没有 ⇒ 报错（可能是加密包）', async () => {
    await expect(
      prepareSkillFromZip('C:\\tmp\\pack.zip', {
        readBytes: async () => new Uint8Array(),
        readZip: async () => ({ files: [], skipped: [] }),
      }),
    ).rejects.toThrow(/没有可用的文本文件/);
  });
});

describe('prepareSkillFromUrl —— 复用 install_remote_app', () => {
  it('下载命令的参数形状正确，且装完清掉临时目录', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === 'install_remote_app') return { ok: true, method: 'git' };
      return undefined;
    });

    const prepared = await prepareSkillFromUrl('https://github.com/user/my-skill', {
      invoke: invokeMock as never,
      ensureSkillsDir: async () => 'C:\\Users\\u\\.clawdao\\skills',
      readFolder: async () => ({
        files: [{ path: 'SKILL.md', content: '---\nname: remote-skill\n---\n' }],
        skipped: [],
      }),
    });

    expect(prepared.suggestedId).toBe('remote-skill');

    const download = calls.find((c) => c.cmd === 'install_remote_app')!;
    const payload = (download.args as { args: { url: string; targetDir: string } }).args;
    expect(payload.url).toBe('https://github.com/user/my-skill');
    // 临时目录落在**用户技能目录之下**（同一块盘、以 . 开头）
    expect(payload.targetDir.startsWith('C:\\Users\\u\\.clawdao\\skills')).toBe(true);
    expect(payload.targetDir).toContain('.skill-install-tmp-');

    // 临时目录必须被清掉（否则会残留在技能目录里）
    const cleanup = calls.find((c) => c.cmd === 'remove_directory');
    expect(cleanup).toBeTruthy();
    expect((cleanup!.args as { path: string }).path).toBe(payload.targetDir);
  });

  it('下载失败 ⇒ 把后端的错误原因如实抛出来，并且**仍然**清理临时目录', async () => {
    const calls: string[] = [];
    const invokeMock = vi.fn(async (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'install_remote_app') {
        return {
          ok: false,
          errorCode: 'ARCHIVE_DOWNLOAD_FAILED',
          errorMessage: '下载压缩包失败：404',
          manualDownloadUrl: 'https://example.com/manual.zip',
        };
      }
      return undefined;
    });

    await expect(
      prepareSkillFromUrl('https://example.com/x.zip', {
        invoke: invokeMock as never,
        ensureSkillsDir: async () => '/home/u/.clawdao/skills',
        readFolder: async () => ({ files: [], skipped: [] }),
      }),
    ).rejects.toThrow(/404/);

    expect(calls).toContain('remove_directory');
  });

  it('非 http(s) 地址 ⇒ 直接报错', async () => {
    await expect(prepareSkillFromUrl('git@github.com:u/r.git')).rejects.toThrow(/http/);
  });
});

describe('冲突判定与落盘', () => {
  it('isSkillIdTaken 命中已安装列表', async () => {
    const deps = { listInstalledIds: async () => ['a', 'my-skill'] };
    expect(await isSkillIdTaken('my-skill', deps)).toBe(true);
    expect(await isSkillIdTaken('other', deps)).toBe(false);
    expect(await isSkillIdTaken('', deps)).toBe(false);
  });

  it('commitSkillInstall 走 installSkillAsset（写盘 + 刷新注册表的那一份）', async () => {
    const installAsset = vi.fn(async () => ({ written: 2, failed: [], registryRefreshed: true }));
    const prepared = buildPrepared(
      [
        { path: 'SKILL.md', content: SKILL_MD },
        { path: 'scripts/run.py', content: 'print(1)' },
      ],
      [],
      'fb',
    );

    const report = await commitSkillInstall(prepared, 'web-fetcher', { installAsset: installAsset as never });

    expect(report.written).toBe(2);
    expect(installAsset).toHaveBeenCalledTimes(1);
    const asset = installAsset.mock.calls[0][0] as {
      id: string;
      files: Array<{ path: string }>;
    };
    expect(asset.id).toBe('web-fetcher');
    expect(asset.files.map((f) => f.path)).toEqual(['SKILL.md', 'scripts/run.py']);
  });
});

describe('路径工具', () => {
  it('baseNameOf / stripExtension 跨平台', () => {
    expect(baseNameOf('C:\\tmp\\a\\pack.zip')).toBe('pack.zip');
    expect(baseNameOf('/tmp/a/pack.zip')).toBe('pack.zip');
    expect(stripExtension('pack.zip')).toBe('pack');
    expect(stripExtension('noext')).toBe('noext');
  });
});
