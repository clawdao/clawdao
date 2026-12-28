/**
 * tool-gating.test.ts — v1.0.27-pi follow-up.
 *
 * Contracts the sidecar owes the renderer for the 能力 allowlist +
 * 浏览器操控 gate:
 *   1. No capabilityIds → ALL tools stay active.
 *   2. Non-tool-bearing selection (datetime-tool) → ALL tools stay.
 *   3. MCP server selection → only built-ins + that server's tools.
 *   4. web-search selection → built-ins + web_search.
 *   5. Browser-* skill selection → browser MCP tools allowed when the
 *      browser server is registered, and nothing breaks when it isn't.
 *   6. allowBrowser=false → every browser-class tool is stripped.
 *   7. Unknown ids are treated as MCP server ids and are inert when no
 *      matching tools exist.
 */
import { describe, expect, test } from 'bun:test';

import {
  ISSUE_TOOLS,
  SPACE_TOOLS,
  computeActiveToolNames,
  isBrowserToolName,
  normalizeCapabilityId,
} from '../tool-gating';

const ALL_TOOLS = [
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'find',
  'ls',
  'update_plan',
  'ask_user_question',
  'approval_gate',
  'web_search',
  'mcp__gitlab__getProject',
  'mcp__gitlab__listRepos',
  'mcp__playwright__browser_navigate',
  'mcp__playwright__browser_click',
  'mcp__chrome-devtools__cdp_inspect',
  'mcp__github__searchCode',
];

