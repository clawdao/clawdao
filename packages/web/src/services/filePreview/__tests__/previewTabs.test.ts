/**
 * 文件预览标签页偏好 —— 纯函数守卫（v1.0.33 / fix-51）。
 *
 * 这些函数是三个消费者（settings / reducer / 设置面板）的**唯一来源**，
 * 所以每条归一规则都要钉住：
 *   - 旧持久化数据（没有 filePreview / 只有一半字段）⇒ 补默认值；
 *   - 上限越界 / NaN ⇒ 夹到 3~30；
 *   - 路径归一：root 内的绝对路径必须变成相对路径（否则同一个文件会开出
 *     两个标签 —— 目录树给相对路径、聊天产物跳转给绝对路径）；
 *   - root 之外的路径**不能**被猜测成相对路径。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILE_PREVIEW_PREFS,
  PREVIEW_TABS_MAX,
  PREVIEW_TABS_MIN,
  clampPreviewMaxTabs,
  normalizeFilePreviewPrefs,
  normalizePreviewPath,
  readFilePreviewPrefs,
} from '../previewTabs';

describe('normalizePreviewPath —— 同一文件只有一个标签 key', () => {
  it('相对路径原样保留', () => {
    expect(normalizePreviewPath('/ws/app', 'docs/a.md')).toBe('docs/a.md');
    expect(normalizePreviewPath('/ws/app', 'a.md')).toBe('a.md');
  });

  it('⭐ root 内的绝对路径 → 相对路径（目录树点开 vs 聊天跳转）', () => {
    expect(normalizePreviewPath('/ws/app', '/ws/app/docs/a.md')).toBe('docs/a.md');
    // 末尾斜杠的 root 也能匹配
    expect(normalizePreviewPath('/ws/app/', '/ws/app/a.md')).toBe('a.md');
    // 文件就是 root 本身（边界）
    expect(normalizePreviewPath('/ws/app', '/ws/app')).toBe('.');
  });

  it('⭐ Windows 反斜杠同样归一', () => {
    expect(normalizePreviewPath('C:\\ws\\app', 'C:\\ws\\app\\docs\\a.md')).toBe('docs/a.md');
  });

  it('root 之外的绝对路径原样保留（不能猜）', () => {
    expect(normalizePreviewPath('/ws/app', '/etc/passwd')).toBe('/etc/passwd');
    expect(normalizePreviewPath('/ws/app', '/ws/application/a.md')).toBe('/ws/application/a.md');
  });

  it('root 为空 / path 为空 ⇒ 原样返回（设置还没加载时的兜底）', () => {
    expect(normalizePreviewPath('', '/abs/a.md')).toBe('/abs/a.md');
    expect(normalizePreviewPath('/ws/app', '')).toBe('');
  });
});

describe('normalizeFilePreviewPrefs —— 旧数据 / 脏数据兜底', () => {
  it('无字段 ⇒ 默认开启，上限 10', () => {
    expect(normalizeFilePreviewPrefs(undefined)).toEqual(DEFAULT_FILE_PREVIEW_PREFS);
    expect(normalizeFilePreviewPrefs(null)).toEqual(DEFAULT_FILE_PREVIEW_PREFS);
    expect(normalizeFilePreviewPrefs('nope')).toEqual(DEFAULT_FILE_PREVIEW_PREFS);
    expect(DEFAULT_FILE_PREVIEW_PREFS.tabsEnabled).toBe(true);
    expect(DEFAULT_FILE_PREVIEW_PREFS.maxTabs).toBe(10);
  });

  it('只写了 tabsEnabled 的中间版本 ⇒ maxTabs 补默认（不是 NaN）', () => {
    const prefs = normalizeFilePreviewPrefs({ tabsEnabled: false });
    expect(prefs).toEqual({ tabsEnabled: false, maxTabs: 10 });
    expect(Number.isFinite(prefs.maxTabs)).toBe(true);
  });

  it('上限夹到 3~30，非法值回落默认', () => {
    expect(clampPreviewMaxTabs(1)).toBe(PREVIEW_TABS_MIN);
    expect(clampPreviewMaxTabs(999)).toBe(PREVIEW_TABS_MAX);
    expect(clampPreviewMaxTabs(7.9)).toBe(7);
    expect(clampPreviewMaxTabs('12')).toBe(12);
    expect(clampPreviewMaxTabs(Number.NaN)).toBe(10);
    expect(clampPreviewMaxTabs(undefined)).toBe(10);
  });

  it('readFilePreviewPrefs 接受「settings 对象 / 整个 state 缺失」两种输入', () => {
    expect(readFilePreviewPrefs(undefined)).toEqual(DEFAULT_FILE_PREVIEW_PREFS);
    expect(readFilePreviewPrefs({ filePreview: { tabsEnabled: false, maxTabs: 5 } })).toEqual({
      tabsEnabled: false,
      maxTabs: 5,
    });
  });
});
