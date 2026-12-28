/**
 * fix-71 —— **CEO 派工激活** 的守卫（plan 071 W1/W2/W3）。
 *
 * ⭐ 它守的是三件**曾经全部失效**的事：
 *
 * 1. **角色提示词真值在侧写**（W2）
 *    —— 此前 `getOrCreateEmployeeSession` 把 FE 传来的 systemPrompt 只拿去算指纹，
 *       建会话时硬编码 `You are employee <id>.`
 *       ⇒ 前端拼的「组织结构 / 调度策略」整段蒸发 ⇒ CEO 不知道有谁可派。
 * 2. **派工闸门读数据库真值**（W1/W3）
 *    —— 此前 `can_delegate` / `max_concurrent_tasks` 在 employees 表里**没有列**
 *       ⇒ 闸门恒真 ⇒ 派工语义形同虚设。
 * 3. **应用冲突不阻断任务**（W1）
 *    —— 用户选的应用 A 与员工常驻应用 B 冲突时，阶梯必须给出
 *       「中转 / 征询 / 兜底」三档，**任何一档都不能拒绝执行**。
 *
 * @see docs/plans/v1/v1.0.32/071-ceo-dispatch-activation.md
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { stripComments } from './helpers/strip-comments';
import { _resetMainDbForTests } from '../db';

import {
  isDispatchable,
  defaultMaxConcurrentTasks,
  resolveConflict,
  buildConflictQuestion,
  checkDispatchPermission,
  resolveSourceProfile,
  recordTemporaryOrchestration,
  DISPATCH_TO_EMPLOYEE_TOOL_NAME,
} from '../extensions/dispatch-to-employee';
import {
  shouldBlockSelfWork,
  shouldBlockOutputAfterDispatch,
  shouldCountCeoOutput,
  MAX_BLOCKS_PER_TURN,
  MAX_OUTPUT_BLOCKS_AFTER_DISPATCH,
} from '../extensions/dispatch-first-gate';
import {
  verdictA7,
  recordDispatch,
  recordEmployeeOutput,
  recordDelegateAnswer,
  recordCeoOutputAttempt,
  recordCeoOutputBlocked,
  getTurnMetrics,
  resetTurnMetrics,
  __resetAllTurnMetrics,
} from '../extensions/dispatch-metrics';
import {
  resetDispatchState,
  markDispatched,
  getDispatchState,
  countDispatchBlock,
  countOutputBlock,
  __resetAllDispatchStates,
} from '../extensions/dispatch-state';
import {
  selectRelevantSkills,
  scoreSkill,
  type SkillLike,
} from '../skills/skill-layers';
// ⭐ v1.0.33 / fix-41 —— 按需层正文的**唯一格式真值**（与 web 读侧剥离器共用）。
import {
  buildSkillDetailBlock,
  SKILL_DETAIL_BLOCK_TITLE,
} from '../../shared/skill-detail-block';
import {
  renderCompactRoster,
  employeeRoleBrief,
  samePath,
  isGhostEmployeeRow,
  readRoster,
  type RosterEmployee,
  type CanvasGraph,
} from '../extensions/employee-roster';
import {
  buildCeoRoleSection,
  buildEmployeeRoleSection,
  mergeWithRoleSection,
  stripFeRosterSection,
} from '../prompt/system-prompt';

/* ------------------------------------------------------------------ 夹具 */

function emp(over: Partial<RosterEmployee> & { id: string }): RosterEmployee {
  return {
    name: over.id,
    title: null,
    role: 'member',
    status: 'ready',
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
    canDelegate: null,
    canEscalate: null,
    isFallback: false,
    toolAccess: 'readwrite',
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...over,
  };
}

function graph(
  nodes: Array<[employeeId: string, nodeId: string]>,
  edges: Array<[sourceNode: string, targetNode: string]>,
): CanvasGraph {
  const nodeByEmployee = new Map<string, string>();
  const employeeByNode = new Map<string, string>();
  for (const [employeeId, nodeId] of nodes) {
    nodeByEmployee.set(employeeId, nodeId);
    employeeByNode.set(nodeId, employeeId);
  }
  return {
    nodeByEmployee,
    employeeByNode,
    edges: edges.map(([sourceId, targetId]) => ({ sourceId, targetId, edgeType: 'hierarchy' })),
  };
}

/* ------------------------------------------------- ① 角色提示词真值（W2） */

