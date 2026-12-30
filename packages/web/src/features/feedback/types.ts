/**
 * features/feedback/types.ts —— 反馈工作台的数据形状（plan 099 / §22 W-C）
 *
 * ⭐ **这些形状是 sidecar 命令的返回形状**，不是前端自造的：
 *   - `issue_agent_list` → `{ items, total, limit, offset }`
 *   - `issue_agent_detail` → `{ issue, context }`
 *   - `issue_agent_claim*` → `{ claimed, issue, leaseExpiresAt, leaseTokenMasked, context }`
 *
 * @module features/feedback/types
 */

/**
 * ⭐ v1.0.35 / plan 123 —— 反馈页的两个作用域（**用户口径**：全部反馈 / 我的反馈）。
 *
 * ⚠️ 2026-11-16 用户批注把页签改成「全部反馈 / 我的反馈」（原来的「ddn-hub 全部
 *   issues / 我的私有 issue」是**内部口径**，用户看不懂）⇒ 界面只说人话，
 *   内部枚举值保持不变（服务端契约不动）。
 *
 * ⭐⭐ v1.0.38 / plan 175 —— 新增第三个作用域 **`managed`（本机托管）**：
 *   网页端点的「修改托管 / 排期」下发的单**只对本机可见**
 *   （服务端 `view=auto-managed`）⇒ 混进「全部反馈」会骗人（「全部」≠ 全部）。
 */
export type WorkbenchScope = 'all' | 'mine' | 'managed';

/**
 * ⭐ v1.0.35 / plan 126 W5 —— **崩溃摘要**（服务端 W0.1 的 **B 档**）。
 *
 * ⚠️ **只在持有效租约时**才有值（服务端在签发租约的那一刻随响应下发，W0.2 C3）
 *   ⇒ 客户端**不得**自行推断「我有没有租约」来决定带不带它。
 */
export interface FeedbackCrashSummary {
  signal?: string;
  severity?: string;
  appVersion?: string;
  title?: string;
  occurrenceCount?: number;
  affectedInstallCount?: number;
  status?: string;
  fixedVersion?: string | null;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  stackTop?: string | null;
}

/**
 * issue 列表项。
 *
 * ⭐ v1.0.35 / plan 126 W5 —— **按服务端冻结契约对齐**：
 *   键集合 = ddn-hub `v1.8.14/023` **§2 W0.1**（修复终端视图 `toFixerView`）
 *   ⇒ 本文件**只引用**那份表，**不另立一份**（守卫 S1）。
 *
 * ⚠️ 为什么大多是可选的：本类型同时承载**三条**服务端来源
 *   （设备链路 `/agent/issues` = W0.1 视图；公开只读；「我的」列表）
 *   ⇒ 各来源给的字段子集不同 ⇒ 缺失 = **服务端没这事实**（不是客户端没接住）。
 */
export interface FeedbackIssue {
  publicNo: string;
  type: string;
  status: string;
  priority?: number;
  title: string;
  bodyMd?: string;
  // ── W0.1 · A 档（所有修复终端路径都给）──
  /** 可见域（服务端算）：`public` / `private`。客户端**不按它过滤**。 */
  visibility?: 'public' | 'private';
  authorType?: string;
  authorAlias?: string | null;
  /** ⭐ 环境信息（已过服务端 `sanitizeEnv` 双白名单）。 */
  env?: Record<string, unknown>;
  labels?: string[];
  /** ⭐ 作者已回答的问题。 */
  answers?: Record<string, unknown>;
  /** 分诊提的问题定义。 */
  requiredInfo?: Array<Record<string, unknown>>;
  votes?: number;
  comments?: number;
  subscriberCount?: number;
  resolution?: string | null;
  resolvedVersion?: string | null;
  firstResponseAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  /** ⭐ **B 档（私有）**：崩溃摘要 —— **只在持有效租约时**由服务端下发。 */
  crash?: FeedbackCrashSummary | null;

  /** ⭐ 服务端算出的**门②**（ClawDao 能接）结论 —— 客户端**只认这个**，不复制判据。 */
  claimable?: boolean;
  /** 门② 不通过的原因（服务端给的原文，直接展示）。 */
  claimBlockedReason?: string | null;
  /** ⭐ 托管事实（11 键冻结契约子集）。 */
  autoManage?: {
    mgEnabled?: boolean;
    mgMode?: 'urgent' | 'normal' | 'scheduled';
    notBefore?: string | null;
    assigneeId?: string | null;
    instanceId?: string | null;
    requestedAt?: string | null;
    requestedBy?: string | number | null;
    requestedFrom?: 'desktop' | 'website' | 'mobile' | null;
    managedAt?: string | null;
    dispatchedAt?: string | null;
    terminalAt?: string | null;
  } | null;
  /** ⭐ plan 048：托管终态结果（服务端从 `managed_terminal` 事件带出，只读展示）。 */
  managedOutcome?: {
    state?: 'done' | 'failed' | 'cancelled' | string | null;
    error?: string | null;
    finishedAt?: string | null;
  } | null;
  /** ⭐ plan 048：这条来自**只读历史通道**，不参与执行 / 不显示动作按钮。 */
  managedHistory?: boolean;

