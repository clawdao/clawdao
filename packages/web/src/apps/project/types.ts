/**
 * 项目核心类型定义
 * 
 * 项目（Project）是 ClawDao 的工作单元：
 * - 一个项目 = 一个本地文件夹
 * - CEO 对话、员工会话都隶属于一个项目
 * - 可以从「发现」页面远程克隆/下载
 * - 本质是文件夹式管理，无需 Docker 或其他运行时依赖
 */

/** 项目来源类型 */
export type ProjectSourceType = 'local' | 'git' | 'downloaded' | 'template';

/** 项目状态 */
export type ProjectStatus = 'active' | 'archived';

/** 项目核心数据 */
export interface Project {
  /** UUID */
  id: string;
  /** 用户可读的名称 */
  name: string;
  /** 简短描述 */
  description: string;
  /** 项目文件夹的绝对路径 */
  path: string;
  /** 来源类型 */
  sourceType: ProjectSourceType;
  /** 来源 URL（git remote / 下载地址） */
  sourceUrl?: string;
  /** 封面图片路径（可选） */
  coverPath?: string;
  /** 标签列表 */
  tags: string[];
  /** 作者（用于从发现安装的项目） */
  author?: string;
  /** 版本 */
  version: string;
  /** 创建时间 */
  createdAt: string;
  /** 更新时间 */
  updatedAt: string;
  /** 是否置顶 */
  pinned: boolean;
  /** 状态 */
  status: ProjectStatus;
}

/** 创建项目的输入参数 */
export interface CreateProjectInput {
  name: string;
  description?: string;
  path: string;
  sourceType?: ProjectSourceType;
  sourceUrl?: string;
  tags?: string[];
  author?: string;
  version?: string;
  /** plan 200 W3：应用目录语义 slug（可选；合法时作为目录名）。 */
  slug?: string;
  /** plan 200 W3：执行指令（平台执行配置 instruction）。 */
  instruction?: string;
  /** plan 200 W3：连接器标识（平台执行配置 connectors）。 */
  connectors?: string[];
  /** plan 200 W3：员工快照（平台执行配置 employees）。 */
  employees?: Array<{ id: string; name: string }>;
}

/** 更新项目的输入参数 */
export interface UpdateProjectInput {
  id: string;
  name?: string;
  description?: string;
  path?: string;
  tags?: string[];
  pinned?: boolean;
  status?: ProjectStatus;
}

/** 发现市场中的远程项目 */
export interface RemoteProject {
  id: string;
  name: string;
  description: string;
  type: 'project' | 'template';
  tags: string[];
  author: string;
  downloads: number;
  rating: number;
  /** 价格，0 = 免费 */
  price: number;
  /** git clone URL 或 ZIP 下载链接 */
  sourceUrl: string;
  sourceType: 'git' | 'zip';
  coverUrl?: string;
  version: string;
  /** 缩略图列表 */
  screenshots?: string[];
  /** 兼容的 ClawDao 版本 */
  minClawdaoVersion?: string;
}

/** 项目统计摘要 */
export interface ProjectSummary {
  projectId: string;
  sessionCount: number;
  ceoChatCount: number;
  fileCount: number;
  employeeCount: number;
  /** Plan 33 §6.1 — marketplace-style stats. Optional; zero for sample
   *  apps. The card UI shows 0 when undefined rather than hiding. */
  likes?: number;
  downloads?: number;
  shares?: number;
}

/**
 * Plan 24 — 项目元数据（落盘到 `<projectRoot>/.clawdao/project.json`）
 *
 * 与 Project 不同：Project 是 IndexedDB / localStorage 的元数据（id/path/name/...）；
 * ProjectMeta 是文件级元数据（manifest 嗅探 + 用户手填 + LLM 推断）。
 *
 * 持久化独立：避免 IDB schema migration；ProjectCard 单独读 .clawdao/project.json。
 */

