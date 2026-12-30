/**
 * features/feedback/ideaProject.ts —— 认领创意后**自动建本地项目**（plan 113）
 *
 * ⭐ 用户 2026-11-12 拍板：「认领成功后**自动建本地项目**（文件夹）并绑定远端 uuid」。
 *
 * 为什么要本地也建一个：
 * - 远端产物是 ddn-hub 的**项目**（认领记录 + 私有项目，=「我认领并公开承诺实现它」）；
 * - 本地项目是 ClawDao 的**工作单元**（一个文件夹，CEO / 员工会话都挂在它下面）
 *   ⇒ 认领完**立刻能开工**，而不是「认领了但还得自己去建个目录」。
 *
 * 绑定写在项目文件夹里（`.clawdao/source.json`）—— 机器可读、随项目走、不依赖客户端状态。
 *
 * @module features/feedback/ideaProject
 */
import { invoke } from '../../services/tauri';
import { getBlankProjectPath } from '../../apps/project/services/projectDiscovery';

export interface IdeaProjectInput {
  /** 创意标题（同时是项目名与文件夹名来源）。 */
  title: string;
  /** 实现计划（服务端必填项）。 */
  plan: string;
  /** 创意 id（公开帖 id）。 */
  ideaId: string;
  /** ⭐ 远端项目 uuid（ddn-hub `Project.uuid`）—— 绑定到本地项目。 */
  remoteProjectUuid: string;
  /** 认领申请编号（审批通过后由服务端给）。 */
  applicationId?: number;
  /** 创意正文（落盘到 `docs/创意方案.md`，供执行员工读取；**必填**，取不到就不建项目）。 */
  specMarkdown?: string | null;
  /** 创意详情页地址（溯源用）。 */
  sourceUrl?: string | null;
  summary?: string;
  author?: string;
  votes?: number;
}

export interface IdeaProjectResult {
  /** 项目名（= 净化后的文件夹名）。 */
  name: string;
  /** 本地项目绝对路径。 */
  path: string;
}

/** 文件夹名净化：去掉路径分隔符与 Windows 非法字符，收敛空白。 */
export function ideaFolderName(title: string): string {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
    .slice(0, 60);
  return cleaned || '创意项目';
}

/** README 正文：让人（和员工）进项目就知道「要做什么、承诺是什么」。 */
function buildReadme(input: IdeaProjectInput): string {
  const lines = [
    `# ${input.title}`,
    '',
    '> 由「发现 → 创意」认领生成（plan 113）。',
    '',
    '## 认领信息',
    '',
    `- 创意编号：${input.ideaId}`,
    `- 远端项目：${input.remoteProjectUuid}`,
    ...(input.sourceUrl ? [ `- 创意原文：${input.sourceUrl}` ] : []),
    ...(input.votes ? [`- 支持票数：${input.votes}`] : []),
    ...(input.author ? [`- 提出者：${input.author}`] : []),
    '',
    '## 实现计划',
    '',
    input.plan,
    '',
  ];
  if (input.summary) {
    lines.push('## 创意简介', '', input.summary, '');
  }
  return lines.join('\n');
}

/** 创意方案文档：让执行员工在应用目录里能读到完整方案与认领承诺。 */
export function buildIdeaSpecDoc(input: IdeaProjectInput): string {
  const lines = [
    `# 创意方案：${input.title}`,
    '',
    `- 创意编号：${input.ideaId}`,
    `- 远端项目：${input.remoteProjectUuid}`,
    ...(input.applicationId ? [ `- 认领申请：${input.applicationId}` ] : []),
    ...(input.sourceUrl ? [ `- 创意原文：${input.sourceUrl}` ] : []),
    ...(input.author ? [ `- 提出者：${input.author}` ] : []),
    ...(input.votes ? [ `- 支持票数：${input.votes}` ] : []),
    '',
    '## 创意简介',
    '',
    input.summary || '（无）',
    '',
    '## 创意正文',
    '',
    input.specMarkdown!.trim(),
    '',
    '## 实现计划',
    '',
    input.plan || '（无）',
    '',
  ];
  return lines.join('\n');
}

/** 重写已有项目的 `docs/创意方案.md`（用于修复历史缺正文的方案，不动其他产物）。 */
export async function writeIdeaSpecDoc(
  projectPath: string,
  input: IdeaProjectInput,
): Promise<void> {
  if (!input.specMarkdown?.trim()) {
    throw new Error('未能获取创意正文，已暂停更新方案文档；请检查网络或稍后重试');
  }
  await invoke('write_text_file', {
    root: projectPath,
    path: 'docs/创意方案.md',
    content: buildIdeaSpecDoc(input),
  });
}

/**
 * 建本地项目文件夹 + 写绑定 + 写 README + 写 `docs/创意方案.md`。
 *
 * ⚠️ 只做**文件系统**的事；把项目登记进 store（`createProject`）由调用方做
 *   —— 那是 Redux 的事，不该藏在一个工具模块里。
 */
export async function createIdeaProject(input: IdeaProjectInput): Promise<IdeaProjectResult> {
  // ⭐ 没有正文就**不要建项目/派工**：否则员工拿到的只有简介与一句「直接开发」，
  //   必然做错（2026-12-29 用户实测事故）。
  if (!input.specMarkdown?.trim()) {
    throw new Error('未能获取创意正文，已暂停创建应用与执行；请检查网络或稍后重试');
  }
  const name = ideaFolderName(input.title);
  const projectPath = await getBlankProjectPath(name);

  // ⚠️ 顺序要紧：`write_text_file` 走 `resolvePath`，它要求 root **已存在**。
  await invoke('ensure_directory', { path: projectPath });

  await invoke('write_text_file', {
    root: projectPath,
    path: '.clawdao/source.json',
    content: `${JSON.stringify({
      kind: 'ddn-hub-idea-claim',
      remoteProjectUuid: input.remoteProjectUuid,
      ideaId: input.ideaId,
      ...(input.applicationId ? { applicationId: input.applicationId } : {}),
      title: input.title,
      claimedAt: new Date().toISOString(),
    }, null, 2)}\n`,
  });

  await invoke('write_text_file', {
    root: projectPath,
    path: 'README.md',
    content: buildReadme(input),
  });

  await writeIdeaSpecDoc(projectPath, input);

  return { name, path: projectPath };
}