  // ── 人侧字段（用户侧 API：`/api/v1/user/issues`）──
  /** ⭐ **门①**：人可认领（`canClaim`：**只看等级，不看 type**）。 */
  humanClaimable?: boolean;
  /** 当前用户是否已认领/是作者（门③ 的前置「已认领」）。 */
  mine?: boolean;
  /** 托管事实（服务端 `auto_manage.mgEnabled`）。 */
  srv?: boolean;
  /** 不可认领 / 不可托管的人话原因。 */
  reason?: string | null;

  /**
   * ⭐⭐ **当前客户端是否仍可托管这条**（服务端算好的布尔；**唯一判据**）。
   *
   * 背景：这条可能已经被**别的客户端**执行完成 ⇒ 本机再托管没有意义
   *   （服务端会拒绝）。判据在服务端 ⇒ 客户端**只读这个字段**，
   *   **绝不**自己从 `status` / 时间戳 / 本机执行态推断（单一机制）。
   *
   * | 值 | 界面 |
   * |---|---|
   * | `false` | **不渲染**「交给 ClawDao」复选框，改为显示「已完成」 |
   * | `true` | 照旧渲染复选框 |
   * | 缺失 / `null`（服务端还没发 / 旧数据） | **保持现状**（不猜） |
   */
  canHost?: boolean | null;
}

export interface FeedbackIssueContext {
  comments?: Array<{
    id?: number;
    content?: string;
    author?: string;
    /** ⭐ 服务端标的发言主体：`human` / `agent`（**agent = 本机 ClawDao 代发**）。 */
    actorType?: string;
    createdAt?: string;
  }>;
  /**
   * ⭐ B 档：私有崩溃摘要。
   *
   * ⚠️ **只在持有效租约时**由服务端下发（服务端判定，客户端不推断）；
   *   无租约时服务端给 `null` ⇒ 前端**什么都不用判断**。
   */
  crash?: FeedbackCrashSummary | null;
  similar?: Array<{
    publicNo?: string;
    title?: string;
    type?: string;
    status?: string;
    priority?: number;
    score?: number;
  }>;
  task?: Record<string, unknown> | null;
  // ── ⭐ plan 199：统一四段（进度 / 详情 / 时间线 / 行动）消费的服务端投影字段 ──
  //   服务端下发时直接展示；缺失时走旧字段兜底（不抛错、不重算阶段）。
  progress?: FeedbackIssueProgress | null;
  project?: FeedbackProjectBrief | null;
  timeline?: FeedbackTimelineItem[];
  events?: Array<Record<string, unknown>>;
}

export interface FeedbackIssueDetail {
  issue: FeedbackIssue;
  context?: FeedbackIssueContext;
}

export interface FeedbackClaimResult {
  claimed: boolean;
  issue?: FeedbackIssue;
  leaseExpiresAt?: string;
  /** 掩码后的租约令牌（明文只在 sidecar）。 */
  leaseTokenMasked?: string;
  context?: FeedbackIssueContext;
}

export interface FeedbackLeaseView {
  publicNo: string;
  leaseExpiresAt: string;
  claimedAt: string;
  remainingMs: number;
  leaseTokenMasked: string;
}

export interface FeedbackDeviceStatus {
  paired: boolean;
  serverUrl?: string;
  deviceId?: string;
  deviceName?: string;
  agentRole?: string;
  capabilities?: string[];
  repoScopes?: string[];
  pairedAt?: string;
  leases?: FeedbackLeaseView[];
}

/**
 * ⭐ v1.0.41 / plan 199 —— 创意 / 反馈共用的**进度投影**形状（契约来自 ddn-hub
 * v1.8.19 plan 061 §6 W6，字段冻结）：
 * `{ stage, stageLabel, votes, threshold, project, application, timeline, steps }`。
 *
 * ⚠️ 客户端只做**展示映射**，不重算阶段（单一真相源在服务端 `lib/idea-progress.js`）。
 */
export interface IdeaProgressStep {
  id: string;
  label: string;
  state: 'done' | 'current' | 'todo' | string;
}

export interface IdeaProgressTimelineEvent {
  at: string;
  type?: string;
  text: string;
}

export interface IdeaProgressProject {
  uuid?: string | null;
  stage?: string;
  owner?: string | null;
  tasksDone?: number;
  tasksTotal?: number;
}

export interface IdeaProgressApplication {
  slug?: string | null;
  online?: boolean;
  url?: string | null;
  folder?: string | null;
}

/** 创意进度投影（服务端 `progress` 字段；缺失时为 null / undefined，走旧字段兜底）。 */
export interface IdeaProgress {
  stage: string;
  stageLabel?: string;
  votes?: number;
  /** 0 = 不设门槛（服务端口径）。 */
  threshold?: number;
  project?: IdeaProgressProject | null;
  application?: IdeaProgressApplication | null;
  timeline?: IdeaProgressTimelineEvent[];
  steps?: IdeaProgressStep[];
}

