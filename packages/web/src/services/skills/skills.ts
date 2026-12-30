/**
 * 技能服务
 * 维护 ClawDao 内所有技能（系统内置 + src/skills/ 扫描 + 用户安装）的统一注册表。
 *
 * 2026-06-12: 接入 src/skills/ 扫描能力
 * 2026-06-12: 新增 buildSkillCatalog() 用于 LLM 提示词注入
 * 2026-06-13: 合并 SCANNED_SKILLS（由 scripts/generate-skill-catalog.ts 从 SKILL.md 自动生成）
 * 2026-06-13: 移除历史遗留的硬编码技能数组，所有技能源全部来自 src/skills/ 目录的 SKILL.md
 * 2026-06-13: 合并用户技能（来自 `~/.clawdao/skills/`，通过 userSkillService）
 * 2026-06-13: 新增 installUserSkill / updateUserSkill / removeUserSkill 三个 UI 操作接口
 */

import { localStore } from '../store';
import { SCANNED_SKILLS } from './scannedSkills';
import { userSkillService, type UserSkillFile } from './userSkillService';

// 技能基础类型（系统内置 + src/skills/ 扫描 + 用户安装）
export interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  /**
   * ⭐ 唯一真值：是否来自磁盘 `~/.clawdao/skills/`（用户自建 / 导入）。
   *
   * `src/skills/` 下扫描出的仓库自带技能**也可能** `isOfficial:false && isBuiltIn:false`
   * （97 条，id 形如 `clawdao/skills@algorithmic-art`），绝不能据此把它们当成
   * 「我创建的」并送去 `read_user_skill`（sidecar 的 id 校验只允许 `[a-z0-9_-]`）。
   */
  isUserCreated?: boolean;
  updatedAt: number;
  prompt?: string;
  skillPath?: string;
  version?: string;
  category?: string;
  tags?: string[];
}

// 技能分类
export interface SkillCategory {
  id: string;
  name: string;
  name_zh: string;
  name_en: string;
}

// 系统内置技能（最小可用集，作为 src/skills/ 之外的兜底）
const SYSTEM_SKILLS: Skill[] = [
  // 文件系统
  {
    id: 'file-manager',
    name: 'file-manager',
    description: '文件管理器 - 创建、读取、编辑、删除文件和目录，支持批量操作和模式匹配',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'file-system',
    tags: ['文件', '目录', '管理'],
    version: '1.0.0',
  },
  {
    id: 'read-file',
    name: 'read-file',
    description: '读取文件 - 读取文件内容，支持大文件分块读取和编码检测',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'file-system',
    tags: ['读取', '文件'],
    version: '1.0.0',
  },
  {
    id: 'write-file',
    name: 'write-file',
    description: '写入文件 - 创建或更新文件内容，支持目录创建和文件备份',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'file-system',
    tags: ['写入', '文件'],
    version: '1.0.0',
  },
  {
    id: 'glob',
    name: 'glob',
    description: '文件搜索 - 根据模式匹配查找文件，支持 **/*.js, **/*.ts 等 glob 模式',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'file-system',
    tags: ['搜索', '文件'],
    version: '1.0.0',
  },
  {
    id: 'grep',
    name: 'grep',
    description: '内容搜索 - 在文件中搜索指定内容，支持正则表达式和多文件搜索',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'file-system',
    tags: ['搜索', '内容'],
    version: '1.0.0',
  },

  // 浏览器
  {
    id: 'browser-open',
    name: 'browser-open',
    description: '打开浏览器 - 启动浏览器并导航到指定页面，支持隐身模式',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'browser',
    tags: ['浏览器', '打开'],
    version: '1.0.0',
  },
  {
    id: 'browser-screenshot',
    name: 'browser-screenshot',
    description: '页面截图 - 截取当前浏览器页面，支持全屏和区域截图',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'browser',
    tags: ['截图', '浏览器'],
    version: '1.0.0',
  },
  {
    id: 'browser-click',
    name: 'browser-click',
    description: '点击元素 - 模拟鼠标点击页面元素，支持等待和重试',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'browser',
    tags: ['浏览器', '交互'],
    version: '1.0.0',
  },
  {
    id: 'browser-type',
    name: 'browser-type',
    description: '输入文本 - 模拟键盘输入到表单字段，支持清空和特殊按键',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'browser',
    tags: ['浏览器', '输入'],
    version: '1.0.0',
  },

  // AI 能力
  {
    id: 'generate-image',
    name: 'generate-image',
    description: '生成图片 - 使用 AI 生成图片，支持多种风格和尺寸',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'ai',
    tags: ['AI', '图片'],
    version: '1.0.0',
  },
  {
    id: 'summarize',
    name: 'summarize',
    description: '内容摘要 - 对长文本进行摘要提取，支持关键点提取',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'ai',
    tags: ['AI', '摘要'],
    version: '1.0.0',
  },
  {
    id: 'translate',
    name: 'translate',
    description: '翻译 - 将文本翻译成指定语言，支持批量翻译',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'ai',
    tags: ['AI', '翻译'],
    version: '1.0.0',
  },

  // 开发者工具
  {
    id: 'run-shell',
    name: 'run-shell',
    description: '运行命令 - 执行 Shell 命令，支持超时控制和输出捕获',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'developer',
    tags: ['命令行', '执行'],
    version: '1.0.0',
  },
  {
    id: 'code-review',
    name: 'code-review',
    description: '代码审查 - 对代码进行审查并提供改进建议，支持多种语言',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'developer',
    tags: ['代码', '审查'],
    version: '1.0.0',
  },

  // 效率工具
  {
    id: 'web-search',
    name: 'web-search',
    description: '网络搜索 - 执行网络搜索，支持新闻、图片、视频搜索',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'productivity',
    tags: ['搜索', '网络'],
    version: '1.0.0',
  },
  {
    id: 'note-taking',
    name: 'note-taking',
    description: '笔记记录 - 创建和管理笔记，支持分类和标签',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'productivity',
    tags: ['笔记', '记录'],
    version: '1.0.0',
  },
  {
    id: 'schedule',
    name: 'schedule',
    description: '日程管理 - 创建和管理日程安排，支持提醒设置',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'productivity',
    tags: ['日程', '日历'],
    version: '1.0.0',
  },

  // 通讯
  {
    id: 'send-email',
    name: 'send-email',
    description: '发送邮件 - 通过邮件系统发送消息，支持附件和群发',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'communication',
    tags: ['邮件', '发送'],
    version: '1.0.0',
  },
  {
    id: 'send-message',
    name: 'send-message',
    description: '发送消息 - 通过即时通讯平台发送消息，支持多平台',
    enabled: true,
    isOfficial: true,
    isBuiltIn: true,
    updatedAt: Date.now(),
    category: 'communication',
    tags: ['消息', '通讯'],
    version: '1.0.0',
  },
];