describe('fix-71 W2 —— 角色提示词真值在侧写', () => {
  test('⭐ CEO 角色段含**花名册**与**调度策略**', () => {
    const roster = [
      emp({ id: 'alex', name: 'Alex', role: 'director', roleTitle: 'CEO' }),
      emp({ id: 'nova', name: 'Nova', roleTitle: '内容策划', capabilities: ['copywriting'] }),
    ];
    const section = buildCeoRoleSection(roster);
    expect(section).toContain('组织结构');
    expect(section).toContain('调度策略');
    expect(section).toContain('nova');
    expect(section).toContain('copywriting');
    // ⭐ 花名册里要带 id（模型要拿 id 去 dispatch_to_employee）
    expect(section).toContain('- alex |');
  });

  test('⭐ 员工的角色段含自己的角色 / 目标 / 能力 / 权限', () => {
    const roster = [
      emp({
        id: 'rex',
        name: 'Rex',
        roleTitle: '视觉设计专家',
        roleGoal: '把文案转成视觉素材',
        skills: ['image-generation'],
        toolAccess: 'read',
      }),
    ];
    const section = buildEmployeeRoleSection('rex', roster);
    expect(section).toContain('视觉设计专家');
    expect(section).toContain('把文案转成视觉素材');
    expect(section).toContain('image-generation');
    expect(section).toContain('只读');
  });

  test('⭐ FE 自带的「组织结构」段要被去掉（不出现两份花名册）', () => {
    const fe = ['# 角色\n前端拼的角色', '# 组织结构\n组织共有 5 名员工：\n- old | 旧名册', '# 记忆\n记忆片段'].join(
      '\n\n',
    );
    const stripped = stripFeRosterSection(fe);
    expect(stripped).not.toContain('组织结构');
    expect(stripped).toContain('# 角色');
    expect(stripped).toContain('# 记忆');

    const merged = mergeWithRoleSection(fe, '# 角色（侧写）\n侧写的花名册');
    expect(merged).toContain('侧写的花名册');
    expect(merged).not.toContain('旧名册');
    expect(merged).toContain('记忆片段');
  });

  test('⭐ 两种花名册标题都要剥（FE 生产用的那段标题不是 markdown 标题）', () => {
    const fe = [
      '# 角色\n前端拼的角色',
      '当前团队可调配的员工：\n- Lisa (ID: x)：直播策划 — 擅长直播脚本\n  [标签: live]',
      '# 记忆\n记忆片段',
    ].join('\n\n');
    const stripped = stripFeRosterSection(fe);
    // ⭐ 生产真正在用的那段（ceo-chat-service.ts:226）必须被剥掉
    expect(stripped).not.toContain('当前团队可调配的员工');
    expect(stripped).not.toContain('Lisa (ID: x)');
    // 其余内容保留
    expect(stripped).toContain('# 角色');
    expect(stripped).toContain('# 记忆');
  });

  test('⭐ 侧写角色段在前，FE 提示词保留在后', () => {
    const merged = mergeWithRoleSection('# 记忆\nx', '# 角色（侧写）\ny');
    expect(merged.indexOf('侧写')).toBeLessThan(merged.indexOf('记忆'));
  });
});

/* --------------------------------------------------- ② 派工闸门（W1/W3） */

describe('fix-71 W1/W3 —— 派工闸门', () => {
  test('⭐ offline / frozen 的员工不可派工', () => {
    expect(isDispatchable(emp({ id: 'a', status: 'ready' }))).toBe(true);
    expect(isDispatchable(emp({ id: 'a', status: 'offline' }))).toBe(false);
    expect(isDispatchable(emp({ id: 'a', status: 'frozen' }))).toBe(false);
  });

  test('⭐ 并发上限：显式值优先，其次按角色/兜底兜底', () => {
    expect(defaultMaxConcurrentTasks(emp({ id: 'a', maxConcurrentTasks: 5 }))).toBe(5);
    expect(defaultMaxConcurrentTasks(emp({ id: 'a', role: 'director' }))).toBe(4);
    expect(defaultMaxConcurrentTasks(emp({ id: 'a', role: 'member' }))).toBe(2);
    expect(defaultMaxConcurrentTasks(emp({ id: 'a', role: 'member', isFallback: true }))).toBe(1);
  });

  test('⭐ 工具名固定（渲染层与守卫都靠它）', () => {
    expect(DISPATCH_TO_EMPLOYEE_TOOL_NAME).toBe('dispatch_to_employee');
  });
});

/* ------------------------------------------- ③ 应用冲突阶梯（W1，不阻断） */