/** 反馈 issue 的 5 步进度投影（服务端 `lib/issue-progress#progressOf`）。 */
export interface FeedbackIssueProgress {
  current?: number;
  total?: number;
  label?: string;
  steps?: IdeaProgressStep[];
}

/** 反馈关联项目的摘要投影（服务端 `lib/idea-progress#projectBriefOf`，与创意同源）。 */
export interface FeedbackProjectBrief {
  uuid?: string | null;
  name?: string | null;
  status?: number | null;
  stage?: string;
  owner?: string | null;
  tasksDone?: number;
  tasksTotal?: number;
}

/** 反馈详情的时间线条目（服务端 `_buildTimeline` 合并评论 / 事件，字段宽松兼容）。 */
export interface FeedbackTimelineItem {
  at?: string;
  type?: string;
  text?: string;
  kind?: string;
  author?: string;
  actorType?: string;
  content?: string;
  createdAt?: string;
  [key: string]: unknown;
}

/**
 * 创意（来自 ddn-hub 公开 CMS 接口）。
 *
 * ⭐ plan 113：创意**可以认领**了 —— 认领走既有端点
 *   `POST /api/v1/cms/posts/:postId/claim`（**要的是源帖 id**，不是公开帖 id）。
 *
 * ⭐ plan 199：详情带服务端进度投影 `progress`（列表接口可能不带 ⇒ 详情按需补取）。
 */
export interface FeedbackIdea {
  /** 公开帖 id（列表 key / 展示用）。 */
  id: string;
  /** ⭐ 源帖 id（`cms_posts.id`）—— **认领端点要的就是它**。 */
  sourceId: string;
  /** 公开帖 slug（`/ideas/:categorySlug/:slug` 详情页地址与正文兜底查询）。 */
  slug?: string;
  categorySlug?: string;
  title: string;
  summary?: string;
  category?: string;
  votes?: number;
  /** 服务端达标线（`voteThreshold`；缺失 = 服务端没给，不猜）。 */
  threshold?: number;
  author?: string;
  /** 产品推进状态：voting / hit / shipped / archived。 */
  status?: string;
  /** ⭐ plan 199：服务端进度投影（缺失时详情走旧字段兜底，不抛错）。 */
  progress?: IdeaProgress | null;
}

/** 创意认领结果（ddn-hub 既有端点 `POST /api/v1/cms/posts/:postId/claim` 的返回）。 */
export interface FeedbackIdeaClaimResult {
  /** 远端项目（ddn-hub `Project`）—— 认领的产物就是项目。 */
  project: {
    uuid: string;
    name: string;
    daoId?: string | null;
    sourceType?: string;
    status?: number;
  };
  /** 认领记录（服务端返回的原文，客户端不加工）。 */
  application?: Record<string, unknown>;
}

/** 列表筛选条件（与 sidecar `issue_agent_list` 的 query 对齐）。 */
export interface FeedbackListQuery {
  type?: string;
  /**
   * 单个状态（**服务端侧**过滤，`issue_agent_list` 只接受一个值）。
   * ⚠️ 多选状态（界面 chips）走 `statuses` —— 见下。
   */
  status?: string;
  /**
   * ⭐⭐ v1.0.35 / plan 122 W5 —— **状态多选**（界面 chips 选中集）。
   *
   * 修一个既有 bug：`FeedbackSegment.tsx:87` 的 `statuses` 状态**根本没传给取数**
   * （原 `:134-140` 只传了 type / priority / keyword）⇒ **状态筛选是死的**
   * （只翻转高亮，不影响列表）。
   *
   * ⚠️ 服务端只支持单值 ⇒ `statuses` 在**列表视图里**按「服务端返回的结果集」过滤，
   *   且 `total` 会随之为「命中数」（如实标注，不假装是服务端总数）。
   *   单值时就地降级成服务端 `status` 参数（精确且 total 准）。
   */
  statuses?: string[];
  priority?: number;
  keyword?: string;
  limit?: number;
  offset?: number;
  /**
   * ⭐ v1.0.34 / plan 121 —— 列表口径：
   *   `'all'` = **全量队列**（状态 / 类型 / P0 都不过滤 ⇒ 看得见全部反馈）；
   *   不传 = **可认领池**（抢单候选，默认，历史行为不变）。
   *
   * ⭐⭐ v1.0.38 / plan 175 —— 新增 `'auto-managed'`：
   *   **服务端定向下发给本机**的托管单（网页端点的「修改托管 / 排期」就是这一路）。
   *   ⚠️ 与 `'all'` **不是一回事** ⇒ 客户端界面给它**独立作用域**（不混进「全部反馈」）。
   */
  view?: 'all' | 'claimable' | 'auto-managed' | 'managed-history';
}

/**
 * ⭐ **右栏「内容」页签当前打开的东西**（v1.0.34 · plan 117）。
 *
 * 用户批注：「点击 在右侧栏的 内容浏览器 里打开吧」
 * ⇒ 点列表行不再把抽屉糊在主区上，而是**在右栏**打开这条内容的详情。
 */
export type DiscoverSelection =
  | { kind: 'idea'; idea: FeedbackIdea }
  | { kind: 'issue'; issue: FeedbackIssue };