// 技能分类（合并 SCANNED_SKILLS 中的所有分类）
const DYNAMIC_CATEGORIES: SkillCategory[] = (() => {
  const cats = new Map<string, SkillCategory>();
  cats.set('all', { id: 'all', name: '全部', name_zh: '全部', name_en: 'All' });
  // 静态分类（保底）
  const staticCats: SkillCategory[] = [
    { id: 'file-system', name: '文件系统', name_zh: '文件系统', name_en: 'File System' },
    { id: 'browser', name: '浏览器', name_zh: '浏览器', name_en: 'Browser' },
    { id: 'ai', name: 'AI 能力', name_zh: 'AI 能力', name_en: 'AI' },
    { id: 'developer', name: '开发者工具', name_zh: '开发者工具', name_en: 'Developer' },
    { id: 'productivity', name: '效率工具', name_zh: '效率工具', name_en: 'Productivity' },
    { id: 'communication', name: '通讯', name_zh: '通讯', name_en: 'Communication' },
  ];
  for (const c of staticCats) cats.set(c.id, c);
  // 从 SCANNED_SKILLS 中提取的动态分类
  const KNOWN: Record<string, string> = {
    'memory': '记忆',
    'mcp': 'MCP 工具',
    'scheduled-tasks': '定时任务',
    'desktop': '桌面操作',
    'plan': '计划',
    'im-channel': '即时通讯',
    'system': '系统',
    'agent-package': 'Agent',
    'skills-management': '技能管理',
    'development': '开发',
    'user-profile': '用户档案',
    'platform': '平台',
    'web-search': '网络搜索',
    'web': 'Web',
    'skill-store': '技能市场',
    'persona': '角色',
    'uncategorized': '其他',
  };
  for (const [id, name_zh] of Object.entries(KNOWN)) {
    if (!cats.has(id)) {
      cats.set(id, { id, name: name_zh, name_zh, name_en: id });
    }
  }
  return Array.from(cats.values());
})();

export const SKILL_CATEGORIES: SkillCategory[] = DYNAMIC_CATEGORIES;

const SKILLS_STORAGE_KEY = 'skills_enabled';