describe('fix-71 W1 —— 应用冲突阶梯（**不能阻断任务**）', () => {
  const target = emp({
    id: 'rex',
    name: 'Rex',
    roleTitle: '视觉设计',
    appLinks: [{ projectId: 'p-b', name: 'B 应用', path: '/tmp/b' }],
  });

  test('⭐ 无冲突（同应用 / 没有常驻应用）⇒ 直接派', () => {
    const r = resolveConflict({
      sessionCwd: '/tmp/b',
      target,
      roster: [target],
      ownerId: 'ceo',
      graph: graph([], []),
    });
    expect(r.kind).toBe('direct');
  });

  test('⭐ 画布上有「在当前应用里的中转节点」⇒ 转派给它', () => {
    const relay = emp({
      id: 'nova',
      name: 'Nova',
      appLinks: [{ projectId: 'p-a', name: 'A 应用', path: '/tmp/a' }],
    });
    const r = resolveConflict({
      sessionCwd: '/tmp/a',
      target,
      roster: [target, relay],
      ownerId: 'ceo',
      graph: graph(
        [
          ['nova', 'node-nova'],
          ['rex', 'node-rex'],
        ],
        [['node-nova', 'node-rex']],
      ),
    });
    expect(r.kind).toBe('relay');
    if (r.kind === 'relay') expect(r.relay.id).toBe('nova');
  });

  test('⭐ 当前会话（CEO）就是目标的父节点 ⇒ CEO 中转（不打扰用户）', () => {
    const r = resolveConflict({
      sessionCwd: '/tmp/a',
      target,
      roster: [target],
      ownerId: 'ceo',
      graph: graph(
        [
          ['ceo', 'node-ceo'],
          ['rex', 'node-rex'],
        ],
        [['node-ceo', 'node-rex']],
      ),
    });
    expect(r.kind).toBe('relay');
  });

  test('⭐ 没有任何编排关系 ⇒ 问用户（**不是拒绝**）', () => {
    const r = resolveConflict({
      sessionCwd: '/tmp/a',
      target,
      roster: [target],
      ownerId: 'ceo',
      graph: graph([], []),
    });
    expect(r.kind).toBe('ask');
    if (r.kind === 'ask') {
      expect(r.sessionProject).toBe('/tmp/a');
      expect(r.homeProject).toBe('/tmp/b');
    }
  });

  test('⭐ 征询用户的三选项：默认 = 在员工常驻应用执行（任务不中断）', () => {
    const q = buildConflictQuestion(target, '/tmp/a', '/tmp/b');
    expect(q.options.length).toBeGreaterThanOrEqual(2);
    expect(q.options.some((o) => o.recommended === true)).toBe(true);
    expect(q.options[0]!.label).toContain('/tmp/b');
  });
});

/* ------------------------------------------------------- ④ 花名册渲染 */

describe('fix-71 —— 花名册渲染', () => {
  test('⭐ 精简名册带 id / 职位 / 能力 / 常驻应用 / 状态', () => {
    const text = renderCompactRoster([
      emp({
        id: 'nova',
        name: 'Nova',
        roleTitle: '内容策划',
        capabilities: ['copywriting', 'summarizer'],
        appLinks: [{ projectId: 'p', name: '图像工厂', path: '/tmp/factory' }],
      }),
    ]);
    expect(text).toContain('nova');
    expect(text).toContain('内容策划');
    expect(text).toContain('copywriting');
    expect(text).toContain('图像工厂');
    expect(text).toContain('ready');
  });

  test('⭐ 路径比较（大小写 / 分隔符归一）', () => {
    expect(samePath('/tmp/b/', '/tmp/b')).toBe(true);
    expect(samePath('C:\\apps\\b', 'c:/apps/b')).toBe(true);
    expect(samePath('/tmp/b', '/tmp/c')).toBe(false);
  });

  test('⭐ 角色简报带「权限」说明（机器判定的部分要看得见）', () => {
    const brief = employeeRoleBrief(emp({ id: 'x', toolAccess: 'none' }));
    expect(brief).toContain('不能读写文件');
  });
});

/* ------------------------------------------------- ⑤ 接线级守卫（源码扫描） */

