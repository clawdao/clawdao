/**
 * `__tests__/workspace-hygiene.test.ts` —— v1.0.38 / plan 168 W2 + W3。
 *
 * 覆盖：中间产物清理（白名单 / 条目级 since / 脚本保留 + 标记 / 空目录回收 /
 * 深度上限 / 跳过名单 / 软链）+ 产物归档（正常 / 四种跳过 / 增量 / 排除临时目录）
 * + 项目名净化 + 「绝不抛错」。
 *
 * ⭐ 时间判据的测法：**自己造时间差**（`since` 取过去 / 未来），
 *   不靠 `sleep`、不祈祷机器慢 —— 文件的 `ctime` 永远是「现在」，
 *   所以「历史文件」用 `since = now + 10s` 模拟（plan 168 D5 + 量具纪律）。
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import {
  CLEANABLE_MARKER,
  DEFAULT_MAX_DEPTH,
  runWorkspaceHygiene,
  sanitizeProjectName,
  TEMP_DIR_NAMES,
  toPortableRelative,
} from '../workspace-hygiene';

let base: string;
let root: string;
let space: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'hygiene-'));
  root = join(base, 'proj');
  space = join(base, 'space');
  mkdirSync(root, { recursive: true });
  mkdirSync(space, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** `since` = 过去 ⇒ 之后建的都算「本轮新建」。 */
const SINCE_PAST = () => Date.now() - 10_000;
/** `since` = 未来 ⇒ 现有文件全部算「历史」。 */
const SINCE_FUTURE = () => Date.now() + 10_000;

function write(rel: string, content = 'x'): string {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, 'utf-8');
  return p;
}

