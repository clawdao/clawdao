/**
 * issue-agent/boot.ts —— 修复终端 runner 的启动/停止单例（plan 099 / Phase 3）
 *
 * 只在**受控修复终端**启动：有配对凭据 + 显式 `CLAWDAO_ISSUE_AGENT_ENABLED=1`
 * + 配置了仓库路径。普通用户终端没有凭据，不会启动。
 *
 * @module server/issue-agent/boot
 */
import { issueAgentRepoPathSetting } from '../managed-issues/config';
import { resolveUnattendedModelPin, unattendedModelPinFields } from '../extensions/unattended-model-pin';
import { IssueAgentClient } from './client';
import { loadCredentials } from './credentials';
import { IssueAgentRunner } from './runner';

let runner: IssueAgentRunner | null = null;

export interface StartIssueAgentResult {
  started: boolean;
  reason?: string;
}

export async function startIssueAgentRunner(): Promise<StartIssueAgentResult> {
  if (runner?.isRunning()) return { started: true };
  const cred = loadCredentials();
  if (!cred) return { started: false, reason: 'not-paired' };
  // ⭐ v1.0.35 / plan 122 W7 · D1 —— 不再只认 env：
  //   env 优先，其次 `<configHome>/daemon.json` 的 `issueAgent.repoPath`
  //   （桌面端 Tauri 形态没有 CLI daemon 那层 env 注入）。
  const repoPath = issueAgentRepoPathSetting();
  if (!repoPath) return { started: false, reason: 'missing-repo-path' };

  const client = new IssueAgentClient({
    baseUrl: cred.serverUrl,
    token: cred.deviceToken,
  });
  const { promptEmployee } = await import('../pi-runtime');
  const mode = process.env.CLAWDAO_ISSUE_AGENT_ROLE === 'triage' ? 'triage' : 'fix';
  const employeeId = mode === 'triage' ? 'issue-triage' : 'issue-fixer';
  // ⭐⭐⭐ v1.0.39 / plan 181 —— **无人值守回合必须钉选模型**。
  //
  // 与托管承接单（`managed-issues/boot.ts`）**同一条机制、同一份实现**
  // ⇒ 这条链路曾经与托管单一起踩同一个坑：不钉模型 ⇒ SDK 从内置目录挑
  // `deepseek/deepseek-v4-pro` ⇒ 与用户自配 provider 的 baseUrl 混搭 ⇒ 上游 404。
  const modelPin = resolveUnattendedModelPin({ employeeId });
  if (modelPin) {
    console.log(
      `[issue-agent] model pin for ${employeeId}: ` +
        `${modelPin.provider}/${modelPin.model} (source=${modelPin.source})`,
    );
  } else {
    console.warn(
      `[issue-agent] no model pin for ${employeeId} — ` +
        'will fall back to the sidecar default (员工与 CEO 都没配模型)',
    );
  }
  runner = new IssueAgentRunner({
    client,
    repoPath,
    employeeId,
    mode,
    prompt: async input => {
      const result = await promptEmployee(employeeId, {
        prompt: input.prompt,
        sessionId: input.sessionId,
        cwd: input.cwd,
        issueMode: true,
        signal: input.signal,
        issueToolContext: input.issueToolContext,
        // ⭐ plan 181 —— 钉了模型就**钉死**（fix-52 的同一条纪律）；
        //   字段展开走**共享实现** `unattendedModelPinFields`（§10 单一机制）。
        ...unattendedModelPinFields(modelPin),
      });
      return {
        success: result.success,
        reply: result.reply,
        error: result.error,
      };
    },
  });
  runner.start();
  return { started: true };
}

export function stopIssueAgentRunner(): void {
  runner?.stop();
  runner = null;
}

export function issueAgentRunnerStatus(): Record<string, unknown> {
  return {
    running: runner?.isRunning() ?? false,
    repoPath: issueAgentRepoPathSetting(),
  };
}
