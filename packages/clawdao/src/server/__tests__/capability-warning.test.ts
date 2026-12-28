/**
 * capability-warning.test.ts — plan 064 fail-loud regression guard.
 *
 * `promptEmployee` injects a `<system-warning>` block at the top of
 * the LLM prompt when the pre-prompt re-pin fails. Without it, the LLM
 * silently accepts "model does not support images" / stripped image
 * blocks as a capability limit and tells the user "I can't see the
 * image" — masking an agent-server env drift bug. See plan 064 §0.
 *
 * This test exercises the pure builder `buildCapabilityDriftWarning`
 * (extracted to src/capability-warning.ts) so the format is locked in:
 *   1. The block is identifiable by the `<system-warning ...>` tag.
 *   2. It carries pin vs session-model provenance so the LLM can
 *      self-diagnose.
 *   3. It says "ENV issue, NOT capability limit" loud enough that the
 *      LLM stops pretending it can't see.
 *   4. Trailing whitespace + \n\n markers are stable so prompt
 *      concatenation is safe.
 */
import { describe, expect, test } from 'bun:test';
import {
  buildCapabilityDriftWarning,
  buildImageInputMismatchWarning,
  isImageInputDropped,
  type CapabilityDrift,
  type ImageInputMismatch,
} from '../capability-warning';

const SAMPLE_DRIFT: CapabilityDrift = {
  pinProvider: 'minimax-cn',
  pinName: 'MiniMax-M3',
  currentProvider: 'deepseek',
  currentId: 'deepseek-v4-flash',
  currentBaseUrl: 'https://api.deepseek.com/v1',
};

describe('buildCapabilityDriftWarning — plan 064 fail-loud format', () => {
  test('starts with a <system-warning> tag so the LLM (and future parsers) can identify it', () => {
    const out = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    expect(out.startsWith('<system-warning source="clawdao-runtime" level="error">')).toBe(true);
  });

  test('carries pin + session-model provenance', () => {
    const out = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    expect(out).toContain('minimax-cn/MiniMax-M3');
    expect(out).toContain('deepseek/deepseek-v4-flash');
  });

  test('explicitly says "ENV issue, NOT capability limit" so the LLM stops blaming its own training', () => {
    const out = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    expect(out).toContain('agent-server ENV issue');
    expect(out).toContain('NOT a model capability limit');
    // The exact phrasing from the 2026-09-20 user-reported symptom — the
    // LLM must see this string verbatim to be steered correctly.
    expect(out).toContain('"model does not support images"');
  });

  test('handles missing current model fields with "?" placeholders (early-session drift)', () => {
    const out = buildCapabilityDriftWarning({
      pinProvider: 'minimax-cn',
      pinName: 'MiniMax-M3',
      // currentProvider / currentId / currentBaseUrl all undefined
    });
    expect(out).toContain('?/?');
    // Should NOT throw on undefined values — that's the regression
    // guard for the bug where the failure path left `current` undefined
    // and the inline string used `undefined` in the output.
    expect(out).not.toContain('[object Object]');
    expect(out).not.toContain('undefined');
  });

  test('ends with `</system-warning>` + trailing \\n\\n so prompt concat is safe', () => {
    const out = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    expect(out.endsWith('</system-warning>\n\n')).toBe(true);
    // Stable for string concat as `${warning}${rest}` without extra
    // newline padding.
    expect(out.includes('\n\n<system-warning')).toBe(false);
  });

  test('is pure — same input → byte-identical output (no Date.now / env reads)', () => {
    const a = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    const b = buildCapabilityDriftWarning(SAMPLE_DRIFT);
    expect(a).toBe(b);
  });
});
/**
 * ⭐⭐⭐ 2026-12（用户批注 #3 / #4）—— 图片进不了模型时**必须响**，且顺序要对。
 *
 * 现场链路（用户截图）：
 * ```
 * 上传图片 → 会话落在纯文本模型 → SDK 把 image blocks 静默换成
 * "(image omitted: model does not support images)" → read 工具返回
 * "[Current model does not support images…]" → 模型自己猜下一步：
 *   试 image-understanding 技能（pip install requests）
 *   → 没装 Python（批注 3：这条其实是对的）
 *   → 才想到用密钥调外部视觉模型（批注 4：这才是最先进大模型的一步）
 * ```
 * 顺序反了，而且用户完全看不到「为什么我看不到图」。
 */
describe('isImageInputDropped — 与 SDK downgradeUnsupportedImages 同口径', () => {
  test('没带图 ⇒ 永不报警（避免噪音）', () => {
    expect(isImageInputDropped(['text'], 0)).toBe(false);
    expect(isImageInputDropped(undefined, 0)).toBe(false);
  });

  test('声明纯文本 + 有图 ⇒ 会被丢（报警）', () => {
    expect(isImageInputDropped(['text'], 1)).toBe(true);
    expect(isImageInputDropped([], 2)).toBe(true);
  });

  test('声明含 image ⇒ 不丢（不报警）', () => {
    expect(isImageInputDropped(['text', 'image'], 3)).toBe(false);
  });

  test('模态未知（undefined）⇒ 不报警（SDK 自己会兜底，报错只是噪音）', () => {
    expect(isImageInputDropped(undefined, 1)).toBe(false);
  });
});