describe('中间产物清理', () => {
  test('白名单目录里本轮新建的非脚本文件被删', () => {
    for (const name of TEMP_DIR_NAMES) write(`${name}/mid.json`, '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(r.cleanedFiles.length).toBe(TEMP_DIR_NAMES.length);
    for (const name of TEMP_DIR_NAMES) {
      expect(existsSync(join(root, name, 'mid.json'))).toBe(false);
    }
    expect(r.errors).toEqual([]);
  });

  test('⭐ 历史文件一律保留（since 之后才碰过的不算本轮）', () => {
    write('raw/old.json', '{"keep":1}');
    const r = runWorkspaceHygiene({ root, since: SINCE_FUTURE() });
    expect(r.cleanedFiles).toEqual([]);
    expect(existsSync(join(root, 'raw', 'old.json'))).toBe(true);
  });

  test('非白名单目录一个文件都不动', () => {
    write('src/index.ts', 'code');
    write('outputs/report.md', '# report');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(r.cleanedFiles).toEqual([]);
    expect(existsSync(join(root, 'src', 'index.ts'))).toBe(true);
    expect(existsSync(join(root, 'outputs', 'report.md'))).toBe(true);
  });

  test('⭐ 可复用脚本保留 + 写 .clawdao-cleanable 标记', () => {
    write('scripts/_scratch/fetch.ts', 'console.log(1)');
    write('scripts/_scratch/run.py', 'print(1)');
    write('scripts/_scratch/mid.json', '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });

    expect(existsSync(join(root, 'scripts/_scratch/fetch.ts'))).toBe(true);
    expect(existsSync(join(root, 'scripts/_scratch/run.py'))).toBe(true);
    expect(existsSync(join(root, 'scripts/_scratch/mid.json'))).toBe(false);
    expect(r.keptScripts.length).toBe(2);

    const marker = join(root, 'scripts/_scratch', CLEANABLE_MARKER);
    expect(existsSync(marker)).toBe(true);
    const parsed = JSON.parse(readFileSync(marker, 'utf-8'));
    expect(parsed.keptScripts.length).toBe(2);
    expect(typeof parsed.note).toBe('string');
  });

  test('标记文件本身不会被删（否则每轮都要重写）', () => {
    write(`raw/${CLEANABLE_MARKER}`, '{}');
    write('raw/keep.ts', 'x');
    runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(existsSync(join(root, 'raw', CLEANABLE_MARKER))).toBe(true);
    expect(existsSync(join(root, 'raw', 'keep.ts'))).toBe(true);
  });

  test('临时目录被清空 ⇒ 连目录一起回收（不留空壳）', () => {
    write('.work/a.json', '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(existsSync(join(root, '.work'))).toBe(false);
    expect(r.cleanedDirs.some((d) => d.endsWith('.work'))).toBe(true);
  });

  test('嵌套子目录：文件删掉后变空的子目录也回收', () => {
    write('raw/deep/nested/mid.bin', 'x');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(existsSync(join(root, 'raw'))).toBe(false);
    expect(r.cleanedDirs.length).toBeGreaterThanOrEqual(2);
  });

  test('深度上限：超过 maxDepth 的临时目录不处理', () => {
    const deep = Array.from({ length: DEFAULT_MAX_DEPTH + 1 }, (_, i) => `d${i}`).join('/');
    write(`${deep}/raw/mid.json`, '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(r.cleanedFiles).toEqual([]);
    expect(existsSync(join(root, deep, 'raw', 'mid.json'))).toBe(true);
  });

  test('跳过名单：.git / node_modules / .trash / .clawdao-uploads / sessions 不进', () => {
    for (const skip of ['.git', 'node_modules', '.trash', '.clawdao-uploads', 'sessions']) {
      write(`${skip}/raw/mid.json`, '{}');
    }
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(r.cleanedFiles).toEqual([]);
    for (const skip of ['.git', 'node_modules', '.trash', '.clawdao-uploads', 'sessions']) {
      expect(existsSync(join(root, skip, 'raw', 'mid.json'))).toBe(true);
    }
  });

  test('软链不动（不跟随、不删）', () => {
    const target = write('outside/target.json', '{}');
    mkdirSync(join(root, 'raw'), { recursive: true });
    symlinkSync(target, join(root, 'raw', 'link.json'));
    runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(existsSync(join(root, 'raw', 'link.json'))).toBe(true);
    expect(existsSync(target)).toBe(true);
  });
});

describe('产物归档', () => {
  test('正常归档到 <归档根>/projects/<项目名>/outputs/', () => {
    write('outputs/report.md', '# hi');
    write('outputs/img/a.png', 'png');
    const r = runWorkspaceHygiene({
      root,
      since: SINCE_PAST(),
      archiveRoot: space,
      projectName: 'demo',
    });
    expect(r.archiveSkipped).toBeNull();
    expect(r.archivedFiles).toBe(2);
    expect(existsSync(join(space, 'projects/demo/outputs/report.md'))).toBe(true);
    expect(existsSync(join(space, 'projects/demo/outputs/img/a.png'))).toBe(true);
  });

  test('⭐ 归档排除临时目录（中间产物不是产物）', () => {
    write('outputs/keep.md', 'k');
    write('outputs/.work/mid.json', '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST(), archiveRoot: space });
    expect(existsSync(join(space, 'projects/proj/outputs/keep.md'))).toBe(true);
    expect(existsSync(join(space, 'projects/proj/outputs/.work'))).toBe(false);
    expect(r.archivedFiles).toBe(1);
  });

  test('⭐ 默认布局：项目本体已在 <归档根>/projects/<name>/ ⇒ 源==目标 ⇒ 跳过', () => {
    const projInSpace = join(space, 'projects', 'demo');
    mkdirSync(join(projInSpace, 'outputs'), { recursive: true });
    writeFileSync(join(projInSpace, 'outputs', 'a.md'), 'a');
    const r = runWorkspaceHygiene({
      root: projInSpace,
      since: SINCE_PAST(),
      archiveRoot: space,
      projectName: 'demo',
    });
    expect(r.archiveSkipped).toBe('same-dir');
    expect(r.archivedFiles).toBe(0);
  });

  test('⭐ root 就是归档根 ⇒ 跳过（否则把整棵归档树灌进 projects/）', () => {
    mkdirSync(join(space, 'outputs'), { recursive: true });
    writeFileSync(join(space, 'outputs', 'a.md'), 'a');
    const r = runWorkspaceHygiene({ root: space, since: SINCE_PAST(), archiveRoot: space });
    expect(r.archiveSkipped).toBe('root-is-archive-root');
    expect(r.archivedFiles).toBe(0);
  });

  test('没有 outputs/ ⇒ 跳过并说明原因', () => {
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST(), archiveRoot: space });
    expect(r.archiveSkipped).toBe('no-outputs');
  });

  test('没有归档根 ⇒ 只清理不归档', () => {
    write('outputs/a.md', 'a');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST() });
    expect(r.archiveSkipped).toBe('no-archive-root');
    expect(r.archivedFiles).toBe(0);
  });

  test('增量：第二次跑不重复复制', () => {
    write('outputs/a.md', 'a');
    const first = runWorkspaceHygiene({ root, since: SINCE_PAST(), archiveRoot: space });
    expect(first.archivedFiles).toBe(1);
    const second = runWorkspaceHygiene({ root, since: SINCE_PAST(), archiveRoot: space });
    expect(second.archivedFiles).toBe(0);
    expect(second.archiveSkipped).toBeNull();
  });

  test('⭐ 顺序：先归档后清理 —— 归档不依赖清理，清理不影响归档结果', () => {
    write('outputs/a.md', 'a');
    write('outputs/raw/mid.json', '{}');
    const r = runWorkspaceHygiene({ root, since: SINCE_PAST(), archiveRoot: space });
    // 归档拿到了产物 …
    expect(existsSync(join(space, 'projects/proj/outputs/a.md'))).toBe(true);
    // … 清理删掉了中间产物 …
    expect(existsSync(join(root, 'outputs/raw/mid.json'))).toBe(false);
    // … 且中间产物**没有**被归档。
    expect(existsSync(join(space, 'projects/proj/outputs/raw'))).toBe(false);
    expect(r.errors).toEqual([]);
  });
});

describe('⭐ 跨平台相对路径口径（coding-standards §13）', () => {
  test('Windows 产出的反斜杠相对路径统一归一为 POSIX `/`', () => {
    // 2026-12-12 事故：marker 被写成 `scripts\\_scratch\\...`，
    // 而同一份文件在 macOS 上应为 `scripts/_scratch/...`。
    expect(toPortableRelative('scripts\\_scratch\\verify.ts', '\\')).toBe(
      'scripts/_scratch/verify.ts',
    );
    expect(toPortableRelative('.work\\cl3-landing\\gen\\a.ts', '\\')).toBe(
      '.work/cl3-landing/gen/a.ts',
    );
  });

  test('POSIX 原样返回，不误伤文件名里合法的 `\\`', () => {
    expect(toPortableRelative('scripts/_scratch/verify.ts', '/')).toBe(
      'scripts/_scratch/verify.ts',
    );
    // macOS / Linux 上文件名可以合法包含反斜杠 —— 不能一刀切替换。
    expect(toPortableRelative('raw/a\\b.json', '/')).toBe('raw/a\\b.json');
  });

  test('落盘的 marker keptScripts 一律是 `/`（无反斜杠）', () => {
    write('scripts/_scratch/fetch.ts', 'x');
    write('scripts/_scratch/deep/run.py', 'x');
    runWorkspaceHygiene({ root, since: SINCE_PAST() });

    const marker = join(root, 'scripts/_scratch', CLEANABLE_MARKER);
    const parsed = JSON.parse(readFileSync(marker, 'utf-8'));
    expect(parsed.keptScripts).toEqual(
      expect.arrayContaining(['scripts/_scratch/fetch.ts', 'scripts/_scratch/deep/run.py']),
    );
    for (const p of parsed.keptScripts as string[]) {
      expect(p).not.toContain('\\');
    }
  });
});

describe('项目名净化', () => {
  test('普通名 / 中文名原样保留', () => {
    expect(sanitizeProjectName('demo')).toBe('demo');
    expect(sanitizeProjectName('短视频混剪智能体')).toBe('短视频混剪智能体');
  });

  test('分隔符被替换（不产生子目录）', () => {
    expect(sanitizeProjectName('a/b')).toBe('a_b');
    expect(sanitizeProjectName('a\\b')).toBe('a_b');
    expect(sanitizeProjectName('c:d')).toBe('c_d');
  });

  test('⭐ 危险输入的结果不含分隔符 / `..` / 前导点', () => {
    for (const raw of ['../../etc', '..', '../..', './x', '...', 'a/../b']) {
      const out = sanitizeProjectName(raw);
      expect(out).not.toContain('/');
      expect(out).not.toContain('\\');
      expect(out).not.toContain('..');
      expect(out.startsWith('.')).toBe(false);
      expect(out.length).toBeGreaterThan(0);
    }
  });

  test('空 / 纯空白 / 纯点 ⇒ unnamed', () => {
    expect(sanitizeProjectName('')).toBe('unnamed');
    expect(sanitizeProjectName('   ')).toBe('unnamed');
    expect(sanitizeProjectName('.')).toBe('unnamed');
  });

  test('超长截断到 64', () => {
    expect(sanitizeProjectName('x'.repeat(200)).length).toBe(64);
  });

  test('⭐ 净化后的名字不会逃出 projects/ 目录', () => {
    write('outputs/a.md', 'a');
    const r = runWorkspaceHygiene({
      root,
      since: SINCE_PAST(),
      archiveRoot: space,
      projectName: '../../escape',
    });
    expect(r.archiveSkipped).toBeNull();
    // 归档只能落在 space/projects/ 之内。
    expect(readdirSync(join(space, 'projects')).length).toBe(1);
    expect(existsSync(join(base, 'escape'))).toBe(false);
    expect(existsSync(join(space, 'escape'))).toBe(false);
  });
});

describe('绝不抛错', () => {
  test('root 不存在 ⇒ 记 errors，不抛', () => {
    const r = runWorkspaceHygiene({ root: join(base, 'nope'), since: SINCE_PAST() });
    expect(r.errors.length).toBe(1);
    expect(r.cleanedFiles).toEqual([]);
  });

  test('root 是文件 ⇒ 记 errors，不抛', () => {
    const f = write('plain.txt', 'x');
    const r = runWorkspaceHygiene({ root: f, since: SINCE_PAST() });
    expect(r.errors.length).toBe(1);
  });
});
