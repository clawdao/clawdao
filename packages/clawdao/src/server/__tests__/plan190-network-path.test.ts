/**
 * plan190-network-path.test.ts — v1.0.39 / plan 190 ⑤
 * **网络路径识别与提示**（选错工作目录 ⇒ 当场可见）。
 *
 * ## 真机取证（本测试的判据来源）
 *
 * 用户派工落在 `Z:/Documents/projects/Hub/clawdao`，而真正要改的代码在
 * `C:/Projects/clawdao` ⇒ **两个独立克隆** ⇒ 派工跑在了没人要的副本上。
 *
 * `net use` 实测：`Y: → \\Mac\ClawDao`、`Z: → \\Mac\Home`（Parallels 共享文件夹）
 * ⇒ 网络盘 ⇒ `git status` **60~63s**（本地 <1s）、`grep -rn` 撞 **300s** 超时被砍。
 *
 * ## 覆盖
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | T5-1 | UNC 路径 ⇒ **一定**是网络路径（不需要探测） |
 * | T5-2 | Windows 映射盘 ⇒ 探得出；本地盘 ⇒ 不误报 |
 * | T5-3 | POSIX 路径 ⇒ 判不了 ⇒ **不误报**（宁可漏报不误报） |
 * | T5-4 | 提示文案：**在哪慢 / 慢多少 / 怎么改** 三件都要有 |
 * | T5-5 | 接线守卫：system prompt 与派工回话**都要**带上提示 |
 * | T5-6 | ⭐ 行为级：派工回话的 note = 冲突说明 **+** 网络盘提醒（不互相覆盖） |
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  composeDispatchNote,
  isMappedNetworkDrive,
  isNetworkPath,
  networkPathDispatchNote,
  networkPathNotice,
  parseWindowsNetUseOutput,
} from '../network-path';

const SERVER_DIR = join(import.meta.dir, '..');

/**
 * ⭐⭐⭐ **真机 `net use` 的原始输出**（2026-12-13 实采）。
 *
 * ⚠️⚠️ 注意 **Status 列是空的**（不是 `OK`）—— 这就是第一版探测器栽的地方：
 *   只认 `OK` 开头 ⇒ 本机的 Parallels 共享盘一个都没认出来 ⇒ 提示**静默失效**。
 */
const REAL_NET_USE_OUTPUT = [
  'New connections will be remembered.',
  '',
  '',
  'Status       Local     Remote                    Network',
  '',
  '-------------------------------------------------------------------------------',
  '             Y:        \\\\Mac\\ClawDao             Parallels Shared Folders',
  '             Z:        \\\\Mac\\Home                Parallels Shared Folders',
  'The command completed successfully.',
  '',
].join('\r\n');

/** 真机映射盘（`net use` 实测）。 */
const PARALLELS_Z = 'Z:\\Documents\\projects\\Hub\\clawdao';
const PARALLELS_Y = 'Y:\\ClawDao';

/** 假探测器：只有 Z: / Y: 是网络盘。 */
const probe = (drive: string): boolean => drive.toUpperCase() === 'Z' || drive.toUpperCase() === 'Y';

/* ------------------------------------------------------------------ T5-1 */

describe('T5-1 —— UNC 路径 ⇒ 一定是网络路径', () => {
  test('⭐⭐⭐ `\\\\host\\share` 形态一律判为网络路径（不需要探测）', () => {
    expect(isNetworkPath('\\\\Mac\\Home\\Documents', () => false)).toBe(true);
    expect(isNetworkPath('//Mac/Home/Documents', () => false)).toBe(true);
  });

  test('⭐⭐ UNC ⇒ 不许因为探测器说「不是」就放过', () => {
    // 探测器只管**映射盘**；UNC 是硬事实。
    expect(isNetworkPath('\\\\Mac\\Home', () => false)).toBe(true);
  });
});

/* ------------------------------------------------------------------ T5-2 */

describe('T5-2 —— Windows 映射盘 ⇒ 探得出；本地盘不误报', () => {
  test('⭐⭐⭐ ⭐ 真机 `net use` 输出（Status 列为**空**）⇒ Y:/Z: 都要认出来', () => {
    const drives = parseWindowsNetUseOutput(REAL_NET_USE_OUTPUT);
    expect(drives.has('Y:')).toBe(true);
    expect(drives.has('Z:')).toBe(true);
    // ⭐ 口径：解析结果的盘符**带冒号** ⇒ 查询也必须带冒号
    //   （第一版查 `Y`、存 `Y:` ⇒ 永远查不到 ⇒ 探测器恒 false ⇒ 提示静默失效）。
    expect(isMappedNetworkDrive('Z', REAL_NET_USE_OUTPUT)).toBe(true);
    expect(isMappedNetworkDrive('Y', REAL_NET_USE_OUTPUT)).toBe(true);
    expect(isMappedNetworkDrive('C', REAL_NET_USE_OUTPUT)).toBe(false);
  });

  test('⭐⭐ Status 列为 `OK` 的形态也要认（两种形态都得认）', () => {
    const okOutput = [
      'Status  Local     Remote                    Network',
      '----  ---------- ------------------------------------------',
      'OK     Y:        \\\\Mac\\ClawDao             Parallels Shared Folders',
    ].join('\r\n');
    expect(isMappedNetworkDrive('Y', okOutput)).toBe(true);
    expect(isMappedNetworkDrive('C', okOutput)).toBe(false);
  });

  test('⭐⭐ 头部 / 分隔线 / 结尾说明**不许**被当成映射盘', () => {
    const drives = parseWindowsNetUseOutput(REAL_NET_USE_OUTPUT);
    expect(drives.size).toBe(2);
    expect(drives.has('S:')).toBe(false);
  });

  test('⭐⭐⭐ 真机的 Z:（Parallels 共享文件夹）⇒ 判为网络路径', () => {
    expect(isNetworkPath(PARALLELS_Z, probe)).toBe(true);
    expect(isNetworkPath(PARALLELS_Y, probe)).toBe(true);
  });

  test('⭐⭐⭐ 本地盘 C: ⇒ **不**判为网络路径（不许误报）', () => {
    expect(isNetworkPath('C:\\Projects\\clawdao', probe)).toBe(false);
  });

  test('⭐⭐ 探测器抛错 ⇒ 判为「不是」（宁可漏报不误报）', () => {
    expect(
      isNetworkPath('C:\\Projects\\clawdao', () => {
        throw new Error('probe failed');
      }),
    ).toBe(false);
  });

  test('⭐⭐ 空 / 未定义 ⇒ 不是网络路径', () => {
    expect(isNetworkPath(undefined, probe)).toBe(false);
    expect(isNetworkPath('', probe)).toBe(false);
    expect(isNetworkPath(null, probe)).toBe(false);
  });
});

