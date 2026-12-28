/**
 * mediaArtifacts.test.ts — v1.0.33 / plan 078 · 纯函数守卫
 *
 * 守三件事（G1 / G2 / G3）：
 *   G1 派生：只留媒体 kind（image/svg/video/audio），去重、保序
 *   G2 路径：绝对路径原样 / `file://` 剥协议 / 相对路径给**候选列表**（不猜）
 *   G3 闸门：超过体积上限就不内联
 *
 * ⭐ 为什么这些必须是**纯函数**：内联预览与「产物」胶囊共用同一份派生
 *   （`deriveArtifactsFromToolCalls`）⇒ 一旦这里漂移，胶囊与内联预览就会
 *   各说各话（用户会看到「胶囊说有 3 个文件，消息里只有 1 张图」）。
 */
import { describe, expect, it } from 'vitest';
import {
  canInlineMedia,
  deriveMediaArtifacts,
  formatMediaSize,
  INLINE_MEDIA_LIMITS,
  isLocalMediaSrc,
  resolveMediaPathCandidates,
} from '../mediaArtifacts';
import type { ToolCallEntry } from '../types';

function call(name: string, args: unknown, id = 't1'): ToolCallEntry {
  return {
    id,
    name,
    args,
    startedAt: '2026-10-24T00:00:00.000Z',
    status: 'done',
  };
}

describe('G1 · deriveMediaArtifacts —— 只留媒体、去重、保序', () => {
  it('只保留媒体 kind（.md / .yaml / .ts 被排除）', () => {
    const media = deriveMediaArtifacts([
      call('write', { path: '/a/poster.png' }, 't1'),
      call('write', { path: '/a/notes.md' }, 't2'),
      call('write', { path: '/a/conf.yaml' }, 't3'),
      call('write', { path: '/a/clip.mp4' }, 't4'),
      call('write', { path: '/a/voice.mp3' }, 't5'),
    ]);
    expect(media.map((m) => m.path)).toEqual([
      '/a/poster.png',
      '/a/clip.mp4',
      '/a/voice.mp3',
    ]);
    expect(media.map((m) => m.kind)).toEqual(['image', 'video', 'audio']);
  });

  it('SVG 归入 image（浏览器能直接渲染）', () => {
    const media = deriveMediaArtifacts([call('write', { path: '/a/logo.svg' })]);
    expect(media).toEqual([{ path: '/a/logo.svg', kind: 'image' }]);
  });

  it('同一路径只留一次（write 之后再 edit 不重复）', () => {
    const media = deriveMediaArtifacts([
      call('write', { path: '/a/poster.png' }, 't1'),
      call('edit', { path: '/a/poster.png' }, 't2'),
    ]);
    expect(media).toHaveLength(1);
  });

  it('工具调用不是 done ⇒ 不产出（文件可能还没落盘）', () => {
    const running: ToolCallEntry = { ...call('write', { path: '/a/poster.png' }), status: 'running' };
    expect(deriveMediaArtifacts([running])).toEqual([]);
  });

  it('真实 agent 的参数形状（path 而不是 file_path）也认', () => {
    // 取证：~/ClawDao/sessions/ceo/*.jsonl 里 write 的 args 是 {"path": "<绝对路径>"}
    const media = deriveMediaArtifacts([call('write', { path: '/Users/x/outputs/poster/v8.png' })]);
    expect(media).toHaveLength(1);
  });
});

describe('G2 · resolveMediaPathCandidates —— 不猜路径', () => {
  it('绝对路径 ⇒ 只有一个候选，就是它本身', () => {
    expect(resolveMediaPathCandidates('/Users/x/a.png', ['/base'])).toEqual(['/Users/x/a.png']);
  });

  it('file:// 协议被剥掉', () => {
    expect(resolveMediaPathCandidates('file:///Users/x/a.png')).toEqual(['/Users/x/a.png']);
  });

  it('percent-encoded 路径先解码（marked 的 XSS 防护会编码 src）', () => {
    expect(resolveMediaPathCandidates('/Users/x/%E6%B5%8B%E8%AF%95.png')).toEqual([
      '/Users/x/测试.png',
    ]);
  });

  it('相对路径 ⇒ 候选列表（当前应用路径 → 空间根），不返回单值', () => {
    const candidates = resolveMediaPathCandidates('outputs/poster/a.png', [
      '/app',
      '/space',
    ]);
    expect(candidates).toEqual(['/app/outputs/poster/a.png', '/space/outputs/poster/a.png']);
  });

  it('相对路径 + 没有基准 ⇒ 空（宁可不显示，也不指向错文件）', () => {
    expect(resolveMediaPathCandidates('outputs/a.png', [])).toEqual([]);
  });

  it('~ 开头 ⇒ 原样交给 sidecar 展开', () => {
    expect(resolveMediaPathCandidates('~/ClawDao/a.png')).toEqual(['~/ClawDao/a.png']);
  });
});

describe('G3 · canInlineMedia —— 体积闸门', () => {
  it('上限内可内联', () => {
    expect(canInlineMedia('image', 1024)).toBe(true);
    expect(canInlineMedia('video', INLINE_MEDIA_LIMITS.video)).toBe(true);
  });

  it('超上限不可内联', () => {
    expect(canInlineMedia('image', INLINE_MEDIA_LIMITS.image + 1)).toBe(false);
    expect(canInlineMedia('video', INLINE_MEDIA_LIMITS.video + 1)).toBe(false);
  });

  it('拿不到真实体积（<= 0）⇒ 不内联（不赌一把读大文件）', () => {
    expect(canInlineMedia('image', 0)).toBe(false);
    expect(canInlineMedia('image', -1)).toBe(false);
  });
});

describe('辅助判定', () => {
  it('远程 / 内联 URL 不当作本地文件', () => {
    expect(isLocalMediaSrc('https://example.com/a.png')).toBe(false);
    expect(isLocalMediaSrc('blob:mock/x')).toBe(false);
    expect(isLocalMediaSrc('data:image/png;base64,AAA')).toBe(false);
    expect(isLocalMediaSrc('/Users/x/a.png')).toBe(true);
  });

  it('体积格式化可读', () => {
    expect(formatMediaSize(0)).toBe('未知大小');
    expect(formatMediaSize(1024)).toBe('1.0 KB');
    expect(formatMediaSize(15 * 1024 * 1024)).toBe('15 MB');
  });
});
