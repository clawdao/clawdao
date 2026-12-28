/**
 * plan092-create-employee-proposal.test.ts —— v1.0.34 / plan 092 守卫
 *
 * ## 守的是什么（真机 2026-11-05 的根因）
 *
 * 用户原话：「AI 提示弹窗，等用户确认，其实没有，用户反复『同意』之后，
 * 才出现弹窗」。
 *
 * 取证结论：`create_employee` 的 **confirm 阶段从不弹窗** —— 它只把
 * approvalId 写进内存、并在工具输出里宣称「已向用户展示以下创建提案」
 * ⇒ 模型据此对用户说「请在弹窗里确认同意一次」⇒ **弹窗那时候还不存在**
 * （老实现把弹窗塞在 commit 阶段）⇒ 用户只能反复口头同意。
 *
 * ⇒ 修法：**提案确认**独立成一条总线事件（只问人，什么都不写），
 *   approvalId **只在人点头之后**才发放。
 *
 * ## 三条守卫
 *
 *   G-1 **事件名只有一份** —— 「跨进程契约」不许两侧各写字面量。
 *        拼错一个字母 ⇒ 事件发出去**没人收**且**没有任何报错**
 *        ⇒ 弹窗永不出现（这就是本 bug 的形状）。
 *   G-2 **桌面桥必须处理提案事件** —— 生产链路里那个 kind 真的有人接。
 *   G-3 **弹窗的自毁时长与 sidecar 同源** —— 两端不许各猜一个数
 *        （plan 085 G3 的同款坑：FE 写死 135s / sidecar 等 60s ⇒ 僵尸窗口）。
 *
 * ⚠️ 静态断言一律**先剥注释**（本仓在同坑栽过三次：Δ155 / Δ164 / fix-39）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripSourceComments } from '../../test-utils/stripSourceComments';
import {
  CREATE_EMPLOYEE_PROPOSAL_KIND,
  CREATE_EMPLOYEE_REQUEST_KIND,
  PROPOSAL_CONFIRM_TIMEOUT_MS,
} from '@clawdao/clawdao/shared/desktop-command-kinds';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_SRC = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(WEB_SRC, '..', '..', '..');
const CLAWDAO_SRC = join(REPO_ROOT, 'packages', 'clawdao', 'src');

/** 递归列出某个目录下的所有 `.ts` / `.tsx` 源文件。 */
function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      listSources(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function readSrc(file: string): string {
  return stripSourceComments(readFileSync(file, 'utf-8'));
}

describe('G-1 —— 总线事件名只有一份真相源（不许两侧各写字面量）', () => {
  it('① 共享常量存在，且值符合契约', () => {
    expect(CREATE_EMPLOYEE_PROPOSAL_KIND).toBe('create-employee-proposal');
    expect(CREATE_EMPLOYEE_REQUEST_KIND).toBe('create-employee-request');
    expect(PROPOSAL_CONFIRM_TIMEOUT_MS).toBeGreaterThan(60_000);
  });

  it('② ⭐⭐⭐ 生产源码里，提案事件名的字面量**只出现在共享模块**', () => {
    const truthFile = join(
      CLAWDAO_SRC,
      'shared',
      'desktop-command-kinds.ts',
    );
    const offenders: string[] = [];
    for (const file of [
      ...listSources(CLAWDAO_SRC),
      ...listSources(join(WEB_SRC)),
    ]) {
      if (file === truthFile) continue;
      const src = readSrc(file);
      if (src.includes(`'${CREATE_EMPLOYEE_PROPOSAL_KIND}'`)) {
        offenders.push(file.replace(REPO_ROOT, '.'));
      }
    }
    expect(
      offenders,
      '事件名被复制成了字面量 ⇒ 两侧可能拼出两个不同的名字 ⇒ 弹窗永不出现',
    ).toEqual([]);
  });
});

describe('G-2 —— 桌面桥必须真的接住提案事件', () => {
  it('① ⭐⭐ 事件分发模块处理提案事件并转给桥接', () => {
    // ⚠️ v1.0.34 / plan 092 W3 —— 分发逻辑已拆到 `agent-server-bus-events.ts`
    //   （主文件被顶过 800 行硬门槛 ⇒ 拆，不加豁免）。
    const dispatcher = readSrc(
      join(WEB_SRC, 'services', 'adapters', 'agent-server-bus-events.ts'),
    );
    expect(dispatcher, '分发模块没有处理提案事件 ⇒ 桌面收不到弹窗请求').toContain(
      'CREATE_EMPLOYEE_PROPOSAL_KIND',
    );
    expect(dispatcher).toContain('handleCreateEmployeeProposalEvent');
    // 主文件必须**真的调**它（不然拆出来就是死代码）。
    const adapter = readSrc(join(WEB_SRC, 'services', 'adapters', 'agent-server.ts'));
    expect(adapter).toContain('dispatchBusKindEvent');
  });

  it('② ⭐⭐ 桥接导出提案事件入口（生产链路有人调）', () => {
    const bridge = readSrc(join(WEB_SRC, 'services', 'bus', 'createEmployeeBridge.tsx'));
    expect(bridge).toContain('export function handleCreateEmployeeProposalEvent');
    // 提案阶段**不许**调 employee_create（这一步只是问人）。
    expect(bridge).toContain('proposalConfirmFn');
  });
});

describe('G-3 —— 弹窗自毁时长与 sidecar 同源', () => {
  it('① ⭐⭐ 桌面侧的兜底时长取自共享常量（不是自己写死的数）', () => {
    const bridge = readSrc(join(WEB_SRC, 'services', 'bus', 'createEmployeeBridge.tsx'));
    expect(bridge).toContain('PROPOSAL_CONFIRM_TIMEOUT_MS');
    // 不许再出现写死的 180_000 / 180000（那就成两份真相了）。
    expect(bridge).not.toMatch(/180_000|180000/);
  });

  it('② ⭐⭐ sidecar 把 timeoutMs 随载荷下发（弹窗知道什么时候该关）', () => {
    const cmd = readSrc(
      join(CLAWDAO_SRC, 'server', 'extensions', 'desktop-command.ts'),
    );
    expect(cmd).toContain('timeoutMs: PROPOSAL_CONFIRM_TIMEOUT_MS');
  });
});
