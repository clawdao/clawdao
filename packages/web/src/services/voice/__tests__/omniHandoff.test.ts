import { describe, expect, test } from 'vitest';
import { buildCeoHandoffMessage, needsCeoHandoff } from '../omniHandoff';

describe('omniHandoff —— 全双工「需要办事 ⇒ 转交 CEO」判定（plan 197 §32）', () => {
  test('模型表示「办不了」⇒ 转交', () => {
    const replies = [
      '抱歉，我无法帮你查询实时天气。',
      '我没办法直接帮你订机票。',
      '我不能替你打开设置。',
      '我没有联网功能，没办法查到最新的新闻。',
      '这个我做不了，建议你自己去设置页面里操作。',
      '我没有访问外部工具的权限。',
      '请你手动打开应用之后再来告诉我。',
      "I'm sorry, but I cannot access the internet.",
      '嗯，我无法执行这个操作。',
    ];
    for (const reply of replies) {
      expect(needsCeoHandoff(reply), reply).toBe(true);
    }
  });

  test('日常聊天、追问、情绪表达 ⇒ 不转交', () => {
    const replies = [
      '今天聊得很开心，谢谢你！',
      '这个想法很有意思，我无法形容我有多喜欢。',
      '我不能确定你说的是哪一天，你能再说一遍吗？',
      '我无法否认他的观点有一定道理。',
      '别为了这点小事不开心，我们换个话题吧。',
      '好的，那我们继续。',
      '你刚才说的那个地方我听说过，风景特别美。',
      '我不能跟你比，你做得比我好多了。',
      '',
      '嗯',
    ];
    for (const reply of replies) {
      expect(needsCeoHandoff(reply), reply).toBe(false);
    }
  });

  test('转交文案：引用模型原话，并要求 CEO 先复述确认再执行', () => {
    const message = buildCeoHandoffMessage('  抱歉，我无法帮你查询实时天气。  ');
    expect(message).toContain('【语音转交】');
    expect(message).toContain('「抱歉，我无法帮你查询实时天气。」');
    expect(message).toMatch(/先向我复述确认.*确认后再执行/);
  });

  test('转交文案：过长的回复只引用开头', () => {
    const message = buildCeoHandoffMessage('啊'.repeat(500));
    expect(message).toContain('啊'.repeat(200) + '…');
    expect(message).not.toContain('啊'.repeat(201));
  });
});