/** 所有技能（来自 src/skills/ 目录的扫描 + 系统内置兜底），按 ID 去重 */
const ALL_SKILLS: Skill[] = (() => {
  const seen = new Set<string>();
  const merged: Skill[] = [];
  // SCANNED_SKILLS 优先（直接由 src/skills/ 下的 SKILL.md 生成，最权威）
  for (const skill of [...SCANNED_SKILLS, ...SYSTEM_SKILLS]) {
    if (!seen.has(skill.id)) {
      seen.add(skill.id);
      merged.push(skill);
    }
  }
  return merged;
})();

/** 注册表变化通知（装/删/启停技能后，让还开着的 UI 重新取一次列表）。 */
export type SkillChangeListener = () => void;

class SkillService {
  private skills: Skill[] = [];
  private initialized = false;
  /** User-installed skills keyed by id (for quick lookup in detail UI). */
  private userSkills: Map<string, UserSkillFile> = new Map();
  /**
   * ⭐ v1.0.33 / fix-47 —— 用户技能加载失败时的**真实原因**。
   *
   * 之前这里只有一句 `console.warn` ⇒ 失败被完全吞掉 ⇒ UI 上表现为
   * 「我明明装了技能，能力列表里却没有，而且没有任何提示」。
   * 现在把原因留在内存里，UI 可以把它显示出来（而不是让人猜）。
   */
  private userSkillsError: string | null = null;
  /** 注册表变化监听器。 */
  private listeners: Set<SkillChangeListener> = new Set();
  /** ⭐ 单飞用的 in-flight Promise（见 `init()`）。 */
  private initPromise: Promise<void> | null = null;