describe('fix-71 —— 接线级守卫（防止根因被改回去）', () => {
  const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
  const piRuntime = readFileSync(join(SERVER_DIR, 'pi-runtime.ts'), 'utf-8');
  // ⭐ 剥注释后再数（注释里提到那个占位符是**说明历史**，不是代码）。
  const piRuntimeCode = stripComments(piRuntime);

  test('⭐ getOrCreateEmployeeSession **不再**硬编码 `You are employee`（根因 A）', () => {
    // ⭐ 那个占位符**只允许**作为「FE 没给提示词时的兜底」出现一次；
    //    真正建会话用的必须是**合成后**的 effectiveSystemPrompt。
    const occurrences = piRuntimeCode.split('`You are employee ${employeeId}.`').length - 1;
    expect(occurrences).toBe(1);
    expect(piRuntimeCode).toContain('mergeWithRoleSection(systemPrompt, roleSection)');
    // createSession 的第二个实参必须是合成后的提示词
    expect(piRuntimeCode).toMatch(/createSession\(\s*sessionKeyForRole,\s*effectiveSystemPrompt,/);
  });

  test('⭐ 派工扩展注册在 extensionFactories 里（根因 B）', () => {
    expect(piRuntimeCode).toContain('createDispatchExtensionFor');
    // 注册点在 extensionFactories 数组里（不是只在文件里定义）
    const idx = piRuntimeCode.indexOf('createDispatchExtensionFor(sessionKey)');
    expect(idx).toBeGreaterThan(-1);
  });

  /**
   * ⭐⭐ v1.0.34 / plan 093 —— **per-session 守卫**（根因 C）。
   *
   * 真机 2026-11-06：派工扩展是**模块级单例** ⇒ 它认不出「自己是谁派
   * 出去的」⇒ 只能运行时反查「最近活跃会话」⇒ 并发时 CEO 的派工被算成
   * 员工的 ⇒ `CANNOT_DELEGATE: 调度源「Jobs」未开启 canDelegate`。
   *
   * ⇒ 守卫必须钉死：**每个会话建一份**扩展实例，且**闭包持有 sessionKey**。
   */
  test('⭐ 派工扩展是 **per-session** 的（闭包持有 sessionKey，根因 C）', () => {
    // ① 工厂按会话创建
    expect(piRuntimeCode).toContain('createDispatchExtensionFor(sessionKey)');
    // ② 工厂把 sessionKey 注入 deps（不是运行时反查）
    expect(piRuntimeCode).toMatch(/createDispatchToEmployeeExtension\(\{\s*\.\.\.dispatchDepsBase,\s*sessionKey\s*\}\)/);
    // ③ **禁止**模块级单例（所有会话共用一份）
    expect(piRuntimeCode).not.toMatch(/const\s+dispatchToEmployeeExtension\s*=/);
  });

  test('⭐ skillsOverride 收窄了注入 prompt 的技能目录（W2 的 token 大头）', () => {
    expect(piRuntimeCode).toContain('skillsOverride: trimSkillDescriptions');
  });

  test('⭐ 量具记的是**真正发出去**的那份（routes/employee.ts）', () => {
    const routes = readFileSync(join(SERVER_DIR, 'routes', 'employee.ts'), 'utf-8');
    expect(routes).toContain('effectivePromptChars');
  });
});

/* ------------------------------------------- ⑤ A5：派工闸门读**真值** */

describe('fix-71 —— A5：can_delegate 闸门读数据库真值', () => {
  test('⭐ CEO 的真身是 employees 表里那条 director 行（不是 id=ceo）', () => {
    const roster = [
      emp({ id: 'alex', name: 'Alex', role: 'director', canDelegate: false }),
      emp({ id: 'lisa', name: 'Lisa', role: 'member' }),
    ];
    // ⭐ ownerId='ceo' 查不到行 ⇒ 必须回落到 director 那行
    const source = resolveSourceProfile(roster, 'ceo');
    expect(source?.id).toBe('alex');
    expect(source?.canDelegate).toBe(false);

    // ⇒ 闸门必须拒（此前这里恒不成立 ⇒ 闸门形同虚设）
    const denied = checkDispatchPermission({
      source,
      target: roster[1]!,
      ownerId: 'ceo',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe('CANNOT_DELEGATE');
  });

  test('⭐ canDelegate 未设置 / 为 true ⇒ 放行', () => {
    const roster = [
      emp({ id: 'alex', name: 'Alex', role: 'director', canDelegate: true }),
      emp({ id: 'lisa', name: 'Lisa', role: 'member' }),
    ];
    const source = resolveSourceProfile(roster, 'ceo');
    const allowed = checkDispatchPermission({ source, target: roster[1]!, ownerId: 'ceo' });
    expect(allowed.allowed).toBe(true);
  });

  test('⭐ 目标 offline/frozen ⇒ 拒；自派 ⇒ 拒', () => {
    const source = emp({ id: 'alex', role: 'director', canDelegate: true });
    const off = emp({ id: 'lisa', status: 'offline' });
    expect(
      checkDispatchPermission({ source, target: off, ownerId: 'ceo' }).code,
    ).toBe('TARGET_UNAVAILABLE');
    const self = emp({ id: 'alex', role: 'director' });
    expect(
      checkDispatchPermission({ source, target: self, ownerId: 'alex' }).code,
    ).toBe('DISPATCH_LOOP');
  });
});

/* ------------------------------------- ⑥ A10：按需层的召回率（实测口径） */

describe('fix-71 —— A10：技能按需层的召回率', () => {
  const CATALOG: SkillLike[] = [
    { name: 'browser-navigate', description: 'Navigate browser to specified URL', filePath: '/s/browser-navigate/SKILL.md' },
    { name: 'screenshot-capture', description: 'Capture a screenshot of the page', filePath: '/s/screenshot/SKILL.md' },
    { name: 'schedule-task', description: 'Create scheduled tasks with cron', filePath: '/s/schedule/SKILL.md' },
    { name: 'memory-add', description: 'Store a memory for later recall', filePath: '/s/memory/SKILL.md' },
    { name: 'write-file', description: 'Write content into a file', filePath: '/s/write/SKILL.md' },
    { name: 'read-file', description: 'Read file content as text', filePath: '/s/read/SKILL.md' },
    { name: 'image-generate', description: 'Generate an image from a prompt', filePath: '/s/image/SKILL.md' },
    { name: 'video-edit', description: 'Edit or merge video clips', filePath: '/s/video/SKILL.md' },
    { name: 'compliance-check', description: 'Check content against platform rules', filePath: '/s/compliance/SKILL.md' },
    { name: 'translate-text', description: 'Translate text between languages', filePath: '/s/translate/SKILL.md' },
    { name: 'send-message', description: 'Send a message to a person or channel', filePath: '/s/send/SKILL.md' },
  ];

  // ⭐ 2026-10-26 审计后**删掉**原来的「自造夹具」召回用例：
  //   它用 11 条**自写**技能 + 13 条意图自证 13/13，而换成**真实目录**后
  //   召回直接掉到 71% ⇒ 那个绿灯是假的。
  // ⇒ 现在由 `fix-71-skill-recall.test.ts` 接管：**真实 185 条目录 + 真实中文意图**。

  test('⭐ 无关意图不进按需层（塞错的比不塞更糟）', () => {
    const matched = selectRelevantSkills('今天天气怎么样', CATALOG);
    expect(matched.length).toBe(0);
  });

  test('⭐ 按需层正文带描述与路径（格式由 shared 唯一真值产出）', () => {
    const matched = selectRelevantSkills('读一下这个文件', CATALOG);
    // ⚠️ v1.0.33 / fix-41 —— 块的构造已迁到 `shared/skill-detail-block`
    //   （web 读侧剥离器与 sidecar 注入器共用**同一个标题常量**）。
    const block = buildSkillDetailBlock(
      matched.map((m) => ({ id: m.name, description: m.description ?? '', path: m.filePath })),
    );
    expect(block).toContain(SKILL_DETAIL_BLOCK_TITLE);
    expect(block).toContain('read-file');
    expect(block).toContain('/s/read/SKILL.md');
    // ⭐ 块标题之后必须紧跟 `\n\n### `（读侧剥离器的**结构探针**）
    //   ⇒ 格式一变，剥离就会静默失效 ⇒ 这里钉住。
    expect(block).toContain(`${SKILL_DETAIL_BLOCK_TITLE}\n\n### `);
  });

  test('⭐ 分数是单调的：更贴近意图的技能分更高', () => {
    const intent = '帮我打开这个网址';
    const nav = scoreSkill(intent, CATALOG[0]!);
    const translate = scoreSkill(intent, CATALOG[9]!);
    expect(nav).toBeGreaterThan(translate);
  });
});

/* --------------------------------- ⑦ 「先派工闸」（A7 的机制级解法） */

describe('fix-71 —— 先派工闸（CEO 没派工不许自己先干）', () => {
  // ⭐⭐⭐ v1.0.33 / fix-42 —— 放行判据从「**派工成功**」改成「**尝试过派工**」。
  //   （真机死循环的根因：一次被打断的派工 ⇒ 标志永远 false ⇒ 闸门下一回合继续拦
  //    ⇒ CEO 被反复告知「请先用 dispatch_to_employee」⇒ 无限派工。）
  //   详见 `dispatch-state.ts` 的「两个标志」对照表。
  test('⭐ CEO 未尝试派工时，动手类工具被拦；尝试过派工后放行', () => {
    const blocked = shouldBlockSelfWork({
      isCeoSession: true,
      toolName: 'bash',
      attempted: false,
      blocks: 0,
    });
    expect(blocked.block).toBe(true);
    expect(blocked.reason).toContain('dispatch_to_employee');

    const afterDispatch = shouldBlockSelfWork({
      isCeoSession: true,
      toolName: 'bash',
      attempted: true,
      blocks: 0,
    });
    expect(afterDispatch.block).toBe(false);
  });

  test('⭐ 同一回合最多拦 2 次（不许把 CEO 卡死）', () => {
    expect(MAX_BLOCKS_PER_TURN).toBe(2);
    const third = shouldBlockSelfWork({
      isCeoSession: true,
      toolName: 'bash',
      attempted: false,
      blocks: MAX_BLOCKS_PER_TURN,
    });
    expect(third.block).toBe(false);
  });

  test('⭐ 员工会话不受影响；非动手类工具也不拦', () => {
    expect(
      shouldBlockSelfWork({ isCeoSession: false, toolName: 'bash', attempted: false, blocks: 0 })
        .block,
    ).toBe(false);
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'update_plan', attempted: false, blocks: 0 })
        .block,
    ).toBe(false);
  });

  test('⭐ 派工后：CEO 不许再自己产出（write/edit 拦，read/bash 放行验收）', () => {
    const blockedWrite = shouldBlockOutputAfterDispatch({
      isCeoSession: true,
      toolName: 'write',
      dispatched: true,
      outputBlocks: 0,
    });
    expect(blockedWrite.block).toBe(true);
    expect(blockedWrite.reason).toContain('产出由员工负责');

    // ⭐ read/bash 是「查看/验收」⇒ 放行（否则 CEO 没法验收员工的结果）
    for (const toolName of ['read', 'bash']) {
      expect(
        shouldBlockOutputAfterDispatch({
          isCeoSession: true,
          toolName,
          dispatched: true,
          outputBlocks: 0,
        }).block,
        `${toolName} 不该被拦`,
      ).toBe(false);
    }
    // 员工会话不受影响
    expect(
      shouldBlockOutputAfterDispatch({
        isCeoSession: false,
        toolName: 'write',
        dispatched: true,
        outputBlocks: 0,
      }).block,
    ).toBe(false);
    // 未派工时不拦（还没派工，CEO 当然可以自己写）
    expect(
      shouldBlockOutputAfterDispatch({
        isCeoSession: true,
        toolName: 'write',
        dispatched: false,
        outputBlocks: 0,
      }).block,
    ).toBe(false);
    // 上限：不许把 CEO 卡死
    expect(
      shouldBlockOutputAfterDispatch({
        isCeoSession: true,
        toolName: 'write',
        dispatched: true,
        outputBlocks: MAX_OUTPUT_BLOCKS_AFTER_DISPATCH,
      }).block,
    ).toBe(false);
  });

  test('⭐ 回合状态：重置 → 拦截计数 → 派工后放行', () => {
    __resetAllDispatchStates();
    const key = 'clawdao:employee:ceo';
    resetDispatchState(key);
    expect(getDispatchState(key)).toEqual({
      attempted: false,
      dispatched: false,
      blocks: 0,
      outputBlocks: 0,
    });
    expect(countDispatchBlock(key)).toBe(1);
    expect(getDispatchState(key).blocks).toBe(1);
    expect(countOutputBlock(key)).toBe(1);
    expect(getDispatchState(key).outputBlocks).toBe(1);
    markDispatched(key);
    expect(getDispatchState(key).dispatched).toBe(true);
    // ⭐ fix-42 —— 下一回合重置：**保留**会话级的「已成功派工」，
    //   但**清掉**本回合级的「尝试过」（每个回合都重新要求先派工一次 = A7 的本意）。
    resetDispatchState(key);
    expect(getDispatchState(key)).toEqual({
      attempted: false,
      dispatched: true,
      blocks: 0,
      outputBlocks: 0,
    });
  });
});

