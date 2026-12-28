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

/**
 * 建本地项目文件夹 + 写绑定 + 写 README。
 *
 * ⚠️ 只做**文件系统**的事；把项目登记进 store（`createProject`）由调用方做
 *   —— 那是 Redux 的事，不该藏在一个工具模块里。
 */
export async function createIdeaProject(input: IdeaProjectInput): Promise<IdeaProjectResult> {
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
      title: input.title,
      claimedAt: new Date().toISOString(),
    }, null, 2)}\n`,
  });

  await invoke('write_text_file', {
    root: projectPath,
    path: 'README.md',
    content: buildReadme(input),
  });

  return { name, path: projectPath };
}
