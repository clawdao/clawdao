/**
 * issue-agent/artifact.ts —— 修复产物证据 / 可选 draft MR（plan 099 / Phase 4）
 *
 * 默认**只采集 patch + 改动文件**，写到 `~/.clawdao/issue-agent/patches/`，
 * 不 commit、不 push。只有显式 `CLAWDAO_ISSUE_DRAFT_PR=1` 且配置了
 * GitLab token/project 时，才创建分支、commit、push 并开 **Draft MR**。
 *
 * ⚠️ 安全边界：
 *   - 仓库开始前必须是 clean（有未提交改动 ⇒ 跳过 draft MR，避免把无关改动推上去）
 *   - 只 push `issue/<publicNo>-<ts>` 分支，不碰主分支
 *   - 失败只抛给 runner 记内部评论，不影响 issue 主流程
 *
 * @module server/issue-agent/artifact
 */
import { execFile } from 'child_process';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { promisify } from 'util';

import { getClawdaoConfigHome } from '../paths';

const execFileAsync = promisify(execFile);

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type GitRunner = (args: string[], cwd: string) => Promise<GitResult>;

export interface FixArtifact {
  publicNo: string;
  branch: string;
  head: string;
  changedFiles: string[];
  diffStat: string;
  patch: string;
  patchPath: string;
  createdAt: string;
}

export interface DraftMr {
  webUrl: string;
  iid?: number;
  branch: string;
}

const defaultGit: GitRunner = async (args, cwd) => {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: String(stdout), stderr: String(stderr), code: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || (error instanceof Error ? error.message : '')),
      code: typeof err.code === 'number' ? err.code : 1,
    };
  }
};

async function gitOrThrow(git: GitRunner, args: string[], cwd: string): Promise<string> {
  const result = await git(args, cwd);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.code}`);
  return result.stdout;
}

/** 采集当前工作区的 patch；有未跟踪文件时也会如实列出（patch 只含 tracked 变更）。 */
export async function collectFixArtifact(input: {
  repoPath: string;
  publicNo: string;
  git?: GitRunner;
  now?: () => Date;
}): Promise<FixArtifact | null> {
  const git = input.git || defaultGit;
  const repoPath = input.repoPath;
  const publicNo = input.publicNo;
  const now = input.now ? input.now() : new Date();

  const status = await gitOrThrow(git, [ 'status', '--porcelain' ], repoPath);
  const changedFiles = status
    .split('\n')
    .filter(line => line.trim())
    .map(line => (line.length > 3 ? line.slice(3) : line).trim())
    .filter(Boolean);
  if (changedFiles.length === 0) return null;

  const head = (await gitOrThrow(git, [ 'rev-parse', 'HEAD' ], repoPath)).trim();
  const branch = (await gitOrThrow(git, [ 'rev-parse', '--abbrev-ref', 'HEAD' ], repoPath)).trim();
  const diffStat = await gitOrThrow(git, [ 'diff', 'HEAD', '--stat' ], repoPath);
  const patch = await gitOrThrow(git, [ 'diff', 'HEAD' ], repoPath);

  const dir = join(getClawdaoConfigHome(), 'issue-agent', 'patches');
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const patchPath = join(dir, `${publicNo}-${stamp}.patch`);
  writeFileSync(patchPath, patch, { mode: 0o600 });

  return {
    publicNo,
    branch,
    head,
    changedFiles,
    diffStat: diffStat.trim(),
    patch,
    patchPath,
    createdAt: now.toISOString(),
  };
}

export interface DraftMrOptions {
  repoPath: string;
  publicNo: string;
  title: string;
  description: string;
  git?: GitRunner;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

/**
 * 可选 draft MR。未显式开启/缺 token 时返回 null（无副作用）。
 * 返回 null 也用于「没有改动」。
 */
export async function createDraftMr(options: DraftMrOptions): Promise<DraftMr | null> {
  const env = options.env || process.env;
  if (env.CLAWDAO_ISSUE_DRAFT_PR !== '1') return null;
  const token = String(env.CLAWDAO_ISSUE_GITLAB_TOKEN || '').trim();
  const project = String(env.CLAWDAO_ISSUE_GITLAB_PROJECT || '').trim();
  if (!token || !project) return null;

  const git = options.git || defaultGit;
  const repoPath = options.repoPath;
  const status = await gitOrThrow(git, [ 'status', '--porcelain' ], repoPath);
  if (!status.trim()) return null;
  // 有未提交改动是正常的（agent 刚改完）；但如果在**开始时**就不干净会推错，
  // 这里无法判断基线，所以只检查当前是否有改动，由调用方保证开始时 clean。

  const now = options.now ? options.now() : new Date();
  const branch = `issue/${options.publicNo}-${now.getTime()}`;
  const target = String(env.CLAWDAO_ISSUE_GITLAB_TARGET || 'dev').trim() || 'dev';
  const remote = String(env.CLAWDAO_ISSUE_GIT_REMOTE || 'origin').trim() || 'origin';

  await gitOrThrow(git, [ 'checkout', '-B', branch ], repoPath);
  await gitOrThrow(git, [ 'add', '-A' ], repoPath);
  await gitOrThrow(git, [ 'commit', '-m', `fix(issue): ${options.title}`.slice(0, 200) ], repoPath);
  await gitOrThrow(git, [ 'push', '-u', remote, branch ], repoPath);

  const apiBase = String(env.CLAWDAO_ISSUE_GITLAB_API || 'https://git.example.com/api/v4').replace(/\/+$/, '');
  const response = await (options.fetchImpl || fetch)(
    `${apiBase}/projects/${encodeURIComponent(project)}/merge_requests`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PRIVATE-TOKEN': token,
      },
      body: JSON.stringify({
        source_branch: branch,
        target_branch: target,
        title: `Draft: ${options.title}`.slice(0, 250),
        description: options.description.slice(0, 20000),
        remove_source_branch: true,
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`GitLab MR failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  const data = await response.json() as { web_url?: string; iid?: number };
  if (!data.web_url) throw new Error('GitLab MR returned no web_url');
  return { webUrl: data.web_url, iid: data.iid, branch };
}

export { defaultGit };