/* --------------------------------------- ⑧ 临时编排：真的落库（#19 证据） */

describe('fix-71 —— 临时编排落库（复用已在库的编排表）', () => {
  const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-fix71-'));
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
  });

  afterEach(() => {
    _resetMainDbForTests();
    rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
    if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
    else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  });

  test('⭐ recordTemporaryOrchestration 落 strategy + sub 两行（可被编排 UI 看到）', () => {
    const strategyId = recordTemporaryOrchestration({
      goalId: 'goal-1',
      employee: emp({ id: 'rex', name: 'Rex' }),
      task: '出一张海报',
      sessionProject: '/tmp/a',
    });
    expect(strategyId).toMatch(/^[0-9a-f-]{36}$/);

    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb();
    const strategy = db
      .prepare('SELECT * FROM orchestration_strategies WHERE id = ?')
      .get(strategyId) as Record<string, unknown> | undefined;
    expect(strategy, 'strategy 没落库').toBeDefined();
    expect(strategy!.mode).toBe('serial');
    expect(strategy!.status).toBe('running');

    const subs = db
      .prepare('SELECT * FROM orchestration_sub_strategies WHERE strategy_id = ?')
      .all(strategyId) as Array<Record<string, unknown>>;
    expect(subs.length).toBe(1);
    expect(subs[0]!.employee_id).toBe('rex');
    expect(subs[0]!.task_description).toBe('出一张海报');
    expect(subs[0]!.status).toBe('running');
  });
});

