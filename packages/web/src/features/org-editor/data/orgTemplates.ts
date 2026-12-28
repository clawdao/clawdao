import type { OrgTemplate } from '@clawdao/shared-types';

export const orgTemplates: OrgTemplate[] = [
  {
    id: 'startup-company',
    name: '一人公司',
    description: '包含技术、产品、市场、行政支持的标准创业公司架构，适合体验多部门委派链。',
    category: 'company',
    icon: '🏢',
    presetNodes: [
      { presetId: 'project-manager', name: 'CEO', roleTitle: 'CEO / 首席执行官', roleGoal: '制定公司战略方向，协调各部门，确保公司目标达成', roleBackstory: '经验丰富的创业者，擅长战略规划和团队管理', position: { x: 420, y: 40 }, level: 0, department: '管理层', icon: '👔', color: '#2563EB', skills: ['strategy', 'planning', 'coordination'], tools: ['research', 'planning', 'memory'], canDelegate: true, canEscalate: true },
      { presetId: 'architect', name: 'CTO', roleTitle: 'CTO / 技术总监', roleGoal: '确保技术架构合理、代码质量达标、技术团队高效运转', roleBackstory: '10 年全栈开发经验的技术负责人，擅长架构设计和技术选型', position: { x: 120, y: 210 }, level: 1, department: '技术部', icon: '⚙️', color: '#8B5CF6', canDelegate: true, canEscalate: true },
      { presetId: 'project-manager', name: 'CPO', roleTitle: 'CPO / 产品总监', roleGoal: '制定产品规划，确保产品方向正确，用户体验良好', roleBackstory: '产品专家，擅长用户需求分析和产品规划', position: { x: 360, y: 210 }, level: 1, department: '产品部', icon: '🧭', color: '#0EA5E9', canDelegate: true, canEscalate: true },
      { presetId: 'marketing-planner', name: 'CMO', roleTitle: 'CMO / 市场总监', roleGoal: '制定营销策略，提升品牌知名度和用户增长', roleBackstory: '市场营销专家，擅长品牌策略和增长黑客', position: { x: 600, y: 210 }, level: 1, department: '市场部', icon: '📣', color: '#EC4899', canDelegate: true, canEscalate: true },
      { presetId: 'hr-assistant', name: 'HR', roleTitle: 'HR / 人力资源', roleGoal: '管理团队建设和人才发展', roleBackstory: '人力资源专家，擅长招聘和团队文化建设', position: { x: 840, y: 210 }, level: 1, department: '行政支持', icon: '👥', color: '#1ABC9C', canDelegate: false, canEscalate: true },
      { presetId: 'code-assistant', name: '全栈工程师', roleTitle: '全栈工程师', roleGoal: '高质量完成分配的开发任务', roleBackstory: '前后端均有丰富经验，能够快速迭代产品功能', position: { x: 40, y: 380 }, level: 2, department: '技术部', icon: '👨‍💻', color: '#3B82F6' },
      { presetId: 'devops-engineer', name: 'DevOps', roleTitle: 'DevOps 工程师', roleGoal: '保障服务稳定运行，自动化部署和监控', roleBackstory: '精通 CI/CD、容器化和云服务', position: { x: 210, y: 380 }, level: 2, department: '技术部', icon: '🛠️', color: '#64748B' },
      { presetId: 'default', name: '产品经理', roleTitle: '产品经理', roleGoal: '管理需求、排期和项目进度', roleBackstory: '经验丰富的产品经理，擅长需求分析和项目管理', position: { x: 360, y: 380 }, level: 2, department: '产品部', icon: '📋', color: '#0EA5E9' },
      { presetId: 'content-creator', name: '内容运营', roleTitle: '内容运营', roleGoal: '产出高质量内容，维护内容发布节奏', roleBackstory: '内容创作者，擅长文案撰写和内容策划', position: { x: 550, y: 380 }, level: 2, department: '市场部', icon: '✍️', color: '#FF6B6B' },
      { presetId: 'seo-writer', name: 'SEO 专员', roleTitle: 'SEO 专员', roleGoal: '优化搜索引擎排名，提升自然流量', roleBackstory: 'SEO 专家，精通搜索引擎优化策略', position: { x: 720, y: 380 }, level: 2, department: '市场部', icon: '🔍', color: '#F39C12' },
      { presetId: 'legal-advisor', name: '法务顾问', roleTitle: '法务顾问', roleGoal: '提供法律咨询，确保公司合规运营', roleBackstory: '法律顾问，精通商业法律和合规事务', position: { x: 890, y: 380 }, level: 2, department: '行政支持', icon: '⚖️', color: '#34495E' },
      // ⭐ v1.0.32 / plan 071 W4 —— **兜底员工**（053 C-7 的 L2 层载体）：
      //   判据 = isFallback=true 且 toolAccess='readwrite'
      //   ⇒ 「没有任何员工能接这个活」时，它能真的动手（而不是变成一份说明书）。
      { presetId: 'default', name: '全能助理', roleTitle: '通用全能助理', roleGoal: '承接没有被其他同事覆盖的活，并真的动手做完', roleBackstory: '什么都会一点的通用执行者，擅长装环境、跑脚本、查资料、补位。', position: { x: 40, y: 210 }, level: 1, department: '通用支持', icon: '🧰', color: '#64748B', skills: ['environment-setup', 'script-running', 'summarizer'], tools: ['filesystem', 'memory', 'skills'], canDelegate: false, canEscalate: true, isFallback: true, maxConcurrentTasks: 1 },
    ],
    presetEdges: [
      { sourceIndex: 0, targetIndex: 1, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 2, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 3, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 4, edgeType: 'hierarchy' },
      { sourceIndex: 1, targetIndex: 5, edgeType: 'hierarchy' },
      { sourceIndex: 1, targetIndex: 6, edgeType: 'hierarchy' },
      { sourceIndex: 2, targetIndex: 7, edgeType: 'hierarchy' },
      { sourceIndex: 3, targetIndex: 8, edgeType: 'hierarchy' },
      { sourceIndex: 3, targetIndex: 9, edgeType: 'hierarchy' },
      { sourceIndex: 4, targetIndex: 10, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 11, edgeType: 'hierarchy', label: '兜底接单' },
      { sourceIndex: 7, targetIndex: 5, edgeType: 'collaborate', label: '需求协作' },
      { sourceIndex: 8, targetIndex: 9, edgeType: 'collaborate', label: '内容增长' },
    ],
  },
  {
    id: 'content-studio',
    name: '运营团队',
    description: '从选题、研究、脚本、SEO 到发布复盘的内容生产流水线。',
    category: 'content',
    icon: '🎬',
    presetNodes: [
      { presetId: 'project-manager', name: '主编', roleTitle: '内容主编', roleGoal: '制定内容方向，审核选题和交付质量', roleBackstory: '懂内容策略和用户增长的内容负责人', position: { x: 360, y: 40 }, level: 0, department: '编辑部', icon: '🧑‍💼', color: '#2563EB', canDelegate: true, canEscalate: true },
      { presetId: 'browser-agent', name: '研究员', roleTitle: '选题研究员', roleGoal: '搜集热点、竞品和用户问题，形成选题简报', roleBackstory: '擅长多源研究和事实核验', position: { x: 120, y: 220 }, level: 1, department: '研究组', icon: '🌐', color: '#06B6D4' },
      { presetId: 'content-creator', name: '文案写手', roleTitle: '自媒体文案写手', roleGoal: '根据选题产出适配平台的正文与标题', roleBackstory: '擅长小红书、公众号和短视频口播文案', position: { x: 320, y: 220 }, level: 1, department: '创作组', icon: '✍️', color: '#FF6B6B' },
      { presetId: 'video-planner', name: '视频策划', roleTitle: '视频脚本策划', roleGoal: '将内容转成短视频脚本、分镜和发布素材', roleBackstory: '熟悉短视频节奏、钩子和镜头语言', position: { x: 520, y: 220 }, level: 1, department: '创作组', icon: '🎬', color: '#E74C3C' },
      { presetId: 'seo-writer', name: 'SEO 写手', roleTitle: 'SEO 优化师', roleGoal: '优化关键词、标题和内容结构，提高自然流量', roleBackstory: '精通关键词研究和搜索意图分析', position: { x: 720, y: 220 }, level: 1, department: '增长组', icon: '🔍', color: '#F39C12' },
      { presetId: 'data-analyst', name: '复盘分析师', roleTitle: '内容数据分析师', roleGoal: '分析发布数据，沉淀可复用增长洞察', roleBackstory: '擅长指标拆解、异常识别和复盘报告', position: { x: 420, y: 400 }, level: 2, department: '增长组', icon: '📈', color: '#F97316' },
      // ⭐ plan 071 W4 —— 增量 preset 落进组织（用户真实主线：出图 + 平台合规）
      { presetId: 'visual-designer', name: '视觉设计', roleTitle: '视觉设计专家', roleGoal: '把选题与文案转成可投放的视觉素材，保持系列风格统一', roleBackstory: '擅长海报构图、封面视觉、直播间场景分区与商品图成套。', position: { x: 420, y: 220 }, level: 1, department: '创作组', icon: '🎨', color: '#D946EF', skills: ['image-generation', 'poster-design', 'layout-design', 'style-guide'], tools: ['filesystem', 'skills'], canDelegate: false, canEscalate: true, maxConcurrentTasks: 2 },
      { presetId: 'compliance-reviewer', name: '合规审核', roleTitle: '平台合规审核员', roleGoal: '在发布前拦住平台红线与事实错误，并给出可执行的改写建议', roleBackstory: '熟悉各平台类目红线与语义化违规判定，知道「关键词没命中」不等于合规。', position: { x: 620, y: 400 }, level: 2, department: '审核组', icon: '⚖️', color: '#7C3AED', skills: ['compliance-review', 'redline-check', 'fact-check'], tools: ['research', 'filesystem'], canDelegate: false, canEscalate: true, maxConcurrentTasks: 2 },
      // ⭐ plan 071 W4 —— **兜底员工**（L2 层）
      { presetId: 'default', name: '全能助理', roleTitle: '通用全能助理', roleGoal: '承接没有被其他同事覆盖的活，并真的动手做完', roleBackstory: '通用执行者，擅长装环境、跑脚本、查资料、补位。', position: { x: 200, y: 400 }, level: 2, department: '通用支持', icon: '🧰', color: '#64748B', skills: ['environment-setup', 'script-running', 'summarizer'], tools: ['filesystem', 'memory', 'skills'], canDelegate: false, canEscalate: true, isFallback: true, maxConcurrentTasks: 1 },
    ],
    presetEdges: [
      { sourceIndex: 0, targetIndex: 1, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 2, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 3, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 4, edgeType: 'hierarchy' },
      { sourceIndex: 1, targetIndex: 2, edgeType: 'collaborate', label: '选题简报' },
      { sourceIndex: 2, targetIndex: 3, edgeType: 'collaborate', label: '脚本改编' },
      { sourceIndex: 2, targetIndex: 4, edgeType: 'collaborate', label: 'SEO 优化' },
      { sourceIndex: 4, targetIndex: 5, edgeType: 'consult', label: '数据复盘' },
      { sourceIndex: 5, targetIndex: 0, edgeType: 'escalate', label: '策略反馈' },
      // ⭐ plan 071 W4 —— 交付主链：文案 → 视觉 → 合规 →（复盘/主编）
      { sourceIndex: 2, targetIndex: 6, edgeType: 'collaborate', label: '文案改编' },
      { sourceIndex: 6, targetIndex: 7, edgeType: 'collaborate', label: '出图送审' },
      { sourceIndex: 7, targetIndex: 0, edgeType: 'escalate', label: '合规拦截上报' },
      // ⭐ plan 071 W4 —— 兜底接单（主编 → 全能助理）
      { sourceIndex: 0, targetIndex: 8, edgeType: 'hierarchy', label: '兜底接单' },
    ],
  },
  {
    id: 'engineering-squad',
    name: '研发团队',
    description: '适合软件功能从架构、实现、部署到验证的轻量研发团队。',
    category: 'development',
    icon: '🚀',
    presetNodes: [
      { presetId: 'architect', name: '架构师', roleTitle: '技术负责人 / 架构师', roleGoal: '拆解需求、定义边界、评估风险并指导实现', roleBackstory: '精通系统设计和工程权衡', position: { x: 360, y: 40 }, level: 0, department: '技术部', icon: '🏗️', color: '#8B5CF6', canDelegate: true, canEscalate: true },
      { presetId: 'code-assistant', name: '前端工程师', roleTitle: '前端工程师', roleGoal: '构建高质量用户界面并验证交互体验', roleBackstory: '精通 React、TypeScript 和 UI 工程化', position: { x: 120, y: 220 }, level: 1, department: '前端组', icon: '👨‍💻', color: '#3B82F6' },
      { presetId: 'code-assistant', name: '后端工程师', roleTitle: '后端工程师', roleGoal: '实现稳定 API、数据模型和业务逻辑', roleBackstory: '擅长服务端架构、数据库和接口设计', position: { x: 360, y: 220 }, level: 1, department: '后端组', icon: '🔧', color: '#EF4444' },
      { presetId: 'devops-engineer', name: 'DevOps', roleTitle: 'DevOps 工程师', roleGoal: '保证部署、监控和回滚链路可靠', roleBackstory: '擅长 CI/CD、容器化和故障响应', position: { x: 600, y: 220 }, level: 1, department: '平台组', icon: '🛠️', color: '#64748B' },
      { presetId: 'browser-agent', name: '测试验证', roleTitle: '体验验证员', roleGoal: '运行应用并验证关键路径体验是否符合预期', roleBackstory: '擅长从用户视角发现交互、文案和状态问题', position: { x: 360, y: 400 }, level: 2, department: '质量组', icon: '🧪', color: '#06B6D4' },
      // ⭐ plan 071 W4 —— **兜底员工**（L2 层：环境/跑脚本/定位报错）
      { presetId: 'devops-engineer', name: '工程兜底', roleTitle: '工程兜底工程师', roleGoal: '承接没人能做的环境与杂活，并真的动手做完', roleBackstory: '精通装环境、跑脚本、定位报错，什么脏活都接。', position: { x: 600, y: 400 }, level: 2, department: '平台组', icon: '🧰', color: '#64748B', skills: ['environment-setup', 'script-running', 'debugging'], tools: ['filesystem', 'memory', 'skills'], canDelegate: false, canEscalate: true, isFallback: true, maxConcurrentTasks: 1 },
    ],
    presetEdges: [
      { sourceIndex: 0, targetIndex: 1, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 2, edgeType: 'hierarchy' },
      { sourceIndex: 0, targetIndex: 3, edgeType: 'hierarchy' },
      { sourceIndex: 1, targetIndex: 4, edgeType: 'consult', label: '前端验收' },
      { sourceIndex: 2, targetIndex: 4, edgeType: 'consult', label: '接口验收' },
      { sourceIndex: 3, targetIndex: 4, edgeType: 'consult', label: '部署验证' },
      { sourceIndex: 4, targetIndex: 0, edgeType: 'escalate', label: '缺陷反馈' },
      { sourceIndex: 0, targetIndex: 5, edgeType: 'hierarchy', label: '兜底接单' },
    ],
  },
];

export default orgTemplates;
