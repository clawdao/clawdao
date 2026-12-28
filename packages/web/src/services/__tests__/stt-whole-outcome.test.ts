/**
 * services/__tests__/stt-whole-outcome.test.ts —— 整段重转写结果 → 状态映射
 *
 * 抽出来的原因：`useSTT.ts` 卡在 800 行硬阈值；且这段映射分支多
 * （纯标点丢弃 / 体积超限 / 换用备选 / 失败兜底），抽成纯函数才能直接验。
 */
import { describe, it, expect } from 'vitest';
import { resolveWholeSuccess, resolveWholeFailure } from '../stt-whole-outcome';

describe('resolveWholeSuccess —— 整段重转写成功', () => {
  it('O1 ⭐ 正常文本 ⇒ 最终文本原样给出，不产生多余提示', () => {
    const out = resolveWholeSuccess({ text: '当前的项目是openmotion。' });
    expect(out.finalTranscript).toBe('当前的项目是openmotion。');
    expect(out.statusMessage).toBe('');
    expect(out.notice).toBeNull();
  });

  it('O2 ⭐ 纯标点（SenseVoice 对噪声的输出）⇒ 丢弃', () => {
    const out = resolveWholeSuccess({ text: '。' });
    expect(out.finalTranscript).toBe('');
    expect(out.statusMessage).toBe('未检测到语音');
    expect(out.notice).toBeNull();
  });

  it('O3 ⭐ 候选链降级 ⇒ 告诉用户换用了哪个方案', () => {
    const out = resolveWholeSuccess({ text: '你好。', usedLabel: '云端识别' });
    expect(out.finalTranscript).toBe('你好。');
    expect(out.notice).toBe('已切换到云端识别完成识别');
  });

  it('O4 ⭐ 体积超限兜底 ⇒ 提示优先于「换用方案」', () => {
    const out = resolveWholeSuccess({
      text: '实时文本。',
      usedLabel: '云端识别',
      fallback: 'too-large',
    });
    expect(out.finalTranscript).toBe('实时文本。');
    expect(out.notice).toContain('录音较长');
  });
});

describe('resolveWholeFailure —— 整段重转写失败', () => {
  it('O5 ⭐ 有实时分段 ⇒ 兜底文本顶上来，并告诉用户发生了降级', () => {
    const out = resolveWholeFailure({
      fallbackText: '我们先去吃饭，然后回家。',
      statusMessage: '识别失败',
    });
    expect(out.finalTranscript).toBe('我们先去吃饭，然后回家。');
    expect(out.statusMessage).toBe('识别失败');
    expect(out.notice).toContain('实时识别文本');
  });

  it('O6 ⭐ 没有任何分段 ⇒ 不凭空造文本、不产生降级提示', () => {
    const out = resolveWholeFailure({ fallbackText: '', statusMessage: '识别失败' });
    expect(out.finalTranscript).toBe('');
    expect(out.notice).toBeNull();
  });
});