/* ------------------------------------------------------------------ T5-3 */

describe('T5-3 —— POSIX 路径判不了 ⇒ 不误报', () => {
  test('⭐⭐ macOS / Linux 的普通路径 ⇒ 一律「不是网络路径」', () => {
    expect(isNetworkPath('/Users/devuser/Documents/projects/Hub/clawdao', probe)).toBe(false);
    expect(isNetworkPath('/home/user/repo', probe)).toBe(false);
  });
});

/* ------------------------------------------------------------------ T5-4 */

describe('T5-4 —— 提示文案：慢在哪 / 慢多少 / 怎么改', () => {
  test('⭐⭐⭐ 长提示（system prompt 用）必须三件齐全', () => {
    const text = networkPathNotice(PARALLELS_Z, probe);
    expect(text).toContain('网络盘');
    expect(text).toContain('60~63s'); // 慢多少
    expect(text).toContain('git grep'); // 怎么改
    expect(text).toContain('git ls-files');
    expect(text).toContain('只跑受影响的那几个文件');
  });

  test('⭐⭐⭐ 短提示（派工回话用）必须点明「网络盘」与替代命令', () => {
    const text = networkPathDispatchNote(PARALLELS_Z, probe);
    expect(text).toContain('网络盘');
    expect(text).toContain('git grep');
  });

  test('⭐⭐ 本地盘 ⇒ **不出提示**（不许给无关目录添噪音）', () => {
    expect(networkPathNotice('C:\\Projects\\clawdao', probe)).toBe('');
    expect(networkPathDispatchNote('C:\\Projects\\clawdao', probe)).toBe('');
  });
});

/* ------------------------------------------------------------------ T5-5 */

describe('T5-5 —— 接线守卫（提示必须真的进到模型看得到的地方）', () => {
  test('⭐⭐⭐ system prompt 必须带网络盘提示', () => {
    const code = readFileSync(join(SERVER_DIR, 'pi-runtime.ts'), 'utf-8');
    expect(code).toContain('networkPathNotice');
    // ⭐ 提示必须拼进 **effSystemPrompt**（不然拼在别处等于没接）。
    expect(code).toContain('networkPathHint');
    expect(code).toMatch(/effSystemPrompt[\s\S]{0,400}networkPathHint/);
  });

  test('⭐⭐⭐ 派工回话必须带网络盘提醒', () => {
    const code = readFileSync(join(SERVER_DIR, 'extensions', 'dispatch-to-employee.ts'), 'utf-8');
    expect(code).toContain('composeDispatchNote');
  });
});

/* ------------------------------------------------------------------ T5-6 */

describe('T5-6 —— ⭐ 行为级：派工回话的 note = 冲突说明 + 网络盘提醒', () => {
  test('⭐⭐⭐ 网络盘 ⇒ 冲突说明**与**网络盘提醒都在（不互相覆盖）', () => {
    const note = composeDispatchNote('已按你的授权，在「X」执行。', PARALLELS_Z, probe);
    expect(note).toContain('已按你的授权');
    expect(note).toContain('网络盘');
  });

  test('⭐⭐ 本地盘 ⇒ 只有冲突说明（不多话）', () => {
    const note = composeDispatchNote('已按你的授权，在「X」执行。', 'C:\\Projects\\clawdao', probe);
    expect(note).toContain('已按你的授权');
    expect(note).not.toContain('网络盘');
  });

  test('⭐⭐ 没有冲突说明 ⇒ 只剩网络盘提醒', () => {
    const note = composeDispatchNote('', PARALLELS_Z, probe);
    expect(note).toContain('网络盘');
    expect(note).not.toContain('  ');
  });

  test('⭐⭐ 两者都没有 ⇒ 空串（不许渲染 undefined）', () => {
    expect(composeDispatchNote('', 'C:\\Projects\\clawdao', probe)).toBe('');
    expect(composeDispatchNote(undefined, undefined, probe)).toBe('');
  });
});