/* ------------------------------- ⑨ A7 新判据（用户 2026-10-25 23:04 拍板） */

describe('fix-71 —— A7 新判据：派工真的发生 + 交付物来自员工', () => {
  test('⭐ 三条都满足 ⇒ PASS', () => {
    const v = verdictA7({
      dispatches: 2,
      ceoOutputAttempts: 3,
      ceoOutputBlocked: 3,
      employeeOutputs: 19,
      delegateAnswers: 1,
      delegates: ['lisa'],
      pendingDispatches: 0,
    });
    expect(v.pass).toBe(true);
    expect(v.reason).toContain('交付物唯一来自员工');
  });

  test('⭐ 没派工 ⇒ FAIL；CEO 实际有产出 ⇒ FAIL；员工没产出 ⇒ FAIL', () => {
    expect(
      verdictA7({
        dispatches: 0,
        ceoOutputAttempts: 0,
        ceoOutputBlocked: 0,
        employeeOutputs: 0,
        delegateAnswers: 0,
        delegates: [],
      pendingDispatches: 0,
      }).pass,
    ).toBe(false);

    expect(
      verdictA7({
        dispatches: 1,
        ceoOutputAttempts: 2,
        ceoOutputBlocked: 1, // 实际产出 = 1
        employeeOutputs: 5,
        delegateAnswers: 1,
        delegates: ['lisa'],
      pendingDispatches: 0,
      }).pass,
    ).toBe(false);

    expect(
      verdictA7({
        dispatches: 1,
        ceoOutputAttempts: 0,
        ceoOutputBlocked: 0,
        employeeOutputs: 0,
        delegateAnswers: 0,
        delegates: ['lisa'],
      pendingDispatches: 0,
      }).pass,
    ).toBe(false);
  });

  test('⭐ 员工产出**归因回 CEO 回合**（员工在自己的会话里跑）', () => {
    __resetAllTurnMetrics();
    const ceoKey = 'clawdao:employee:ceo';
    const lisaKey = 'clawdao:employee:lisa-id';
    resetTurnMetrics(ceoKey);
    recordDispatch(ceoKey, 'lisa-id', lisaKey);
    recordEmployeeOutput(lisaKey);
    recordEmployeeOutput(lisaKey);

    const m = getTurnMetrics(ceoKey);
    expect(m.dispatches).toBe(1);
    expect(m.employeeOutputs).toBe(2);
    expect(m.delegates).toEqual(['lisa-id']);
    expect(verdictA7(m).pass).toBe(true);
  });

  test('⭐ 员工只回话（没写文件）也算「交付物来自员工」', () => {
    __resetAllTurnMetrics();
    const key = 'clawdao:employee:ceo';
    resetTurnMetrics(key);
    recordDispatch(key, 'lisa-id', 'clawdao:employee:lisa-id');
    recordDelegateAnswer(key, 'clawdao:employee:lisa-id');
    const m = getTurnMetrics(key);
    expect(m.employeeOutputs).toBe(0);
    expect(m.delegateAnswers).toBe(1);
    expect(verdictA7(m).pass).toBe(true);
  });

  test('⭐ CEO 产出尝试与被拦都记账（实际产出 = 尝试 − 被拦）', () => {
    __resetAllTurnMetrics();
    const key = 'clawdao:employee:ceo';
    resetTurnMetrics(key);
    recordCeoOutputAttempt(key);
    recordCeoOutputAttempt(key);
    recordCeoOutputBlocked(key);
    // ⭐ 派工时必须登记员工的 sessionKey ⇒ 员工产出才能归因回这个 CEO 回合
    recordDispatch(key, 'lisa-id', 'clawdao:employee:lisa-id');
    recordEmployeeOutput('clawdao:employee:lisa-id');
    const m = getTurnMetrics(key);
    expect(m.ceoOutputAttempts).toBe(2);
    expect(m.ceoOutputBlocked).toBe(1);
    // ⭐ 2 次尝试 − 1 次被拦 = **实际产出 1 次** ⇒ 判据必须判 FAIL
    expect(verdictA7(m).pass).toBe(false);
    expect(verdictA7(m).reason).toContain('CEO 自己产出了 1 次');

    // 再拦一次 ⇒ 尝试 3 / 被拦 3 ⇒ **实际产出 0** ⇒ PASS
    recordCeoOutputBlocked(key);
    const m2 = getTurnMetrics(key);
    expect(m2.ceoOutputAttempts).toBe(2);
    expect(m2.ceoOutputBlocked).toBe(2);
    expect(verdictA7(m2).pass).toBe(true);
  });
});

