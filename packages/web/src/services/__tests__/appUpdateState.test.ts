/**
 * 更新状态机的纯规则 —— 「一次只能有一个下载」这个不变量的**前端那一半**。
 *
 * ── 用户实测现场（2026-11-13） ──────────────────────────────────────────
 *   ① 点「检查更新」⇒ 弹窗 ⇒ 开始下载（4%）；
 *   ② 点空白 ⇒ **弹窗关了，下载还在后台跑**（界面毫无提示）；
 *   ③ 再点「检查更新」⇒ **又发起一次下载**；
 *   ④ ⇒ **两个真实下载流**同时发进度事件，界面只有**一个**进度条
 *      ⇒ 百分比与进度条**互相踩**（数字乱跳）。
 *
 * ── 这里钉三件事 ──────────────────────────────────────────────────────────
 *
 * ① **行为级**：在途下载期间，**任何**检查结论都不得覆盖当前状态；
 * ② **行为级**：下载入口只在 `available` 态开，其它状态一律不动；
 * ③ **源码级**：`App.tsx` 的 `runCheck` 里**不得**出现无条件的检查结论写入
 *    （那正是「保护形同虚设」的成因），且下载必须走共享入口。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../../test-utils/stripSourceComments';
import {
  isUpdateDownloadActive,
  preserveInFlightDownload,
  applyUpdateCheckOutcome,
  beginDownload,
  updateMenuPresentation,
  type UpdateCheckOutcome,
} from '../appUpdateState';
import type { UpdateStatus } from '../appUpdate';

const DOWNLOADING: UpdateStatus = { state: 'downloading', version: '1.0.34', percent: 4 };
const DOWNLOADED: UpdateStatus = { state: 'downloaded', version: '1.0.34' };
const AVAILABLE: UpdateStatus = { state: 'available', version: '1.0.34' };
const IDLE: UpdateStatus = { state: 'idle' };

const ALL_OUTCOMES: UpdateCheckOutcome[] = [
  { type: 'checking' },
  { type: 'unavailable', message: '连不上' },
  { type: 'error', kind: 'other', message: '坏了' },
  { type: 'upToDate' },
  { type: 'skipped', version: '1.0.34' },
  { type: 'available', version: '1.0.34' },
];

describe('isUpdateDownloadActive', () => {
  it('downloading / downloaded 都算「这一轮还没完」', () => {
    expect(isUpdateDownloadActive(DOWNLOADING)).toBe(true);
    expect(isUpdateDownloadActive(DOWNLOADED)).toBe(true);
  });

  it('其它状态都不算', () => {
    expect(isUpdateDownloadActive(IDLE)).toBe(false);
    expect(isUpdateDownloadActive(AVAILABLE)).toBe(false);
    expect(isUpdateDownloadActive({ state: 'upToDate' })).toBe(false);
  });
});

describe('applyUpdateCheckOutcome —— 在途下载不被任何检查结论覆盖', () => {
  for (const outcome of ALL_OUTCOMES) {
    it(`下载中 ⇒ 「${outcome.type}」不覆盖当前状态`, () => {
      // 破坏①：把 `isUpdateDownloadActive(current)` 那道判断删掉 ⇒ 本条会红。
      //   那正是原 bug：`runCheck` 开头那句保护被后面几处无条件写入冲掉。
      expect(applyUpdateCheckOutcome(DOWNLOADING, outcome)).toBe(DOWNLOADING);
    });
  }

  it('已下载待重启 ⇒ 也不被覆盖（否则用户以为还没下载，又点一次）', () => {
    expect(applyUpdateCheckOutcome(DOWNLOADED, { type: 'available', version: '1.0.35' }))
      .toBe(DOWNLOADED);
  });

  it('不在途时 ⇒ 正常应用结论', () => {
    expect(applyUpdateCheckOutcome(IDLE, { type: 'checking' })).toEqual({ state: 'checking' });
    expect(applyUpdateCheckOutcome(IDLE, { type: 'upToDate' })).toEqual({ state: 'upToDate' });
    expect(applyUpdateCheckOutcome(IDLE, { type: 'skipped', version: '1.0.34' })).toEqual({
      state: 'skipped',
      version: '1.0.34',
    });
    expect(applyUpdateCheckOutcome(IDLE, { type: 'unavailable', message: '连不上' })).toEqual({
      state: 'unavailable',
      message: '连不上',
    });
    expect(
      applyUpdateCheckOutcome(IDLE, { type: 'error', kind: 'other', message: '坏了' }),
    ).toEqual({ state: 'error', kind: 'other', message: '坏了' });
    expect(
      applyUpdateCheckOutcome(IDLE, { type: 'available', version: '1.0.34', notes: 'n', pubDate: 'p' }),
    ).toEqual({ state: 'available', version: '1.0.34', notes: 'n', pubDate: 'p' });
  });

  it('preserveInFlightDownload 与 applyUpdateCheckOutcome 是同一条规则', () => {
    // 两条导出不得漂移 ⇒ 一份真相源。
    for (const outcome of ALL_OUTCOMES) {
      const next = { state: 'upToDate' } as UpdateStatus;
      expect(preserveInFlightDownload(DOWNLOADING, next)).toBe(
        applyUpdateCheckOutcome(DOWNLOADING, outcome),
      );
    }
  });
});

describe('beginDownload —— 下载入口只在 available 态开', () => {
  it('available ⇒ 进入 downloading', () => {
    expect(beginDownload(AVAILABLE)).toEqual({
      state: 'downloading',
      version: '1.0.34',
      percent: 0,
    });
  });

  it('⚠️ 已在下载 ⇒ 不得重置进度（否则进度条跳回 0）', () => {
    expect(beginDownload(DOWNLOADING)).toBe(DOWNLOADING);
  });

  it('⚠️ 已下载待重启 ⇒ 不得重置（那会让用户以为要重下）', () => {
    expect(beginDownload(DOWNLOADED)).toBe(DOWNLOADED);
  });

  it('其它状态 ⇒ 不动', () => {
    expect(beginDownload(IDLE)).toBe(IDLE);
    expect(beginDownload({ state: 'upToDate' })).toEqual({ state: 'upToDate' });
  });
});

describe('updateMenuPresentation —— 下载中必须有提示', () => {
  it('下载中 ⇒ 显示进度 + 只开弹窗（不重新检查）', () => {
    const p = updateMenuPresentation({ state: 'downloading', version: '1.0.34', percent: 4 });
    expect(p.label).toContain('正在下载');
    expect(p.label).toContain('4');
    expect(p.busy).toBe(true);
    expect(p.action).toBe('open-progress');
  });

  it('已下载待重启 ⇒ 提示待重启 + 只开弹窗', () => {
    const p = updateMenuPresentation(DOWNLOADED);
    expect(p.busy).toBe(true);
    expect(p.action).toBe('open-progress');
  });

  it('有新版本 ⇒ 「有新版本」+ 走检查', () => {
    const p = updateMenuPresentation(AVAILABLE);
    expect(p.label).toBe('有新版本');
    expect(p.hasUpdate).toBe(true);
    expect(p.action).toBe('check');
  });

  it('其它 ⇒ 「检查更新」', () => {
    expect(updateMenuPresentation(IDLE).label).toBe('检查更新');
    expect(updateMenuPresentation(IDLE).action).toBe('check');
  });
});

// ── 源码级守卫 ────────────────────────────────────────────────────────────

const WEB_SRC = path.resolve(__dirname, '..', '..');

function readAppSrc(): string {
  // ⭐ 先剥注释再匹配 —— 否则注释里举的例子会让判据恒绿
  //   （本仓教训：读源码的守卫必须先剥注释再匹配）。
  return stripSourceComments(
    readFileSync(path.join(WEB_SRC, 'App.tsx'), 'utf8'),
  );
}

/** 抠出一个 `const X = useCallback(...)` 的顶层片段。 */
function extractHook(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = useCallback`);
  expect(start, `App.tsx 里找不到 ${name}`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(start);
  const end = rest.indexOf('\n  const ');
  return end === -1 ? rest : rest.slice(0, end);
}

describe('⭐ 源码级守卫：App.tsx 的更新流程不得绕开共享规则', () => {
  it('runCheck 里不得有无条件的「检查结论」写入', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    // 破坏②：把某处写回 `setUpdateStatus({ state: 'available', … })` ⇒ 本条会红。
    //   那正是「保护形同虚设」的形态。
    expect(fn).not.toMatch(
      /setUpdateStatus\(\s*\{\s*state:\s*'(checking|upToDate|available|unavailable|skipped|error)'/,
    );
  });

  it('runCheck 的每一处状态写入都走 applyUpdateCheckOutcome', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    // ⚠️ 用**计数**而不是逐块匹配：`setUpdateStatus((prev) =>` 后面可能换行，
    //   逐块 startsWith 判据太脆（第一版就是这么写的 ⇒ 判据本身是错的）。
    //   ⇒ 计数式：6 个检查结论（checking / unavailable / error / upToDate /
    //     skipped / available）+ 1 个「开始下载」= **7** 处写入。
    //   破坏②：把某处写回无条件写入 ⇒ 计数对不上 ⇒ 本条会红。
    const writes = (fn.match(/setUpdateStatus\(/g) ?? []).length;
    const viaOutcome = (fn.match(/applyUpdateCheckOutcome\(/g) ?? []).length;
    const viaBegin = (fn.match(/\bbeginDownload\b/g) ?? []).length;
    expect(viaOutcome, '检查结论必须全部走 applyUpdateCheckOutcome').toBe(6);
    expect(viaBegin, '开始下载必须走 beginDownload').toBe(1);
    expect(writes, 'runCheck 的状态写入处数与共享函数的使用处数必须对上').toBe(
      viaOutcome + viaBegin,
    );
  });

  it('handleDownloadUpdate 必须走共享的下载入口，且不得自己调 downloadAppUpdate', () => {
    const fn = extractHook(readAppSrc(), 'handleDownloadUpdate');
    // 破坏③：把 `await startUpdateDownload()` 换回 `await downloadAppUpdate()`
    //   ⇒ 本条会红（那会绕过单飞闸门）。
    expect(fn).toMatch(/await startUpdateDownload\(\)/);
    expect(fn).not.toMatch(/downloadAppUpdate\(\)/);
    expect(fn).toMatch(/setUpdateStatus\(beginDownload\)/);
  });

  it('handleCheckUpdate 在下载中不得发起新的检查', () => {
    const fn = extractHook(readAppSrc(), 'handleCheckUpdate');
    // 破坏④：删掉 `if (isUpdateDownloadActive(updateStatus)) return;` ⇒ 本条会红。
    expect(fn).toMatch(/isUpdateDownloadActive/);
  });

  it('菜单项必须用共享的呈现判定（不得自己判 available）', () => {
    const src = readAppSrc();
    expect(src).toMatch(/updateMenuPresentation\(updateStatus\)/);
  });

  it('⭐ 自动下载与手动下载必须共用同一个单飞入口', () => {
    const src = readAppSrc();
    const start = src.indexOf('const startUpdateDownload = useCallback');
    expect(start, '找不到 startUpdateDownload').toBeGreaterThanOrEqual(0);
    // 单飞闸门必须是**同步**置位的（连点两下也只能进一次）。
    expect(src).toMatch(/updateDownloadInFlightRef\.current = true/);
    // 下载完成后必须释放闸门，否则用户再也点不了下载。
    expect(src).toMatch(/updateDownloadInFlightRef\.current = false/);
  });
});
