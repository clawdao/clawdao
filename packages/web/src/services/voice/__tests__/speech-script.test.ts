/**
 * services/voice/__tests__/speech-script.test.ts
 *
 * 守的是**「CEO 的 Markdown 回复能被念出来」**这条契约。
 *
 * ⭐ 判别力说明：这些用例不是「字符串在不在」的断言，而是**逐条钉住**每个
 * Markdown 结构被规整成什么 —— 任何一条规则被改坏，对应用例立刻转红。
 */
import { describe, it, expect } from 'vitest';
import { toSpeechScript, DEFAULT_SPEECH_SCRIPT_MAX_CHARS } from '../speech-script';

describe('toSpeechScript —— Markdown 回复 → 可朗读文本', () => {
  it('S1 ⭐ 标题 / 列表 / 强调符号被剥掉，文字保留', () => {
    const { text } = toSpeechScript('# 步骤\n\n- 先读配置\n- 再调用接口\n\n**重点**：必须先备份');
    expect(text).toBe('步骤\n先读配置\n再调用接口\n重点：必须先备份');
  });

  it('S2 ⭐ 围栏代码块被删除并计数（念代码没有意义）', () => {
    const result = toSpeechScript('好的，我来改。\n\n```ts\nconst x = 1;\n# 注释\n```\n\n改完了。');
    expect(result.droppedCodeBlocks).toBe(1);
    expect(result.text).not.toContain('const x');
    // ⭐ 围栏内的 `#` 不能漏出来变成标题（处理顺序：先摘代码块）。
    expect(result.text).not.toContain('#');
    expect(result.text).toContain('好的，我来改。');
    expect(result.text).toContain('改完了。');
  });

  it('S3 ⭐ 表格被删除并计数（连续表格行算一组）', () => {
    const result = toSpeechScript('结果如下：\n\n| 名称 | 值 |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\n以上。');
    expect(result.droppedTables).toBe(1);
    expect(result.text).not.toContain('|');
    expect(result.text).toContain('结果如下：');
    expect(result.text).toContain('以上。');
  });

  it('S4 ⭐ 图片删除并计数；链接保留文字、丢掉 URL', () => {
    const result = toSpeechScript('看这张图 ![架构图](a.png) ，详情见 [设计文档](https://example.com/doc) 。');
    expect(result.droppedImages).toBe(1);
    expect(result.text).not.toContain('a.png');
    expect(result.text).not.toContain('!架构图');
    expect(result.text).toContain('设计文档');
    expect(result.text).not.toContain('https://');
  });

  it('S5 ⭐ 行内代码保留内容（`config.json` 要能念）', () => {
    const { text } = toSpeechScript('请先读取 `config.json` 再继续');
    expect(text).toBe('请先读取 config.json 再继续');
  });

  it('S6 ⭐ 下划线标识符不被破坏（snake_case 不能被当成强调）', () => {
    const { text } = toSpeechScript('字段名是 user_name 和 max_retry_count');
    expect(text).toBe('字段名是 user_name 和 max_retry_count');
  });

  it('S7 ⭐ 删除线 / HTML 标签 / 引用 / 分割线被剥掉', () => {
    const { text } = toSpeechScript('> 引用一句\n\n---\n\n~~旧的~~ 说法 <b>加粗</b>');
    expect(text).not.toContain('>');
    expect(text).not.toContain('---');
    expect(text).not.toContain('~~');
    expect(text).not.toContain('<b>');
    expect(text).toContain('引用一句');
    expect(text).toContain('旧的');
    expect(text).toContain('加粗');
  });

  it('S8 ⭐ 有序列表保留序号（念出来是「第 N 条」的自然顺序）', () => {
    const { text } = toSpeechScript('1. 打开设置\n2. 选择模型');
    expect(text).toBe('1. 打开设置\n2. 选择模型');
  });

  it('S9 ⭐ 超长回复在**句子边界**截断，并标记 truncated', () => {
    const long = '第一句话。'.repeat(200);
    const result = toSpeechScript(long, { maxChars: 50 });
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(50);
    // ⭐ 不能停在半句：结尾必须是句末标点。
    expect(result.text.endsWith('。')).toBe(true);
  });

  it('S10 ⭐ 未超长 ⇒ 不截断', () => {
    const result = toSpeechScript('短回复。');
    expect(result.truncated).toBe(false);
    expect(result.text).toBe('短回复。');
    expect(DEFAULT_SPEECH_SCRIPT_MAX_CHARS).toBeGreaterThan(0);
  });

  it('S11 ⭐ 空输入 / 纯空白 / 纯代码 ⇒ 空播报稿但计数正确', () => {
    expect(toSpeechScript('').text).toBe('');
    expect(toSpeechScript('   \n\n  ').text).toBe('');
    const onlyCode = toSpeechScript('```\nfoo\n```');
    expect(onlyCode.text).toBe('');
    expect(onlyCode.droppedCodeBlocks).toBe(1);
  });

  it('S12 ⭐ 空白被规整（连续空行压成一行，行内多空格压平）', () => {
    const { text } = toSpeechScript('第一段\n\n\n\n第二段    有多余空格');
    expect(text).toBe('第一段\n第二段 有多余空格');
  });
});