describe('buildImageInputMismatchWarning — 说事实 + 给正确顺序', () => {
  const MISMATCH: ImageInputMismatch = {
    provider: 'deepseek',
    modelId: 'deepseek-flash',
    imageCount: 2,
    inputModalities: ['text'],
  };

  test('与 drift 块同格式契约（可被同一套解析器认出）', () => {
    const out = buildImageInputMismatchWarning(MISMATCH);
    expect(out.startsWith('<system-warning source="clawdao-runtime" level="warn">')).toBe(true);
    expect(out.endsWith('</system-warning>\n\n')).toBe(true);
  });

  test('带上模型 + 模态 + 张数（模型能自查，不靠猜）', () => {
    const out = buildImageInputMismatchWarning(MISMATCH);
    expect(out).toContain('deepseek/deepseek-flash');
    expect(out).toContain('[text]');
    expect(out).toContain('2 张图');
  });

  test('⭐ 明确「不要假装看到了图」（比 drift 块更强，因为这次确实没图）', () => {
    const out = buildImageInputMismatchWarning(MISMATCH);
    expect(out).toContain('不要假装看到了图');
  });

  test('⭐ 兜底顺序：直调已配置密钥的视觉模型 → 换模型 → 最后才装脚本（批注 #4 定稿）', () => {
    // ⭐ v1.0.39 用户批注 #4：「改用密钥调用视觉模型才真正的走进大模型，这一步能否
    //   直接调用，而不是兜底，1/2/3 其实都是给这条兜底的才对」
    //   ⇒ 旧断言（换模型 > 视觉技能 > 装环境）逐字保留在 git 历史里；
    //   新顺序：**直调视觉模型排第一**，装本地脚本永远最后。
    const out = buildImageInputMismatchWarning(MISMATCH);
    const iDirect = out.indexOf('视觉模型直接读图');
    const iSwitch = out.indexOf('换一个声明支持图片输入');
    const iEnv = out.indexOf('装/跑脚本环境');
    expect(iDirect).toBeGreaterThan(-1);
    expect(iSwitch).toBeGreaterThan(iDirect);
    expect(iEnv).toBeGreaterThan(iSwitch);
    // 「不要先装环境」这句必须还在（它是用户抱怨的那条反向行为）
    expect(out).toContain('不要先装环境');
  });

  test('⭐ 已配置的视觉模型会被写进兜底第一名（不用模型自己猜调哪个）', () => {
    const out = buildImageInputMismatchWarning({
      ...MISMATCH,
      visionModels: [
        { provider: 'minimax-cn', id: 'MiniMax-M3.1-Flash' },
        { provider: 'deepseek', id: 'deepseek-flash' },
      ],
    });
    expect(out).toContain('minimax-cn/MiniMax-M3.1-Flash');
    expect(out).toContain('deepseek/deepseek-flash');
  });

  test('没有已配置的视觉模型 ⇒ 提示“先去设置里配一个”（仍排在装脚本之前）', () => {
    const out = buildImageInputMismatchWarning({ ...MISMATCH, visionModels: [] });
    expect(out).toContain('设置 → 模型');
    expect(out.indexOf('设置 → 模型')).toBeLessThan(out.indexOf('装/跑脚本环境'));
  });

  test('⚠️ 不写任何具体技能 id / 模型名（§1：不得硬编码）', () => {
    // 「已配置的视觉模型」只能来自真实配置（`visionModels`），不许在文案里写死。
    const out = buildImageInputMismatchWarning(MISMATCH);
    expect(out).not.toContain('image-understanding');
    expect(out).not.toContain('dashscope');
    expect(out).not.toContain('python');
    // 「可调哪个视觉模型」只能来自真实配置 ⇒ 不传 `visionModels` 时不得出现任何模型名。
    const withoutProvenance = out.split('\n').filter((ln) => !ln.includes('deepseek/deepseek-flash')).join('\n');
    expect(withoutProvenance).not.toContain('minimax');
    expect(withoutProvenance).not.toContain('deepseek');
  });

  test('缺字段用 `?` 占位，不吐 undefined', () => {
    const out = buildImageInputMismatchWarning({ imageCount: 1 });
    expect(out).toContain('?/?');
    expect(out).not.toContain('undefined');
  });

  test('模态未知时如实说「未知」', () => {
    const out = buildImageInputMismatchWarning({ imageCount: 1, inputModalities: undefined });
    expect(out).toContain('未知');
  });

  test('纯函数（同入同出）', () => {
    expect(buildImageInputMismatchWarning(MISMATCH)).toBe(buildImageInputMismatchWarning(MISMATCH));
  });
});