/** 项目运行时类型 — 'app'（完整应用，声明 ports/lifecycle）+ 6 种语言 + unknown */
export type ProjectKind = 'app' | 'node' | 'python' | 'rust' | 'go' | 'dart' | 'jvm' | 'unknown';

/** 单个 manifest 文件的元信息 */
export interface ProjectManifestInfo {
  /** 相对 projectRoot 的 manifest 路径：package.json / Cargo.toml / pyproject.toml */
  relPath: string;
  /** manifest 里读到的原始版本字符串（不归一化） */
  rawVersion?: string;
  /** manifest 里读到的原始作者字符串 */
  rawAuthor?: string;
}

/** ProjectMeta — 完整的元数据 schema */
export interface ProjectMeta {
  schemaVersion: 1;
  name?: string;
  path?: string;
  description: string;
  tags: string[];
  author?: string;
  version: string;
  kind: ProjectKind;
  minClawdaoVersion?: string;
  ports?: Record<string, number>;
  protocol?: { lifecycle?: Record<string, unknown>; actions?: Record<string, ProtocolAction>; runMode?: string; port?: number; baseUrl?: string; version?: number; configKeys?: string[] };
  sourceManifests: ProjectManifestInfo[];
  generatedAt: string;
  generatorVersion: string;
}

/** 读取 ProjectMeta 的可能状态 */
export type ReadResult =
  | { status: 'absent' }
  | { status: 'incompatible'; raw: unknown }
  | { status: 'ok'; meta: ProjectMeta };

/** 单字母 kind chip 标签 */
export const KIND_CHIP: Record<ProjectKind, string> = {
  app: 'A',
  node: 'N',
  python: 'Py',
  rust: 'Rs',
  go: 'Go',
  dart: 'Da',
  jvm: 'Jv',
  unknown: '?',
};

/** kind 显示名 */
export const KIND_LABEL: Record<ProjectKind, string> = {
  app: '应用',
  node: 'Node.js',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  dart: 'Dart',
  jvm: 'JVM',
  unknown: '未知',
};

// ============================================================
// ClawDao Project Protocol（CPP）类型定义
// 协议文档：docs/architecture/protocol.md
// ============================================================

/** Action 类型：task=耗时任务(有进度)，query=即时响应 */
export type ActionType = 'task' | 'query';

/** HTTP 调用方式 */
export interface ProtocolActionInvokeHttp {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

/** CLI 调用方式 */
export interface ProtocolActionInvokeCli {
  command: string;
  args?: string[];
}

/** 单个 Action 声明 */
export interface ProtocolAction {
  name: string;
  description?: string;
  type: ActionType;
  configKeys?: string[];
  invoke: {
    http?: ProtocolActionInvokeHttp;
    cli?: ProtocolActionInvokeCli;
  };
}

/** HTTP 服务生命周期配置。start/stop 与实际落盘数据对齐：数组（argv）或字符串（shell 命令）均可。 */
export interface ProtocolLifecycle {
  start?: string | string[];
  stop?: string | string[];
  healthEndpoint?: string;
  healthIntervalMs?: number;
}

/** 完整 Protocol 声明 */
export interface ProjectProtocol {
  version: number;
  actions: Record<string, ProtocolAction>;
  configKeys?: string[];
  lifecycle?: ProtocolLifecycle;
}

/** Protocol 任务状态（与 backend 对齐） */
export type ProtocolTaskStatus = 'running' | 'completed' | 'failed';

/** Protocol 任务记录（来自后端 /api/v1/tasks） */
export interface ProtocolTaskRecord {
  id: string;
  type: string;
  status: ProtocolTaskStatus;
  progress?: number;
  message?: string;
  result?: unknown;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/** 健康检查响应（增强版） */
export interface ProtocolHealthResult {
  status: 'ok' | 'error';
  version: string;
  port: number;
  uptime: number;
  capabilities: number;
  runningTasks: number;
  ffmpeg: boolean;
  ytDlp: boolean;
}
