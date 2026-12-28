/**
 * 提示词落地与变量解析单测（v1.0.32 / plan 069）
 *
 * 重点：提示词是 6 类里唯一**没有文件形态**的资产，
 * 所以它的「装」全靠这几个纯函数 —— 没有文件可验，逻辑必须钉死。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractVariables, fillVariables } from '../promptLibrary';
import { readPrompt, importPromptSnapshot } from '../promptImport';

// localStore 走 Tauri plugin，测试环境不可用 —— 打桩
vi.mock('../../store', () => ({
  localStore: {
    getItem: vi.fn().mockResolvedValue(null),
    setItem: vi.fn().mockResolvedValue(undefined),
    removeItem: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../promptLibrary', async () => {
  const actual = await vi.importActual<typeof import('../promptLibrary')>('../promptLibrary');
  return {
    ...actual,
    saveUserPrompt: vi.fn(),
    copyPromptToClipboard: vi.fn().mockResolvedValue(true),
    listUserPrompts: vi.fn().mockResolvedValue([]),
  };
});

const { saveUserPrompt, copyPromptToClipboard } = await import('../promptLibrary');

const snap = (payload: unknown, type = 'prompt') => ({
  snapshotVersion: '1.0' as const,
  assetType: type as any,
  name: '小红书爆款标题',
  payload,
});

beforeEach(() => {
  vi.clearAllMocks();
  (saveUserPrompt as any).mockResolvedValue({
    ok: true,
    replaced: false,
    message: '已存进我的提示词库「小红书爆款标题」',
  });
  (copyPromptToClipboard as any).mockResolvedValue(true);
});

describe('变量解析', () => {
  it('解析 {{变量}}', () => {
    expect(extractVariables('主题：{{topic}}，读者：{{audience}}')).toEqual([
      'topic',
      'audience',
    ]);
  });

  it('容忍空格与重复', () => {
    expect(extractVariables('{{a}} {{ a }} {{b}}')).toEqual(['a', 'b']);
  });

  it('无变量返回空数组', () => {
    expect(extractVariables('就一段普通文本')).toEqual([]);
  });

  it('单层花括号不是变量', () => {
    expect(extractVariables('{topic} 和 {{nested}}')).toEqual(['nested']);
  });
});

describe('变量填充', () => {
  it('替换已填的，保留未填的（用户看得见还差什么）', () => {
    const out = fillVariables('主题={{topic}} 读者={{audience}}', { topic: 'Rust' });
    expect(out).toContain('主题=Rust');
    expect(out).toContain('{{audience}}'); // 没填的保留原样
  });

  it('空字符串视为未填', () => {
    expect(fillVariables('{{a}}', { a: '' })).toBe('{{a}}');
  });
});

describe('readPrompt', () => {
  it('类型不符直接拒', () => {
    const { problems } = readPrompt(snap({ prompt: 'x' }, 'template'));
    expect(problems[0]).toContain('不是提示词');
  });

  it('正文为空被拒 —— 否则会存一条空模板进库', () => {
    const { problems } = readPrompt(snap({ prompt: '   ' }));
    expect(problems[0]).toContain('没有 prompt 文本');
  });

  it('缺 title 时用快照名兜底', () => {
    const { prompt } = readPrompt(snap({ prompt: '正文' }));
    expect(prompt?.title).toBe('小红书爆款标题');
  });
});

describe('提示词落地', () => {
  it('存库 + 复制，且带变量清单回给调用方', async () => {
    const r = await importPromptSnapshot(
      snap({ title: '标题生成', prompt: '主题：{{topic}}' }),
      '标题生成',
      'uuid-1',
    );
    expect(r.ok).toBe(true);
    expect(r.variables).toEqual(['topic']);
    expect(saveUserPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ originUuid: 'uuid-1', source: 'market' }),
    );
  });

  it('代用户填值是**不允许**的 —— 落地只存原文', async () => {
    await importPromptSnapshot(snap({ prompt: '主题：{{topic}}' }), 'x', 'u');
    // 存进去的必须是**带 {{}} 的原文**，不是被填过一次的
    expect((saveUserPrompt as any).mock.calls[0][0].prompt).toBe('主题：{{topic}}');
  });

  it('复制失败不否定这次导入（已经存进库了）', async () => {
    (copyPromptToClipboard as any).mockResolvedValue(false);
    const r = await importPromptSnapshot(snap({ prompt: '正文' }), 'x');
    expect(r.ok).toBe(true);
    expect(r.message).toContain('复制到剪贴板失败');
  });

  it('存库抛错 → 明确失败，不谎报成功', async () => {
    (saveUserPrompt as any).mockRejectedValue(new Error('磁盘满'));
    const r = await importPromptSnapshot(snap({ prompt: '正文' }), 'x');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('磁盘满');
  });

  it('同一 uuid 再次导入由 saveUserPrompt 幂等处理', async () => {
    (saveUserPrompt as any).mockResolvedValue({
      ok: true,
      replaced: true,
      message: '已更新我的模板',
    });
    const r = await importPromptSnapshot(snap({ prompt: 'v2' }), 'x', 'same-uuid');
    expect(r.replaced).toBe(true);
    expect(r.message).toContain('已更新');
  });
});