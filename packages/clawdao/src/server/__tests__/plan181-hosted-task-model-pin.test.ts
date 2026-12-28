/**
 * plan 181 —— 托管承接单的 LLM 404：**钉选模型**的接线守卫 + 错误人话化守卫。
 *
 * ## 事故（本机取证，2026-12-11）
 *
 * 桌面端「任务中心 → 托管任务」报：
 *
 * ```
 * LLM 请求失败: 404: {"message":"Not Found (request_id: be0a1b63-b513-4909-b994-72ed5a608d16)",
 *                    "type":"not_found_error","param":null,"code":"not_found_error"}
 * ```
 *
 * 证据链（`~/.clawdao/logs/agent-server.log` + `~/ClawDao/sessions/employee:issue-fixer:managed-CL-3.jsonl`）：
 *
 * | 事实 | 值 |
 * |---|---|
 * | 失败回合 | `employeeId=issue-fixer` / `sessionKey=…:managed-CL-3` |
 * | 实际用的模型 | `provider=deepseek` / `model=deepseek-v4-pro` / `api=openai-completions` |
 * | 用户自配的 deepseek | `api=anthropic-messages` @ `https://api.deepseek.com/anthropic` |
 * | 拼出的地址 | `https://api.deepseek.com/anthropic/chat/completions` ⇒ **404** |
 * | 对照组（普通会话 / 派工） | 钉了 `minimax-cn/MiniMax-M3.1-Flash` ⇒ 200 |
 *
 * ⇒ **根因：托管 / 抢单两条链路不钉模型** ⇒ SDK 从内置目录挑了
 *   `deepseek-v4-pro` ⇒ provider composer 把用户自配的 provider 级 baseUrl
 *   盖到它身上、保留内置 api ⇒ 端点 / 协议混搭 ⇒ 上游 404。
 *
 * 本守卫盯三件事：
 *   ① **托管链路真的钉了模型**（接线层，behavioral）；
 *   ② **公开 issue 抢单链路也接上了同一个钉选**（接线层，源码守卫）；
 *   ③ **404 不再把原始 JSON 甩给用户**（文案层）。
 *
 * Run with: bun test src/server/__tests__/plan181-hosted-task-model-pin.test.ts
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { RosterEmployee } from '../extensions/employee-roster';
import { buildModelUnavailableErrorMessage, isModelUnavailableError } from '../assistant-failure';
import type { AgentClaim, AgentIssue, IssueAgentClient } from '../issue-agent/client';
import { buildRunManaged } from '../managed-issues/boot';
import { humanizeManagedError } from '../managed-issues/error-copy';
import type { EmployeePromptRequest, EmployeePromptResponse } from '../pi-runtime';

let tmpRoot: string;
let savedConfig: string | undefined;
let savedManagedEmployee: string | undefined;
let savedIssueEmployee: string | undefined;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-plan181-'));
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  savedManagedEmployee = process.env.CLAWDAO_MANAGED_EMPLOYEE_ID;
  savedIssueEmployee = process.env.CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID;
  process.env.CLAWDAO_CONFIG_HOME = join(tmpRoot, 'cfg');
  delete process.env.CLAWDAO_MANAGED_EMPLOYEE_ID;
  delete process.env.CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID;
});

afterEach(() => {
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  if (savedManagedEmployee === undefined) delete process.env.CLAWDAO_MANAGED_EMPLOYEE_ID;
  else process.env.CLAWDAO_MANAGED_EMPLOYEE_ID = savedManagedEmployee;
  if (savedIssueEmployee === undefined) delete process.env.CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID;
  else process.env.CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID = savedIssueEmployee;
  rmSync(tmpRoot, { recursive: true, force: true });
});

function rosterEmployee(over: Partial<RosterEmployee> & { id: string }): RosterEmployee {
  return {
    name: over.id,
    title: null,
    role: 'member',
    status: 'created',
    orgId: 'org-1',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: null,
    personality: null,
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: null,
    modelName: null,
    canDelegate: false,
    canEscalate: true,
    isFallback: false,
    toolAccess: 'readwrite',
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...over,
  };
}

/** CEO（role='director'）那条记录 —— 用户自配模型的落点。 */
const DIRECTOR = rosterEmployee({
  id: 'ceo-1',
  name: 'Alex',
  role: 'director',
  modelProvider: 'minimax-cn',
  modelName: 'MiniMax-M3.1-Flash',
});