/* ------------------------- ⑩ A6：幽灵员工不进花名册 + A7：产出计数不漏 */

describe('fix-71 —— A6 幽灵员工 / A7 产出计数', () => {
  test('⭐ 幽灵判定：全空行是幽灵，有名字的行一律保留', () => {
    expect(
      isGhostEmployeeRow({
        name: '',
        title: '',
        role: '',
        system_prompt: '',
        capabilities: '[]',
      }),
    ).toBe(true);
    // 有名字 ⇒ 保留（哪怕其它字段空）
    expect(isGhostEmployeeRow({ name: '视频策划', title: '', role: 'member' })).toBe(false);
    // 有提示词 ⇒ 保留
    expect(
      isGhostEmployeeRow({ name: '', system_prompt: '你是内容策划', capabilities: '[]' }),
    ).toBe(false);
  });

  test('⭐ readRoster 过滤幽灵行（真实库里有这么一条）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-fix71-roster-'));
    const saved = process.env.CLAWDAO_APP_DATA_DIR;
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
    try {
      const { getMainDb } = require('../db') as typeof import('../db');
      const db = getMainDb();
      const now = new Date().toISOString();
      const insert = (id: string, name: string, title: string, role: string, prompt: string) =>
        db
          .prepare(
            `INSERT INTO employees
               (id, name, title, role, org_id, status, avatar_type, system_prompt, capabilities, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'org-1', 'created', 'none', ?, '[]', ?, ?)`,
          )
          .run(id, name, title, role, prompt, now, now);
      // 生产库真实存在的那种全空残留行
      insert('ghost-1', '', '', '', '');
      insert('real-1', 'Lisa', '直播策划', 'member', '你是直播策划');

      const roster = readRoster();
      expect(roster.map((e) => e.id)).toEqual(['real-1']);
      expect(roster.find((e) => e.id === 'ghost-1')).toBeUndefined();
    } finally {
      _resetMainDbForTests();
      rmSync(dir, { recursive: true, force: true });
      if (saved === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = saved;
    }
  });

  test('⭐ CEO 的产出尝试**与是否被拦无关**（假 PASS 漏洞的根）', () => {
    expect(shouldCountCeoOutput('write', true)).toBe(true);
    expect(shouldCountCeoOutput('edit', true)).toBe(true);
    // 非产出类不记
    expect(shouldCountCeoOutput('bash', true)).toBe(false);
    expect(shouldCountCeoOutput('read', true)).toBe(false);
    // 员工会话不记（那是员工产出）
    expect(shouldCountCeoOutput('write', false)).toBe(false);
  });

  test('⭐ 超过拦截上限后放行的 write **也要计数** ⇒ CEO 真产出过就不能判 PASS', () => {
    __resetAllTurnMetrics();
    const key = 'clawdao:employee:ceo';
    resetTurnMetrics(key);
    recordDispatch(key, 'lisa-id', 'clawdao:employee:lisa-id');
    recordEmployeeOutput('clawdao:employee:lisa-id');
    // 模拟：第 4 次 write 被放行（超上限）⇒ 闸门仍会记 attempt
    recordCeoOutputAttempt(key);
    const m = getTurnMetrics(key);
    expect(m.ceoOutputAttempts).toBe(1);
    expect(verdictA7(m).pass).toBe(false);
    expect(verdictA7(m).reason).toContain('CEO 自己产出了 1 次');
  });
});