  /**
   * 订阅注册表变化。返回一个取消订阅函数。
   *
   * ⭐ 为什么需要它（fix-47）：`CapabilityDropdown` 在 **mount 时**把
   * `skillService.getSkills()` 拷进自己的 `useState` ⇒ 之后注册表怎么变
   * （用户手工把技能目录拷进 `~/.clawdao/skills/`、市场安装完成、
   * 在「能力 › 技能」里启停）它都不知道 ⇒ **「能力」弹窗里搜不到自装技能**。
   */
  subscribe(listener: SkillChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 通知所有订阅者「注册表变了」。单个监听器抛错不影响其它人。 */
  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (err) {
        console.warn('[SkillService] listener failed:', err);
      }
    }
  }

  /** 用户技能上次加载失败的原因（null = 正常）。 */
  getUserSkillsError(): string | null {
    return this.userSkillsError;
  }

  /**
   * Initialize the skill service. Idempotent: subsequent calls are
   * no-ops once `init` has resolved. Reloading user skills after a
   * runtime install/update/delete goes through `refreshUserSkills()`.
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    // ⭐ 单飞（single-flight）：并发调用只跑一次真正的初始化。
    //   之前 `initialized` 只在**末尾**置位 ⇒ 两个并发调用会把用户技能
    //   合并两遍（列表出现重复项）。
    if (!this.initPromise) {
      this.initPromise = this.doInit().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  /** `init()` 的真正实现（由 `init()` 单飞调度）。 */
  private async doInit(): Promise<void> {
    // Load saved enabled states
    const savedEnabled = await localStore.getItem<Record<string, boolean>>(SKILLS_STORAGE_KEY);

    // Static (scanned + built-in) skills first
    this.skills = ALL_SKILLS.map((skill) => ({
      ...skill,
      enabled: savedEnabled?.[skill.id] ?? skill.enabled,
    }));

    // Append user-installed skills. User skills win on id collision
    // (a user skill shadows a built-in with the same id), and the
    // user's enabled choice is preserved.
    try {
      const userFiles = await userSkillService.listAll();
      this.userSkillsError = null;
      this.mergeUserSkills(userFiles, savedEnabled);
    } catch (err) {
      // ⭐ fix-47：失败**不再被吞掉** —— 记下原因，UI 可以显示它。
      //   （之前只有 console.warn ⇒ 用户看到的是「装了技能但列表里没有」，
      //     且没有任何线索。）
      this.userSkillsError = err instanceof Error ? err.message : String(err);
      console.error('[SkillService] user skills unavailable:', err);
    }

    this.initialized = true;
    console.log(
      `[SkillService] Initialized with ${this.skills.length} skills (${this.userSkills.size} user-installed)` +
        (this.userSkillsError ? ` — user skills FAILED: ${this.userSkillsError}` : ''),
    );
  }

  /**
   * ⭐ 把磁盘上的用户技能合并进注册表 —— `init` 与 `refresh` **共用这一份**。
   *
   * 之前两处各抄了一份「逐个文件 → 解析 frontmatter → 覆盖或追加」的逻辑
   * ⇒ 改一处忘另一处，两边行为会漂移。现在只有这一份实现。
   */
  private mergeUserSkills(
    userFiles: UserSkillFile[],
    savedEnabled: Record<string, boolean> | null,
  ): void {
    for (const file of userFiles) {
      this.userSkills.set(file.id, file);
      const parsed = parseUserSkillFrontmatter(file.content);
      const idx = this.skills.findIndex((s) => s.id === file.id);
      const userSkill: Skill = {
        id: file.id,
        name: parsed.name || file.id,
        description: parsed.description || '(no description)',
        enabled: savedEnabled?.[file.id] ?? true,
        isOfficial: false,
        isBuiltIn: false,
        isUserCreated: true,
        updatedAt: Date.parse(file.modifiedAt) || Date.now(),
        category: 'user-installed',
        tags: ['user'],
        skillPath: file.path,
        version: '1.0.0',
      };
      if (idx >= 0) {
        this.skills[idx] = userSkill;
      } else {
        this.skills.push(userSkill);
      }
    }
  }

  /**
   * Reload the user skills slice from disk. Call after an install /
   * update / delete to keep the in-memory registry in sync.
   *
   * ⭐ fix-47：现在**总是**会通知订阅者 ⇒ 还开着的「能力」弹窗会立刻
   *   看到新装的技能（以前要重启 App）。
   */
  async refreshUserSkills(): Promise<void> {
    if (!this.initialized) {
      // 还没初始化 ⇒ 先初始化（`init()` 本身就会把用户技能读进来）。
      await this.init();
      return;
    }
    const savedEnabled = await localStore.getItem<Record<string, boolean>>(SKILLS_STORAGE_KEY);

    // Drop the previous user-skill slice
    this.skills = this.skills.filter((s) => !this.userSkills.has(s.id));
    this.userSkills.clear();

    try {
      const userFiles = await userSkillService.listAll();
      this.userSkillsError = null;
      this.mergeUserSkills(userFiles, savedEnabled);
    } catch (err) {
      this.userSkillsError = err instanceof Error ? err.message : String(err);
      console.error('[SkillService] refresh user skills failed:', err);
    }
    // ⭐ fix-47：通知订阅者（「能力」弹窗等）重新取列表。
    this.notify();
  }

  /**
   * Install a brand-new user skill. Persists the file via
   * userSkillService.install and refreshes the registry. Returns the
   * freshly-created Skill record.
   */
  async installUserSkill(id: string, content: string): Promise<Skill> {
    const file = await userSkillService.install(id, content);
    await this.refreshUserSkills();
    const skill = this.skills.find((s) => s.id === file.id);
    if (!skill) {
      throw new Error(`Skill '${file.id}' not found after install`);
    }
    return skill;
  }

  /**
   * Modify an existing user skill's content. The id is the existing
   * skill id; content is the new full SKILL.md body.
   */
  async updateUserSkill(id: string, content: string): Promise<Skill> {
    const file = await userSkillService.update(id, content);
    await this.refreshUserSkills();
    const skill = this.skills.find((s) => s.id === file.id);
    if (!skill) {
      throw new Error(`Skill '${file.id}' not found after update`);
    }
    return skill;
  }

  /**
   * Remove a user skill. Built-in / scanned skills cannot be removed
   * through this path — the caller is expected to guard.
   */
  async removeUserSkill(id: string): Promise<boolean> {
    const removed = await userSkillService.remove(id);
    if (removed) {
      // Keep the static (scanned/built-in) record if the id was shadowed.
      // If there is no static fallback, drop the row entirely.
      const hadStaticFallback = ALL_SKILLS.some((s) => s.id === id);
      if (!hadStaticFallback) {
        this.skills = this.skills.filter((s) => s.id !== id);
      } else {
        const fallback = ALL_SKILLS.find((s) => s.id === id)!;
        const savedEnabled = await localStore.getItem<Record<string, boolean>>(SKILLS_STORAGE_KEY);
        this.skills = this.skills.map((s) =>
          s.id === id ? { ...fallback, enabled: savedEnabled?.[id] ?? fallback.enabled } : s
        );
      }
      this.userSkills.delete(id);
      // Persist the (possibly restored) enabled state
      await this.saveEnabledStates();
      this.notify();
    }
    return removed;
  }

  /**
   * Read a user skill's full SKILL.md content (for the editor UI).
   * Returns null if it is not a user-installed skill.
   */
  async getUserSkillContent(id: string): Promise<string | null> {
    // ⭐ 非用户技能直接返回 null：它的 id 可能是 `clawdao/skills@xxx` 这种
    //   命名空间形态，发给 `read_user_skill` 会被 sidecar 的 `[a-z0-9_-]` 安全边界拒绝（HTTP 400）。
    if (!this.isUserSkill(id)) return null;
    const cached = this.userSkills.get(id);
    if (cached) return cached.content;
    const file = await userSkillService.read(id);
    if (file) {
      this.userSkills.set(id, file);
      return file.content;
    }
    return null;
  }

  /** Check whether a skill is a user-installed (writable) one. */
  isUserSkill(id: string): boolean {
    return this.userSkills.has(id);
  }

  /**
   * 保存技能启用状态
   */
  private async saveEnabledStates(): Promise<void> {
    const states: Record<string, boolean> = {};
    for (const skill of this.skills) {
      states[skill.id] = skill.enabled;
    }
    await localStore.setItem(SKILLS_STORAGE_KEY, states);
  }

  /**
   * 获取所有技能
   */
  getSkills(): Skill[] {
    return this.skills;
  }

  /**
   * 获取系统技能（等同于获取所有技能）
   */
  getSystemSkills(): Skill[] {
    return this.skills;
  }

  /**
   * 获取启用的技能
   */
  getEnabledSkills(): Skill[] {
    return this.skills.filter((s) => s.enabled);
  }

  /**
   * 根据 ID 获取技能
   */
  getSkillById(id: string): Skill | undefined {
    return this.skills.find((s) => s.id === id);
  }

  /**
   * 按分类获取技能
   */
  getSkillsByCategory(category: string): Skill[] {
    if (category === 'all') return this.skills;
    return this.skills.filter((s) => s.category === category);
  }

  /**
   * 搜索技能
   */
  searchSkills(query: string): Skill[] {
    const lowerQuery = query.toLowerCase();
    return this.skills.filter(
      (s) =>
        s.name.toLowerCase().includes(lowerQuery) ||
        s.description.toLowerCase().includes(lowerQuery) ||
        s.tags?.some((t) => t.toLowerCase().includes(lowerQuery))
    );
  }

  /**
   * 设置技能启用状态
   */
  async setSkillEnabled(id: string, enabled: boolean): Promise<void> {
    const skill = this.skills.find((s) => s.id === id);
    if (skill) {
      skill.enabled = enabled;
      await this.saveEnabledStates();
      // ⭐ fix-47：启停会改变「能力」弹窗里的可见集合 ⇒ 必须通知。
      this.notify();
    }
  }

  /**
   * 获取技能分类
   */
  getCategories(): SkillCategory[] {
    return SKILL_CATEGORIES;
  }

  // ⚠️ v1.0.33 / plan 074 W2：**本服务不再提供「完整技能目录」**。
  //
  // 原来的 `buildSkillCatalog()` 会返回**全部已启用技能**的完整描述
  // （实测 48,205 字符 / 185 条）⇒ 每次 LLM 调用都白送 ~12,000 token，
  // 而且它在 system prompt 里 ⇒ 上下文裁剪裁不到它。
  //
  // ⇒ 已删除（无生产调用方）。现在统一走 `skillCatalogInjection`：
  //   · 恒定层（id 清单，进 system prompt）
  //   · 按需层（命中技能的完整说明，进每轮 prompt 尾部）
  //   · `load_skill` 工具（sidecar 侧按需取全文）
  // 详见 `services/skills/skillCatalogInjection.ts`。

  /**
   * 获取技能 ID → 描述 的映射，用于员工能力展示
   */
  getSkillMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const skill of this.skills) {
      map[skill.id] = skill.description;
    }
    return map;
  }

  /**
   * 获取统计信息
   */
  getStats(): { total: number; enabled: number; byCategory: Record<string, number> } {
    const byCategory: Record<string, number> = {};
    let enabled = 0;
    for (const skill of this.skills) {
      if (skill.enabled) enabled++;
      const cat = skill.category || 'other';
      byCategory[cat] = (byCategory[cat] || 0) + 1;
    }
    return {
      total: this.skills.length,
      enabled,
      byCategory,
    };
  }
}

/**
 * Lightweight YAML-frontmatter parser for user SKILL.md files.
 * Mirrors `parser.ts` for built-in skills but without the js-yaml
 * dependency — these are user-edited and we deliberately keep the
 * parser small and predictable.
 */
function parseUserSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\s*\n([\s\S]*?)\n---/.exec(content);
  if (!match) return {};
  const out: { name?: string; description?: string } = {};
  for (const line of (match[1] ?? '').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1] ?? '';
    let value = (m[2] ?? '').trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key === 'name') out.name = value;
    else if (key === 'description') out.description = value;
  }
  return out;
}

// 单例
export const skillService = new SkillService();