const ISSUE: AgentIssue = {
  publicNo: 'CL-3',
  type: 'bug',
  status: 'in_progress',
  title: '标题',
  priority: 2,
  bodyMd: '正文',
  env: {},
  labels: [],
  answers: {},
  votes: 0,
  comments: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const CLAIM: AgentClaim = {
  issue: ISSUE,
  leaseToken: '',
  leaseExpiresAt: '',
};

/** 剥掉注释后再匹配（量具纪律：读源码的守卫必须先剥注释）。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('plan 181 ① — 托管链路真的钉了模型（接线层）', () => {
  test('请求带上 CEO 那条记录的模型 + strictModelPin', async () => {
    const seen: EmployeePromptRequest[] = [];
    const runManaged = buildRunManaged({} as unknown as IssueAgentClient, {
      roster: [DIRECTOR],
      promptEmployee: async (_employeeId, req) => {
        seen.push(req);
        return {
          success: true,
          sessionKey: 'k',
          employeeId: 'issue-fixer',
          reply: '[结论:已完成]\n好了',
        } as EmployeePromptResponse;
      },
    });

    await runManaged(CLAIM, { workdir: tmpRoot, lease: false });

    expect(seen.length).toBe(1);
    expect(seen[0].modelProvider).toBe('minimax-cn');
    expect(seen[0].modelName).toBe('MiniMax-M3.1-Flash');
    // ⭐ 钉上了就必须**钉死**：钉不上要失败并回报，绝不静默换一个模型。
    expect(seen[0].strictModelPin).toBe(true);
  });

  test('执行员工自己配了模型 ⇒ 用它那份（不是 CEO 的）', async () => {
    const seen: EmployeePromptRequest[] = [];
    const runManaged = buildRunManaged({} as unknown as IssueAgentClient, {
      roster: [
        rosterEmployee({
          id: 'issue-fixer',
          modelProvider: 'deepseek',
          modelName: 'deepseek-flash',
        }),
        DIRECTOR,
      ],
      promptEmployee: async (_employeeId, req) => {
        seen.push(req);
        return { success: true, sessionKey: 'k', employeeId: 'issue-fixer', reply: 'ok' } as EmployeePromptResponse;
      },
    });

    await runManaged(CLAIM, { workdir: tmpRoot, lease: false });

    expect(seen[0].modelProvider).toBe('deepseek');
    expect(seen[0].modelName).toBe('deepseek-flash');
  });

  test('员工与 CEO 都没配模型 ⇒ **不传** modelProvider（语义与今天一致，由调用方告警）', async () => {
    const seen: EmployeePromptRequest[] = [];
    const runManaged = buildRunManaged({} as unknown as IssueAgentClient, {
      roster: [rosterEmployee({ id: 'other' })],
      promptEmployee: async (_employeeId, req) => {
        seen.push(req);
        return { success: true, sessionKey: 'k', employeeId: 'issue-fixer', reply: 'ok' } as EmployeePromptResponse;
      },
    });

    await runManaged(CLAIM, { workdir: tmpRoot, lease: false });

    expect(seen.length).toBe(1);
    expect(seen[0].modelProvider).toBeUndefined();
    expect(seen[0].modelName).toBeUndefined();
    expect(seen[0].strictModelPin).toBeUndefined();
  });
});

describe('plan 181 ② — 公开 issue 抢单链路接的是**同一个**钉选（源码守卫）', () => {
  const source = readFileSync(
    join(import.meta.dir, '..', 'issue-agent', 'boot.ts'),
    'utf-8',
  );
  const code = stripComments(source);

  test('issue-agent/boot.ts 必须解析钉选', () => {
    expect(code).toContain('resolveUnattendedModelPin(');
  });

  test('issue-agent/boot.ts 必须用**共享的**摊平实现（不许自己写一份）', () => {
    expect(code).toContain('unattendedModelPinFields(');
  });

  test('两条链路都不许漏掉 strictModelPin（由共享实现保证）', () => {
    // 共享实现里 strictModelPin 恒为 true —— 这里盯住共享实现本身。
    const shared = stripComments(
      readFileSync(
        join(import.meta.dir, '..', 'extensions', 'unattended-model-pin.ts'),
        'utf-8',
      ),
    );
    expect(shared).toContain('strictModelPin: true');
  });
});

describe('plan 181 ③ — 404 不再把原始 JSON 甩给用户（G16）', () => {
  /** 用户截图里的**逐字**原文。 */
  const REAL_404 =
    'LLM 请求失败: 404: {"message":"Not Found (request_id: be0a1b63-b513-4909-b994-72ed5a608d16)",' +
    '"type":"not_found_error","param":null,"code":"not_found_error"}';

  test('认得出「模型 / 端点不存在」', () => {
    expect(isModelUnavailableError(REAL_404)).toBe(true);
  });

  test('认不出别的失败（401 / 429 / 空）', () => {
    expect(isModelUnavailableError('LLM 请求失败: 401 Unauthorized (invalid api key)')).toBe(false);
    expect(isModelUnavailableError('LLM 请求失败: 429 rate limit exceeded')).toBe(false);
    expect(isModelUnavailableError('')).toBe(false);
    expect(isModelUnavailableError(undefined)).toBe(false);
  });

  test('文案是人话 + 有出口，**不含**原始 JSON', () => {
    const message = buildModelUnavailableErrorMessage(REAL_404);
    expect(message).toBeTruthy();
    expect(message).toContain('404');
    expect(message).toContain('设置 → 模型');
    // G16：原始 JSON / 内部结构不外泄；但 request_id 要留着（上游排查用）。
    expect(message).not.toContain('not_found_error');
    expect(message).not.toContain('{"message"');
    expect(message).toContain('be0a1b63-b513-4909-b994-72ed5a608d16');
  });

  test('任务中心那条气泡走的是同一个人话化出口', () => {
    const shown = humanizeManagedError(REAL_404);
    expect(shown).toContain('模型或端点不存在');
    expect(shown).not.toContain('not_found_error');
    expect(shown).not.toContain('{"message"');
  });

  test('其它错误仍原样透传（不吞细节）', () => {
    expect(humanizeManagedError('LLM 请求失败: 401 Unauthorized (invalid api key)'))
      .toContain('401');
    expect(humanizeManagedError('')).toBe('执行失败（没有拿到具体原因）');
    expect(humanizeManagedError('The operation was aborted.')).toBe('执行被中止');
  });
});
