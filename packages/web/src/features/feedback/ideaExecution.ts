/**
 * features/feedback/ideaExecution.ts —— 创意「认领 / 审批通过」之后的**执行编排**
 *
 * ## 为什么要它（用户批注：审批通过后客户端只看到结果，没有任何执行）
 *
 * 「反馈」的执行方式是：服务端下发 + 本机执行器跑一个**有明确工作目录的无人值守员工回合**，
 * 外加「在老板页打开」把交接稿带进会话让用户接着下指令。
 * 创意走的是 CMS 申请，服务端没有 `auto_manage` 那一套 ⇒ 客户端复用同构的两条路：
 *
 * | 模式 | 行为 |
 * |---|---|
 * | **自动**（默认） | 审批通过 / 直接认领 ⇒ 建本地项目 + 下载创意方案到 `docs/创意方案.md` + 派一个无人值守任务给员工执行（任务中心可见） |
 * | **手动** | 停在「已认领」态，给「直接执行」与「进入会话」两个按钮 |
 *
 * ## 单一机制
 *
 * - 执行引擎复用池 A（`taskQueue` 的 `enqueueTask` + `runtimePrefs.alwaysApprove`），与「应用安装」同款；
 * - 交接稿 / 跳老板页复用 `openInBoss.ts`（`writeChatDraftHandoff` + `navigateToBoss`）；
 * - 跳应用列表复用 `clawdao-navigate-apps` 事件。
 *
 * @module features/feedback/ideaExecution
 */
import { invoke } from '../../services/tauri';
import { pickAssigneeId } from '../../services/appInstallTask';
import { joinDirectoryPath } from '../../services/fs/pathUtils';
import type { AppDispatch } from '../../store';
import { createProject, setActiveProject } from '../../store/slices/project.slice';
import { enqueueTask } from '../../store/slices/taskQueue.slice';
import { fetchIdeaSpec, ideaPublicUrl, type ClaimApplicationSummary } from './ideasApi';
import { createIdeaProject, writeIdeaSpecDoc, type IdeaProjectResult } from './ideaProject';
import { navigateToBoss, writeChatDraftHandoff } from './openInBoss';
import type { FeedbackIdea } from './types';

/** 自动 / 手动执行模式（用户批注：「自动模式下… 如果，手动模式…」）。 */
export type IdeaExecutionMode = 'auto' | 'manual';

/** 模式持久化键（与草稿命名空间分开，不碰 `clawdao:ceo*`）。 */
export const IDEA_EXECUTION_MODE_KEY = 'clawdao:idea-execution:mode:v1';

/** 启动标记前缀（避免刷新 / 轮询重复派工）。 */
export const IDEA_EXECUTION_STARTED_PREFIX = 'clawdao:idea-execution:started:v1:';

export interface IdeaExecutionInput {
  idea: Pick<FeedbackIdea, 'id' | 'sourceId' | 'title' | 'slug' | 'categorySlug'> & {
    summary?: string;
    category?: string;
    author?: string;
    votes?: number;
  };
  /** 服务端认领申请（审批通过时带 `id` / `plan` / `projectUuid`）。 */
  application?: ClaimApplicationSummary | null;
  /** 实现计划（服务端必填项；审批通过时以申请里的 plan 为准）。 */
  plan: string;
  /** 远端项目 uuid（认领结果 / 审批结果里给）。 */
  remoteProjectUuid: string;
}

export interface IdeaExecutionResult {
  projectName: string;
  projectPath: string;
  specPath: string;
  /** 派给员工的任务 id（任务中心可追踪）。 */
  taskId?: string;
}

function readStorage(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式 / 配额满 ⇒ 仅退化为「本次会话内不重复」，不阻断执行
  }
}

export function getIdeaExecutionMode(): IdeaExecutionMode {
  return readStorage(IDEA_EXECUTION_MODE_KEY) === 'manual' ? 'manual' : 'auto';
}

export function setIdeaExecutionMode(mode: IdeaExecutionMode): void {
  writeStorage(IDEA_EXECUTION_MODE_KEY, mode);
}

/** 幂等键：一条认领申请只自动派工一次。 */
export function ideaExecutionKey(postId: string | number, applicationId?: number | string): string {
  return `${IDEA_EXECUTION_STARTED_PREFIX}${String(postId || '')}:${String(applicationId ?? 'direct')}`;
}

