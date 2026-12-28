export type PromptTemplateKey = 'shortHook' | 'speechPolish' | 'formalIntro' | 'productSeed' | 'knowledgeExplain';

export interface PromptTemplate {
  key: PromptTemplateKey;
  label: string;
  description: string;
  instruction: string;
}

export const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    key: 'shortHook',
    label: '短视频钩子',
    description: '强化开头 3 秒吸引力，适合短视频平台。',
    instruction: '请把文本改写成短视频口播稿：开头 3 秒有强钩子，句子短，节奏快，保留核心事实。',
  },
  {
    key: 'speechPolish',
    label: '口播精简',
    description: '去除书面表达，变成自然口语。',
    instruction: '请把文本润色为自然流畅的口播稿：减少书面语，保留重点，语气亲切可信。',
  },
  {
    key: 'formalIntro',
    label: '正式介绍',
    description: '适合企业、产品和项目说明。',
    instruction: '请把文本改写成正式清晰的介绍稿：结构完整，逻辑清楚，表达专业。',
  },
  {
    key: 'productSeed',
    label: '带货种草',
    description: '突出痛点、卖点和行动引导。',
    instruction: '请把文本改写成产品种草口播稿：先说痛点，再给卖点和使用场景，结尾包含自然行动引导。',
  },
  {
    key: 'knowledgeExplain',
    label: '知识讲解',
    description: '适合课程、科普和教程。',
    instruction: '请把文本改写成知识讲解稿：先提出问题，再分点解释，最后总结关键结论。',
  },
];

export function buildPolishPrompt(template: PromptTemplate, text: string): string {
  return `${template.instruction}\n\n要求：\n- 不要添加无法从原文推出的事实\n- 输出只包含改写后的正文\n- 保持适合直接语音合成的口播节奏\n\n原文：\n${text}`;
}