describe('computeActiveToolNames', () => {
  test('no capabilityIds → all tools stay', () => {
    expect(computeActiveToolNames({ allToolNames: ALL_TOOLS })).toEqual(ALL_TOOLS);
    expect(computeActiveToolNames({ capabilityIds: [], allToolNames: ALL_TOOLS })).toEqual(ALL_TOOLS);
  });

  test('Plan 044 — update_plan stays active under any allowlist (always-on)', () => {
    // Single web-search selection narrows the set, but the plan contract
    // tool must never be hidden behind the 能力 dropdown.
    const out = computeActiveToolNames({ capabilityIds: ['web-search'], allToolNames: ALL_TOOLS });
    expect(out).toContain('update_plan');
    expect(out).toContain('web_search');
    expect(out).not.toContain('mcp__gitlab__getProject');
    expect(isBrowserToolName('update_plan')).toBe(false);
  });

  test('v1.0.30 — ask_user_question + approval_gate always-on (single tool-bearing selection)', () => {
    // User-selected capabilityIds that are tool-bearing used to silently
    // strip these two extension tools (2026-09-07 bug). They are session-
    // core contracts (Modal ask + bash/write/edit gate), not opt-in.
    const out = computeActiveToolNames({ capabilityIds: ['web-search'], allToolNames: ALL_TOOLS });
    expect(out).toContain('ask_user_question');
    expect(out).toContain('approval_gate');
  });

  test('v1.0.30 — ask_user_question + approval_gate survive MCP-only selection', () => {
    const out = computeActiveToolNames({ capabilityIds: ['gitlab'], allToolNames: ALL_TOOLS });
    expect(out).toContain('ask_user_question');
    expect(out).toContain('approval_gate');
    expect(out).toContain('mcp__gitlab__getProject');
  });

  test('non-tool-bearing selection (datetime-tool) → all tools stay', () => {
    const out = computeActiveToolNames({ capabilityIds: ['datetime-tool'], allToolNames: ALL_TOOLS });
    expect(out).toEqual(ALL_TOOLS);
  });

  test('MCP server selection → built-ins + that server only', () => {
    const out = computeActiveToolNames({ capabilityIds: ['gitlab'], allToolNames: ALL_TOOLS });
    expect(out).toContain('read');
    expect(out).toContain('update_plan');
    expect(out).toContain('mcp__gitlab__getProject');
    expect(out).toContain('mcp__gitlab__listRepos');
    expect(out).not.toContain('web_search');
    expect(out).not.toContain('mcp__github__searchCode');
    expect(out).not.toContain('mcp__playwright__browser_navigate');
  });

  test('multiple MCP servers + web-search → combined allowlist', () => {
    const out = computeActiveToolNames({
      capabilityIds: ['gitlab', 'github', 'web-search'],
      allToolNames: ALL_TOOLS,
    });
    expect(out).toContain('web_search');
    expect(out).toContain('update_plan');
    expect(out).toContain('mcp__gitlab__getProject');
    expect(out).toContain('mcp__github__searchCode');
    expect(out).not.toContain('mcp__playwright__browser_navigate');
  });

  test('browser-* skill selection enables browser MCP tools when registered', () => {
    const out = computeActiveToolNames({
      capabilityIds: ['browser-navigate', 'browser-click'],
      allToolNames: ALL_TOOLS,
    });
    expect(out).toContain('mcp__playwright__browser_navigate');
    expect(out).toContain('mcp__playwright__browser_click');
    expect(out).toContain('mcp__chrome-devtools__cdp_inspect');
    expect(out).not.toContain('web_search');
  });

  test('browser-* skill selection with no browser server → built-ins only, no crash', () => {
    const noBrowser = ALL_TOOLS.filter((n) => !isBrowserToolName(n));
    const out = computeActiveToolNames({ capabilityIds: ['browser-navigate'], allToolNames: noBrowser });
    expect(out).toEqual(noBrowser);
  });

  test('allowBrowser=false strips browser-class tools', () => {
    const out = computeActiveToolNames({ allowBrowser: false, allToolNames: ALL_TOOLS });
    expect(out).not.toContain('mcp__playwright__browser_navigate');
    expect(out).not.toContain('mcp__chrome-devtools__cdp_inspect');
    expect(out).toContain('read');
    expect(out).toContain('web_search');
    expect(out).toContain('mcp__gitlab__getProject');
  });

  test('allowBrowser=false wins over browser-* selection', () => {
    const out = computeActiveToolNames({
      capabilityIds: ['browser-navigate'],
      allowBrowser: false,
      allToolNames: ALL_TOOLS,
    });
    expect(out).not.toContain('mcp__playwright__browser_navigate');
    expect(out).toContain('read');
  });

  test('unknown non-MCP id is inert (no matching tools)', () => {
    const out = computeActiveToolNames({ capabilityIds: ['totally-unknown'], allToolNames: ALL_TOOLS });
    expect(out).toEqual(ALL_TOOLS);
  });

  test('issueMode strips ask_user_question even when no capability is selected', () => {
    const out = computeActiveToolNames({ allToolNames: [ ...ALL_TOOLS, ...ISSUE_TOOLS ], issueMode: true });
    expect(out).not.toContain('ask_user_question');
    expect(out).toContain('update_plan');
    expect(out).toContain('read');
    for (const name of ISSUE_TOOLS) expect(out).toContain(name);
  });

  test('normal chat never exposes issue_* tools even though they are registered', () => {
    const out = computeActiveToolNames({ allToolNames: [ ...ALL_TOOLS, ...ISSUE_TOOLS ] });
    for (const name of ISSUE_TOOLS) expect(out).not.toContain(name);
    expect(out).toContain('ask_user_question');
  });

  test('issueMode strips ask_user_question under an allowlist too', () => {
    const out = computeActiveToolNames({
      capabilityIds: ['web-search'],
      allToolNames: ALL_TOOLS,
      issueMode: true,
    });
    expect(out).not.toContain('ask_user_question');
    expect(out).toContain('web_search');
  });

  test('mcp: prefix normalization', () => {
    const out = computeActiveToolNames({ capabilityIds: ['mcp:gitlab'], allToolNames: ALL_TOOLS });
    expect(out).toContain('mcp__gitlab__getProject');
    expect(out).not.toContain('web_search');
    expect(normalizeCapabilityId('mcp@gitlab')).toBe('gitlab');
  });

  // ⭐ v1.0.38 / plan 166 W1-9 —— 空间工具面**必须永远在**。
  //   空间段在系统提示词里承诺了这 5 个工具；若用户选了 tool-bearing 能力就把它们
  //   静默摘掉，模型就「知道空间在哪却没有合规手段」= plan §1.8 的**假能力**。
  describe('⭐ plan 166 W1-9：空间工具面 always-on', () => {
    const WITH_SPACE = [...ALL_TOOLS, ...SPACE_TOOLS];

    test('无能力选择 ⇒ 空间工具全在', () => {
      const out = computeActiveToolNames({ allToolNames: WITH_SPACE });
      for (const name of SPACE_TOOLS) expect(out).toContain(name);
    });

    test('⭐ 选了 tool-bearing 能力（web-search）⇒ 空间工具仍然全在', () => {
      const out = computeActiveToolNames({ capabilityIds: ['web-search'], allToolNames: WITH_SPACE });
      for (const name of SPACE_TOOLS) expect(out).toContain(name);
      // 而 MCP 类工具照旧被收窄（证明 allowlist 模式确实生效了）
      expect(out).not.toContain('mcp__gitlab__getProject');
    });

    test('⭐ 选了 MCP server ⇒ 空间工具仍然全在', () => {
      const out = computeActiveToolNames({ capabilityIds: ['gitlab'], allToolNames: WITH_SPACE });
      for (const name of SPACE_TOOLS) expect(out).toContain(name);
    });

    test('⭐ issueMode（无人值守）⇒ 空间工具仍然全在（它不弹窗）', () => {
      const out = computeActiveToolNames({
        capabilityIds: ['web-search'],
        allToolNames: [...WITH_SPACE, ...ISSUE_TOOLS],
        issueMode: true,
      });
      for (const name of SPACE_TOOLS) expect(out).toContain(name);
      expect(out).not.toContain('ask_user_question');
    });

    test('allowBrowser=false ⇒ 空间工具不受影响（它们不是浏览器类）', () => {
      const out = computeActiveToolNames({ allowBrowser: false, allToolNames: WITH_SPACE });
      for (const name of SPACE_TOOLS) expect(out).toContain(name);
    });
  });
});

