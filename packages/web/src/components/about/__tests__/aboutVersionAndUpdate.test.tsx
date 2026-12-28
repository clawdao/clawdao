/**
 * ⭐⭐⭐ **「关于」弹窗的版本信息 + 更新状态**（v1.0.33 fix-28）。
 *
 * ## 用户实测的现象（2026-10-24）
 *
 * 「当前版本」永远是 **0.0.0**、「最新版本」永远停在 **「获取中…」**，
 * 而**检测更新从来没跑过**（用户原话：「检测更新好像也出现了问题」）。
 *
 * ## 这里守两件事
 *
 * ① **弹窗必须有终态**：任何一次打开，「最新版本」那一行都不许**无限期**
 *    停在「获取中…」⇒ 四态（idle / checking / done / error）都要能渲染出来；
 * ② ⭐ **更新检查不许再被版本号哨兵挡住**（静态守卫）：
 *    `App.tsx` 里**不许**出现 `appVersion === '0.0.0'` 这类闸门
 *    ⇒ 「版本号读不到」不再等于「不许检查更新」。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import React from 'react';

import About from '../About';

const APP_TSX = join(__dirname, '../../../App.tsx');

function renderAbout(props: Partial<React.ComponentProps<typeof About>> = {}) {
  const base: React.ComponentProps<typeof About> = {
    currentVersion: '1.0.33',
    isVersionLoading: false,
    latestVersion: null,
    latestCheckState: 'done',
    updateCheckError: null,
    onClose: () => {},
    onOpenLink: () => {},
  };
  return render(<About {...base} {...props} />);
}

describe('⭐「关于」弹窗 —— 版本信息行', () => {
  it('⭐⭐ 显示真实版本号', () => {
    renderAbout({ currentVersion: '1.0.33' });
    expect(screen.getByText('1.0.33')).toBeTruthy();
  });

  it('⭐⭐⭐ 读不到版本号 ⇒ 显示「未知」，**绝不显示 0.0.0**', () => {
    renderAbout({ currentVersion: null, isVersionLoading: false });
    expect(screen.getByText('未知')).toBeTruthy();
    expect(screen.queryByText('0.0.0')).toBeNull();
  });

  it('⭐ 版本号还在读 ⇒ 显示「读取中…」', () => {
    renderAbout({ currentVersion: null, isVersionLoading: true });
    expect(screen.getByText('读取中…')).toBeTruthy();
  });
});

describe('⭐「关于」弹窗 —— 最新版本行的四态', () => {
  it('⭐⭐ checking ⇒ 「获取中…」', () => {
    renderAbout({ latestCheckState: 'checking' });
    expect(screen.getByText('获取中...')).toBeTruthy();
  });

  it('⭐⭐ idle ⇒ 「尚未检查」（不是「获取中…」！）', () => {
    renderAbout({ latestCheckState: 'idle' });
    expect(screen.getByText('尚未检查')).toBeTruthy();
    expect(screen.queryByText('获取中...')).toBeNull();
  });

  it('⭐⭐ done + 无新版本 ⇒ 「已是最新」', () => {
    renderAbout({ latestCheckState: 'done', latestVersion: null });
    expect(screen.getByText('已是最新')).toBeTruthy();
  });

  it('⭐⭐ done + 有新版本 ⇒ 显示版本号', () => {
    renderAbout({ latestCheckState: 'done', latestVersion: '1.0.40' });
    expect(screen.getByText('1.0.40')).toBeTruthy();
  });

  it('⭐⭐⭐ error ⇒ 「检查失败」（不是「获取中…」！）', () => {
    renderAbout({ latestCheckState: 'error', updateCheckError: '网络连接失败' });
    expect(screen.getByText('检查失败')).toBeTruthy();
    expect(screen.queryByText('获取中...')).toBeNull();
  });

  it('⭐⭐ 提供「检查更新」按钮 ⇒ 点得动（重试出口）', () => {
    let clicked = 0;
    renderAbout({ latestCheckState: 'error', onCheckUpdate: () => { clicked += 1; } });
    const btn = screen.getByText('检查更新');
    (btn as HTMLElement).click();
    expect(clicked).toBe(1);
  });
});

describe('⭐ 静态守卫 —— 更新检查不许再被版本号哨兵挡住', () => {
  // ⭐⭐⭐ **静态扫描守卫必须先剥注释**（v1.0.33 fix-26 踩过的坑：
  //   守卫用 `indexOf('session.dispose()')` 命中了**注释里的字面量**
  //   ⇒ 假红）。这里同理：App.tsx 的注释里**故意**写着旧闸门的原文
  //   （作为「为什么删掉它」的说明）⇒ 扫描前必须把注释剥掉。
  const src = readFileSync(APP_TSX, 'utf8');
  const code = src
    .split('\n')
    .map((line) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
      // 行尾注释（避开 URL 里的 // —— 简单按空白切分即可，本仓无此风险）
      const idx = line.indexOf('//');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');

  it('⭐⭐⭐ 代码里不许出现 `appVersion === \'0.0.0\'` 这类闸门', () => {
    // 这道闸门就是「检测更新从来没跑过」的元凶（根因 ③）。
    expect(code).not.toMatch(/appVersion\s*===\s*['"]0\.0\.0['"]/);
    expect(code).not.toMatch(/appVersion\s*!==\s*['"]0\.0\.0['"]/);
  });

  it('⭐⭐ 版本号必须走 `services/appVersion.ts`（原生 IPC 优先）', () => {
    expect(code).toContain("from './services/appVersion'");
    expect(code).toContain('fetchAppVersion(');
    // ⭐ 旧写法（直接 invoke ⇒ 走 gateway ⇒ 启动竞态）不许再出现
    expect(code).not.toMatch(/invoke<[^>]*>\(\s*['"]get_app_version['"]\s*\)/);
  });

  it('⭐⭐ 更新检查的闸门必须是「版本号这次尝试结束了」而不是「版本号读到了」', () => {
    expect(code).toContain('appVersionResolved');
  });
});