export interface IdeaExecutionRecord {
  projectName: string;
  projectPath: string;
  taskId?: string;
}

/** 已启动执行的本地记录（`null` = 尚未启动）。 */
export function getIdeaExecutionRecord(
  postId: string | number,
  applicationId?: number | string,
): IdeaExecutionRecord | null {
  const raw = readStorage(ideaExecutionKey(postId, applicationId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<IdeaExecutionRecord>;
    if (typeof parsed.projectPath === 'string' && parsed.projectPath) {
      return {
        projectName: String(parsed.projectName || ''),
        projectPath: parsed.projectPath,
        ...(parsed.taskId ? { taskId: String(parsed.taskId) } : {}),
      };
    }
  } catch {
    // 兼容历史 '1' 标记
  }
  return null;
}

export function hasIdeaExecutionStarted(postId: string | number, applicationId?: number | string): boolean {
  return getIdeaExecutionRecord(postId, applicationId) !== null;
}

export function markIdeaExecutionStarted(
  postId: string | number,
  applicationId: number | string | undefined,
  record: IdeaExecutionRecord,
): void {
  writeStorage(ideaExecutionKey(postId, applicationId), JSON.stringify(record));
}

export function ideaSpecPath(projectPath: string): string {
  return joinDirectoryPath(projectPath, 'docs', '创意方案.md');
}

/** 派给员工的任务说明（短交接，不内联长段硬编码 prompt）。 */
export function buildIdeaExecutionPrompt(input: IdeaExecutionInput, local: IdeaProjectResult): string {
  const specPath = ideaSpecPath(local.path);
  const sourceUrl = ideaPublicUrl(input.idea);
  return [
    `【系统任务：实现已认领的创意】${input.idea.title}`,
    '',
    `- 本地应用目录：${local.path}`,
    `- 创意方案：${specPath}`,
    ...(sourceUrl ? [ `- 创意原文：${sourceUrl}` ] : []),
    `- 远端项目编号：${input.remoteProjectUuid}`,
    ...(input.application?.id ? [ `- 认领申请编号：${input.application.id}` ] : []),
    '',
    '请先阅读创意方案文档，按实现计划拆解任务并在这个应用目录里逐步执行；',
    '完成后把改动、验证结果与未完成项写入 docs/完成报告.md，并在最终回复第一行给出结论标记：',
    '[结论:已完成] / [结论:需补充信息] / [结论:执行失败]',
    '若本机已接入亿检链工具且支持回写创意状态，可据此回报完成状态；否则以完成报告与任务结果为准。',
  ].join('\n');
}

/** 「进入会话」的交接稿（与 `openIssueInBoss` 同构）。 */
export function buildIdeaBossHandoff(input: IdeaExecutionInput, local: IdeaProjectResult): string {
  const sourceUrl = ideaPublicUrl(input.idea);
  return [
    `请实现这条已认领的创意：${input.idea.title}`,
    '',
    `- 本地应用目录：${local.path}`,
    `- 创意方案：${ideaSpecPath(local.path)}`,
    ...(sourceUrl ? [ `- 创意原文：${sourceUrl}` ] : []),
    `- 远端项目编号：${input.remoteProjectUuid}`,
    ...(input.plan ? [ '', '## 实现计划', '', input.plan ] : []),
    '',
    '先读 docs/创意方案.md，再拆解任务执行；完成后给出结论。',
  ].join('\n');
}

/** 取创意正文的唯一入口（按 `publishedPostId` 取，slug 兜底）。 */
async function fetchSpecForIdea(idea: IdeaExecutionInput['idea']): Promise<string | null> {
  return fetchIdeaSpec({
    postId: idea.id,
    slug: idea.slug,
    categorySlug: idea.categorySlug,
  });
}

/** 旧版缺正文方案文档里的占位文案（用于自愈识别）。 */
export const LEGACY_MISSING_BODY_MARKER = '详情接口未提供正文';

/**
 * 自愈历史项目：若 `docs/创意方案.md` 是旧版「详情接口未提供正文」，用真实正文重写它。
 * 只碰这一份方案文档，不动员工已产生的代码 / 完成报告。
 */
export async function refreshIdeaSpecIfNeeded(
  input: IdeaExecutionInput,
  projectPath: string,
): Promise<boolean> {
  let current = '';
  try {
    current = String(await invoke('read_text_file', {
      root: projectPath,
      path: 'docs/创意方案.md',
    }));
  } catch {
    return false;
  }
  if (!current.includes(LEGACY_MISSING_BODY_MARKER)) return false;
  const specMarkdown = await fetchSpecForIdea(input.idea);
  if (!specMarkdown) return false;
  await writeIdeaSpecDoc(projectPath, {
    title: input.idea.title,
    plan: input.plan,
    ideaId: input.idea.id,
    remoteProjectUuid: input.remoteProjectUuid,
    applicationId: input.application?.id,
    sourceUrl: ideaPublicUrl(input.idea),
    specMarkdown,
    summary: input.idea.summary,
    author: input.idea.author,
    votes: input.idea.votes,
  });
  return true;
}

/** 建本地项目（含 `docs/创意方案.md`）+ 登记进应用列表并激活。 */
export async function prepareIdeaProject(
  dispatch: AppDispatch,
  input: IdeaExecutionInput,
): Promise<IdeaExecutionResult> {
  const specMarkdown = await fetchSpecForIdea(input.idea);
  const local = await createIdeaProject({
    title: input.idea.title,
    plan: input.plan,
    ideaId: input.idea.id,
    remoteProjectUuid: input.remoteProjectUuid,
    applicationId: input.application?.id,
    specMarkdown,
    sourceUrl: ideaPublicUrl(input.idea),
    summary: input.idea.summary,
    author: input.idea.author,
    votes: input.idea.votes,
  });
  const action = dispatch(
    createProject({
      name: local.name,
      description: input.idea.summary || `认领的创意：${input.idea.title}`,
      path: local.path,
      sourceType: 'local',
      tags: input.idea.category ? [ input.idea.category ] : [],
      author: input.idea.author,
    }),
  );
  dispatch(setActiveProject((action.payload as { id: string }).id));

  return {
    projectName: local.name,
    projectPath: local.path,
    specPath: ideaSpecPath(local.path),
  };
}

/**
 * ⭐ 自动执行：建项目 + 派一个无人值守员工任务（对齐「反馈」的托管回合）。
 *
 * 顺序与 `appInstallTask` 一致：先有本地项目目录与方案文档，再派工 ⇒
 * 员工回合的 cwd（绑定/激活项目）就是刚建的应用目录。
 */
export async function startIdeaExecution(
  dispatch: AppDispatch,
  input: IdeaExecutionInput,
): Promise<IdeaExecutionResult> {
  const prepared = await prepareIdeaProject(dispatch, input);
  const local: IdeaProjectResult = { name: prepared.projectName, path: prepared.projectPath };
  const assigneeId = pickAssigneeId();
  const action = await dispatch(
    enqueueTask({
      content: buildIdeaExecutionPrompt(input, local),
      displayContent: `【创意执行】${input.idea.title}`,
      assignerId: 'user',
      assigneeId,
      priority: 'normal',
      dependsOn: [],
      source: 'direct',
      delegationChain: [assigneeId],
      taskType: 'generic',
      // 无人值守回合：不弹审批窗等一个没人点的人
      runtimePrefs: { alwaysApprove: true },
      params: {
        ideaExecution: {
          postId: input.idea.sourceId,
          applicationId: input.application?.id ?? null,
          remoteProjectUuid: input.remoteProjectUuid,
          projectPath: prepared.projectPath,
        },
      },
    }),
  );
  const taskId = (action.payload as { id?: string } | undefined)?.id;
  markIdeaExecutionStarted(input.idea.sourceId, input.application?.id, {
    projectName: prepared.projectName,
    projectPath: prepared.projectPath,
    ...(taskId ? { taskId } : {}),
  });
  return { ...prepared, taskId };
}

/** ⭐「进入会话」：写交接稿并跳到老板页，由用户下达指令开始执行。 */
export function openIdeaInBoss(
  input: IdeaExecutionInput,
  local: IdeaProjectResult | IdeaExecutionRecord,
): { ok: boolean; reason?: string } {
  const project: IdeaProjectResult = 'projectPath' in local
    ? { name: local.projectName, path: local.projectPath }
    : local;
  const ok = writeChatDraftHandoff(buildIdeaBossHandoff(input, project));
  if (!ok) return { ok: false, reason: '浏览器存储不可用，没能写进老板页输入框' };
  navigateToBoss();
  return { ok: true };
}

/** ⭐「打开应用」：跳到应用列表（项目已在 prepareIdeaProject 时激活）。 */
export function navigateToIdeaApps(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'));
}
