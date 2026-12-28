/**
 * approval-gate-mcp.test.ts —— v1.0.39 / plan 172 W2-1 守卫。
 *
 * 守的是「**可写型 MCP 工具真的进了审批闸门**」（M5 + M7）：
 *
 * | 工具 | 判定 |
 * |---|---|
 * | `bash` / `powershell` / `write` / `edit` | 拦（既有行为） |
 * | `mcp__*` 且声明 `readOnlyHint=true` | 放行（只读不打扰） |
 * | `mcp__*` 且**没登记标注** | 拦（fail-closed，167 D2=A） |
 * | 其它 | 放行 |
 *
 * ⭐ 判定只允许有一处实现（`resolveGateDecision`）——
 *   渲染侧**不许**再判一次（否则两端会漂：sidecar 放行、UI 却弹窗）。
 *
 * @module server/extensions/__tests__/approval-gate-mcp
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGateDecision, summarizeApprovalArgs } from '../approval-gate';
import {
  registerMcpToolAccess,
  clearMcpToolAccessForServer,
  listMcpToolAccess,
  isMcpToolName,
} from '../mcp-tool-access';
import { stripComments } from '../../__tests__/helpers/strip-comments';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, '..', '..');

beforeEach(() => {
  for (const key of listMcpToolAccess().keys()) listMcpToolAccess().delete(key);
});

describe('plan 172 W2-1 —— 可写 MCP 工具进闸门', () => {
  it('⭐ 内置的可写工具仍然拦（既有行为不许退化）', () => {
    for (const name of ['bash', 'powershell', 'write', 'edit']) {
      expect(resolveGateDecision(name).gated, `${name} 必须被拦`).toBe(true);
    }
    expect(resolveGateDecision('read').gated).toBe(false);
  });

  it('⭐⭐ 可写 MCP 工具 ⇒ 拦（外部 MCP 不许不经批准改外部系统）', () => {
    registerMcpToolAccess('mcp__tencent_docs__create_doc', {
      serverId: 'tencent-docs',
      toolName: 'create_doc',
      readOnly: false,
      basis: '工具没有声明 annotations.readOnlyHint ⇒ 按可写处理（fail-closed）',
    });
    const d = resolveGateDecision('mcp__tencent_docs__create_doc');
    expect(d.gated).toBe(true);
    expect(d.mcp?.serverId).toBe('tencent-docs');
    expect(d.mcp?.toolName).toBe('create_doc');
    expect(d.mcp?.readOnly).toBe(false);
    expect(d.basis).toContain('fail-closed');
  });

  it('⭐ 只读 MCP 工具 ⇒ 放行（否则弹窗会淹没用户）', () => {
    registerMcpToolAccess('mcp__gitlab__list_issues', {
      serverId: 'gitlab',
      toolName: 'list_issues',
      readOnly: true,
      basis: '工具声明了 annotations.readOnlyHint=true（只读）⇒ 不需要审批',
    });
    const d = resolveGateDecision('mcp__gitlab__list_issues');
    expect(d.gated).toBe(false);
    expect(d.mcp?.readOnly).toBe(true);
  });

  it('⭐⭐ 没登记标注的 MCP 工具 ⇒ 按可写拦下来（fail-closed）', () => {
    const d = resolveGateDecision('mcp__unknown_server__do_something');
    expect(d.gated).toBe(true);
    expect(d.mcp?.readOnly).toBe(false);
    expect(d.basis).toContain('fail-closed');
  });

  it('⭐ 重新注册同一个 server 前清旧标注（判定不会漂）', () => {
    registerMcpToolAccess('mcp__srv__t', {
      serverId: 'srv',
      toolName: 't',
      readOnly: true,
      basis: 'x',
    });
    expect(resolveGateDecision('mcp__srv__t').gated).toBe(false);

    clearMcpToolAccessForServer('srv');
    // 清掉之后 ⇒ 回到「没标注 ⇒ 按可写」。
    expect(resolveGateDecision('mcp__srv__t').gated).toBe(true);
  });

  it('⭐ MCP 工具名前缀判定只有一处实现', () => {
    expect(isMcpToolName('mcp__a__b')).toBe(true);
    expect(isMcpToolName('bash')).toBe(false);
  });

  it('⭐ 参数摘要：长参数被截断到 200 字', () => {
    expect(summarizeApprovalArgs({ a: 1 })).toBe('{"a":1}');
    expect(summarizeApprovalArgs(undefined)).toBe('');
    const long = summarizeApprovalArgs({ text: 'x'.repeat(500) });
    expect(long.length).toBeLessThanOrEqual(201);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('plan 172 W2-1 —— 两端不各判一次（单一机制）', () => {
  const gateSrc = stripComments(
    readFileSync(join(SERVER_DIR, 'extensions', 'approval-gate.ts'), 'utf8'),
  );

  it('⭐ 闸门用 `resolveGateDecision` 判定（不是内联 `GATED_TOOLS.has`）', () => {
    expect(gateSrc).toContain('resolveGateDecision(');
    // 事件处理器里不许再出现裸的 `GATED_TOOLS.has(event.toolName)`。
    expect(gateSrc).not.toContain('GATED_TOOLS.has(event.toolName)');
  });

  it('⭐ 审批载荷带 mcp 信息（server / 工具 / 只读徽标 / 判定依据）', () => {
    expect(gateSrc).toContain('mcp: gate.mcp');
    expect(gateSrc).toContain('argsSummary');
    expect(gateSrc).toContain('readOnly');
  });

  it('⭐ 无订阅者 ⇒ 放行 + 记日志（后台派工不被拦死，167 D3=A）', () => {
    expect(gateSrc).toContain('busGetSubscriberCount');
    expect(gateSrc).toContain('no interactive subscriber');
  });
});