// ⭐ plan 197 §24 —— 「＋更多 › 电脑操控」开关的服务端门控。
describe('allowComputerUse gate', () => {
  const WITH_COMPUTER_USE = [
    ...ALL_TOOLS,
    'computer_use_screen_capture',
    'computer_use_ui_tree',
    'computer_use_act',
    'computer_use_local_command',
  ];

  test('缺省 / false ⇒ 4 个 computer_use_* 全部剥离（默认关）', () => {
    for (const allowComputerUse of [undefined, false]) {
      const out = computeActiveToolNames({ allowComputerUse, allToolNames: WITH_COMPUTER_USE });
      for (const name of WITH_COMPUTER_USE) {
        if (name.startsWith('computer_use_')) expect(out).not.toContain(name);
      }
      expect(out).toContain('read');
      expect(out).toContain('mcp__gitlab__getProject');
    }
  });

  test('allowComputerUse=true ⇒ 4 个工具全部放行，其他工具不受影响', () => {
    const out = computeActiveToolNames({ allowComputerUse: true, allToolNames: WITH_COMPUTER_USE });
    for (const name of WITH_COMPUTER_USE) expect(out).toContain(name);
  });

  test('能力选择 / 浏览器开关 / tidyMode 都不会绕过电脑操控门控', () => {
    const out = computeActiveToolNames({
      capabilityIds: ['gitlab'],
      allowBrowser: true,
      allowComputerUse: false,
      allToolNames: WITH_COMPUTER_USE,
    });
    expect(out).not.toContain('computer_use_act');
    expect(out).not.toContain('computer_use_screen_capture');

    const tidy = computeActiveToolNames({
      allowComputerUse: true,
      tidyMode: true,
      allToolNames: WITH_COMPUTER_USE,
    });
    for (const name of tidy) expect(name.startsWith('computer_use_')).toBe(false);
  });
});
