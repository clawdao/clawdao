export const SHEET_WIDTH = '480px';

export const IDENTITY_MODES = [
  {
    value: 'basic',
    label: '基础模式',
    description: '使用默认身份配置，适合通用场景',
  },
  {
    value: 'professional',
    label: '专业模式',
    description: '自定义角色身份和背景故事',
  },
  {
    value: 'creative',
    label: '创意模式',
    description: '适合创意写作和角色扮演场景',
  },
];

export const MEMORY_MODES = [
  {
    value: 'short-term',
    label: '短期记忆',
    description: '保留最近对话历史，适合单次会话',
  },
  {
    value: 'long-term',
    label: '长期记忆',
    description: '持久化存储对话记忆，适合长期协作',
  },
  {
    value: 'hybrid',
    label: '混合模式',
    description: '结合短期和长期记忆的优势',
  },
];

export const PRESET_SKILLS = [
  '项目管理',
  '数据分析',
  '编程开发',
  '文案写作',
  '客户服务',
  '市场营销',
  '产品设计',
  '财务管理',
];

export const PRESET_TOOLS = [
  '计算器',
  '日历',
  '文件搜索',
  '网页搜索',
  '代码执行',
  '图表生成',
  'PDF处理',
  '邮件发送',
];