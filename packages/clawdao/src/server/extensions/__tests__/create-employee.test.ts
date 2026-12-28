/**
 * create-employee.test.ts — 对话式建员工工具的守卫
 *
 * v1.0.33 / plan 052 §0.2.5（D-1 二次确认 / D-9）
 *
 * ⚠️ 防的是**三类真实风险**：
 *   1. 绕过确认 —— LLM 直接调 commit 就把人建了（不可逆副作用）
 *   2. approvalId 可重用 —— 同一个确认凭据反复建出一堆员工
 *   3. 兜底员工权限不足 —— isFallback + toolAccess!=readwrite
 *      ⇒ 它接不了「装环境」这类活，等于 L2 层形同虚设
 *      （这正是原始事故的形态：看着有兜底机制，实际接不住）
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// ⭐ bun:test 的模块替换能力有限，用生产代码里的注入点
//   （__setCreateEmployeeImpl）而不是 vi.mock —— 换的是**依赖**不是模块，
//   测的仍然是真实工具逻辑。
import {
  __setCreateEmployeeImpl,
  __resetCreateEmployeeImpl,
  __setOrgResolver,
  __resetOrgResolver,
  __setProposalConfirmImpl,
  __resetProposalConfirmImpl,
  resolveCreateEmployeeOrgId,
  INVALID_ORG_ID,
} from '../create-employee';
const createEmployeeViaDesktop = vi.fn();

import createEmployeeExtension, {
  CREATE_EMPLOYEE_TOOL_NAME,
} from '../create-employee';

type Registered = { name: string; description: string; execute: Function };

function mount(): Registered {
  let captured: Registered | null = null;
  const pi = {
    registerTool: (t: Registered) => {
      captured = t;
    },
  };
  createEmployeeExtension(pi as any);
  if (!captured) throw new Error('扩展没有注册工具');
  return captured;
}

/** 花名册夹具（只用到 id / role / orgId 三个字段）。 */
function rosterOf(...rows: Array<{ id: string; role: string; orgId: string }>) {
  return rows as any;
}

/**
 * v1.0.33 / plan 072 B2 —— 工具结果的读取helper。
 *
 * pi-coding-agent 1.3.0 的 `AgentToolResult` 形状是
 * `{ content: [{type:'text', text}], details, isError? }` ——
 * 模型看到的文本在 `content[0].text`，错误标记在**顶层** `isError`
 * （agent-loop 读的就是它，见 pi-agent-core `dist/agent-loop.js:582`）。
 *
 * 下面所有断言的**意图一字未改**，只是改从新形状里取值。
 */
const textOf = (r: any): string => {
  const c = r?.content;
  if (Array.isArray(c)) return c.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('');
  return typeof r?.text === 'string' ? r.text : '';
};
const isErrorOf = (r: any): boolean =>
  typeof r?.isError === 'boolean' ? r.isError : r?.details?.error === true;

describe('create_employee 工具（plan 052 §0.2.5）', () => {
  let tool: Registered;

  beforeEach(() => {
    createEmployeeViaDesktop.mockReset();
    __setCreateEmployeeImpl(createEmployeeViaDesktop as any);
    createEmployeeViaDesktop.mockResolvedValue({ ok: true, id: 'emp-new-1' });
    // ⚠️ 必须注入：默认实现会**读真机数据库**（用户真实花名册）
    //   ⇒ 单测既不确定、也不该碰用户数据。
    __setOrgResolver(() => 'org-fixture');
    // ⭐⭐ v1.0.34 / plan 092 W1 —— 默认实现会**真的发 bus 事件等桌面回执**
    //   ⇒ 单测里会一直挂到超时（3 分钟）⇒ 必须替换成「用户点了同意」。
    __setProposalConfirmImpl(async () => ({ ok: true }) as any);
    tool = mount();
  });

  afterEach(() => {
    __resetCreateEmployeeImpl();
    __resetOrgResolver();
    __resetProposalConfirmImpl();
    vi.restoreAllMocks();
  });

  const run = (params: unknown) => tool.execute('tc1', params, null, null, null);

  it('① ⭐⭐ 工具名固定为 create_employee', () => {
    expect(tool.name).toBe(CREATE_EMPLOYEE_TOOL_NAME);
    expect(CREATE_EMPLOYEE_TOOL_NAME).toBe('create_employee');
  });

  it('② ⭐⭐ confirm 阶段绝不许落库（这是不可逆副作用的闸门）', async () => {
    const r: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: '你负责装环境，必须先用 bash 实际执行',
    });
    expect(createEmployeeViaDesktop, '提案阶段却真的调了 employee_create').not.toHaveBeenCalled();
    expect(textOf(r)).toContain('approvalId=');
    // ⭐ v1.0.34 / plan 092 W1 —— 口径变了：confirm 阶段**已经**等用户点过
    //   「同意创建」了 ⇒ 文案说的是「已同意」，不再是「请等待用户确认」。
    expect(textOf(r)).toMatch(/用户已.*同意|已.*确认创建/);
  });

  it('③ ⭐⭐ commit 阶段缺 approvalId 必须报错（不许裸建人）', async () => {
    const r: any = await run({
      mode: 'commit',
      name: '环境工程师',
      systemPrompt: 'x',
    });
    expect(isErrorOf(r)).toBe(true);
    expect(textOf(r)).toMatch(/approvalId/);
    expect(createEmployeeViaDesktop).not.toHaveBeenCalled();
  });

  it('④ ⭐⭐ 伪造的 approvalId 必须被拒', async () => {
    const r: any = await run({ mode: 'commit', approvalId: 'emp_forged_xxx' });
    expect(isErrorOf(r)).toBe(true);
    expect(textOf(r)).toMatch(/无效|已过期/);
    expect(createEmployeeViaDesktop).not.toHaveBeenCalled();
  });

  it('⑤ ⭐⭐ 确认后 commit 才落库，且参数带上人格与权限', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: '你负责装环境，必须先用 bash 实际执行',
      title: '环境工程师',
      department: '技术部',
      toolAccess: 'readwrite',
      isFallback: true,
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))?.[1];
    expect(approvalId, '提案里应带 approvalId').toBeTruthy();

    await run({ mode: 'commit', approvalId });
    expect(createEmployeeViaDesktop).toHaveBeenCalledTimes(1);
    // ⚠️ 新通道签名是 (sessionKey, draft) —— 第一参是 bus topic，
    //   真正落库的是 draft。旧的 (cmd, {input}) 断言已随架构变更更新。
    const [topic, draft] = createEmployeeViaDesktop.mock.calls[0];
    expect(typeof topic).toBe('string');
    expect(topic).not.toBe('');
    expect(draft.name).toBe('环境工程师');
    expect(draft.systemPrompt).toBe('你负责装环境，必须先用 bash 实际执行');
    expect(draft.toolAccess).toBe('readwrite');
    expect(draft.isFallback).toBe(true);
  });

  it('⑥ ⭐⭐ approvalId 一次性：同一个凭据不能建两次（防重复建人）', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: 'p',
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))![1];

    const first: any = await run({ mode: 'commit', approvalId });
    expect(isErrorOf(first)).toBeFalsy();

    const second: any = await run({ mode: 'commit', approvalId });
    expect(isErrorOf(second), '同一个 approvalId 第二次竟然成功了').toBe(true);
    expect(createEmployeeViaDesktop).toHaveBeenCalledTimes(1);
  });

  it('⑦ ⭐⭐ 兜底员工必须 readwrite（权限不足的兜底 = 形同虚设）', async () => {
    const r: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: 'p',
      isFallback: true,
      toolAccess: 'read',
    });
    expect(isErrorOf(r)).toBe(true);
    expect(textOf(r)).toMatch(/readwrite/);
  });

  it('⑧ ⭐ 缺 name / systemPrompt 必须报错', async () => {
    const a: any = await run({ mode: 'confirm', systemPrompt: 'p' });
    expect(isErrorOf(a)).toBe(true);
    expect(textOf(a)).toMatch(/name/);

    const b: any = await run({ mode: 'confirm', name: 'X' });
    expect(isErrorOf(b)).toBe(true);
    expect(textOf(b)).toMatch(/systemPrompt/);
  });

  it('⑨ ⭐ 默认权限是 readwrite（新员工开箱即用）', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '普通员工',
      systemPrompt: 'p',
    });
    expect(textOf(confirm)).toContain('readwrite');
  });

  it('⑩ ⭐ 描述里必须写明两步流程与不可逆', () => {
    expect(tool.description).toMatch(/confirm/);
    expect(tool.description).toMatch(/commit/);
    expect(tool.description).toMatch(/不可逆/);
    // ⭐ v1.0.34 / plan 092 W1 —— 描述必须说清「confirm 会**弹窗**」，
    //   否则模型会对着一个**不存在的弹窗**叫用户去点（真机 2026-11-05）。
    expect(tool.description).toMatch(/弹窗/);
  });
});

/**
 * ⭐⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认**守卫（真机 2026-11-05 的根因）。
 *
 * 现场（用户原话）：「AI 提示弹窗，等用户确认，其实没有，用户反复『同意』
 * 之后，才出现弹窗」。
 *
 * 取证结论：
 *   · `confirm` 阶段**从不弹窗** —— 它只把 approvalId 写进内存并宣称
 *     「已向用户展示以下创建提案」⇒ 模型据此叫用户「在弹窗里确认」
 *     ⇒ **弹窗那时候还不存在**（弹窗在 `commit` 阶段才弹）；
 *   · 后果 ①：用户被反复要求口头同意；
 *   · 后果 ②：D-1 的确认闸门**形同虚设** —— token 在**提案时**就发了，
 *     模型可以 confirm 后立刻 commit，**用户根本没确认过**；
 *   · 后果 ③：`commit` 只等桌面回执 30s，而桌面那个弹窗是**等人点**的
 *     ⇒ 用户慢一点就「超时失败」⇒ 模型重新提案 ⇒ **建出两个同名员工**。
 */
describe('create_employee 提案确认（plan 092 W1）', () => {
  let tool: Registered;
  let confirmSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    createEmployeeViaDesktop.mockReset();
    __setCreateEmployeeImpl(createEmployeeViaDesktop as any);
    createEmployeeViaDesktop.mockResolvedValue({ ok: true, id: 'emp-new-3' });
    __setOrgResolver(() => 'org-live');
    confirmSpy = vi.fn(async () => ({ ok: true }) as any);
    __setProposalConfirmImpl(confirmSpy as any);
    tool = mount();
  });

  afterEach(() => {
    __resetCreateEmployeeImpl();
    __resetOrgResolver();
    __resetProposalConfirmImpl();
    vi.restoreAllMocks();
  });

  const run = (params: unknown) => tool.execute('tc1', params, null, null, null);
  const base = { mode: 'confirm', name: '环境工程师', systemPrompt: '你负责装环境' };

  it('① ⭐⭐⭐ confirm 阶段**必须请求桌面弹窗**（AI 说弹窗 ⇒ 真的有弹窗）', async () => {
    await run(base);
    expect(
      confirmSpy,
      'confirm 阶段没去要弹窗确认 ⇒ 模型叫用户「在弹窗里确认」就是骗人',
    ).toHaveBeenCalledTimes(1);
    const [topic, draft] = confirmSpy.mock.calls[0] as any[];
    expect(typeof topic).toBe('string');
    expect(draft.name).toBe('环境工程师');
    expect(draft.systemPrompt).toBe('你负责装环境');
  });

  it('② ⭐⭐⭐ 弹窗里必须看得见**组织归属**（落进悬空组织 = 隐形员工）', async () => {
    await run(base);
    const [, draft] = confirmSpy.mock.calls[0] as any[];
    expect(draft.orgId, '弹窗里没组织 ⇒ 用户点头也不知道会落到哪').toBe('org-live');
    expect(draft.orgId).not.toBe(INVALID_ORG_ID);
  });

  it('③ ⭐⭐⭐ 用户拒绝 ⇒ **不发 approvalId**（fail-closed，闸门第一次真生效）', async () => {
    __setProposalConfirmImpl(async () => ({ ok: false, error: '用户没有确认这个创建提案' }) as any);
    const r: any = await run(base);
    expect(isErrorOf(r)).toBe(true);
    expect(textOf(r), '用户拒绝了却还发 approvalId').not.toContain('approvalId=');
    expect(textOf(r)).toMatch(/不要.*commit|没有确认/);
    expect(createEmployeeViaDesktop).not.toHaveBeenCalled();
  });

  it('④ ⭐⭐⭐ 用户点头之后才发 approvalId（老实现是在提案时就发的）', async () => {
    const r: any = await run(base);
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(r))?.[1];
    expect(approvalId, '用户已同意却没拿到 approvalId').toBeTruthy();
    // 拿着**用户点头前**的假凭据 commit ⇒ 必须失败（那个 token 根本不存在）
    const forged: any = await run({ mode: 'commit', approvalId: 'emp_forged_before_consent' });
    expect(isErrorOf(forged)).toBe(true);
    expect(createEmployeeViaDesktop).not.toHaveBeenCalled();
  });

  it('⑤ ⭐⭐ 落库请求必须带「已确认」标记（桌面端不再弹第二次窗）', async () => {
    const r: any = await run(base);
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(r))![1];
    await run({ mode: 'commit', approvalId });
    const [, , opts] = createEmployeeViaDesktop.mock.calls[0] as any[];
    expect(opts?.confirmed, '没告诉桌面「人已点头」⇒ 桌面会再弹一次').toBe(true);
    expect(opts?.approvalId, '没带 approvalId ⇒ 桌面做不了幂等').toBe(approvalId);
  });

  it('⑥ ⭐⭐ 用户点头后，提案里的组织**就是**落库时的组织（不许漂移）', async () => {
    const r: any = await run(base);
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(r))![1];
    // 提案之后解析器变了（模拟「组织被切走」）⇒ 落库仍必须是提案时那个
    __setOrgResolver(() => 'org-other');
    await run({ mode: 'commit', approvalId });
    const [, draft] = createEmployeeViaDesktop.mock.calls[0] as any[];
    expect(draft.orgId, '用户在弹窗里看到的组织和实际落地的不是同一个').toBe('org-live');
  });
});

/**
 * ⭐⭐⭐ v1.0.34 —— **组织归属**守卫（真机 2026-11-03 的根因）。
 *
 * 现场：CEO 的 `create_employee` 建出「视频导演」⇒ **落库成功**，
 * 但 `org_id` 写成了字面量 `'default'` ⇒ 组织表里没这个 id
 * ⇒ 员工面板按 org 过滤 ⇒ **永远不显示它**
 * ⇒ 派工会话还报「该会话的员工数据缺失，无法发送消息」。
 *
 * ⇒ 从用户视角 =「一键新建失败了」；实际 =「建成功了但落在组织之外」。
 */
describe('resolveCreateEmployeeOrgId（建员工的组织归属）', () => {
  const CEO_ROW = { id: 'emp-alex', role: 'director', orgId: 'org-live' };
  const STAFF_ROW = { id: 'emp-lisa', role: 'member', orgId: 'org-live' };

  it('① ⭐⭐⭐ CEO 会话 ⇒ 取 CEO 真身那条行的组织', () => {
    expect(
      resolveCreateEmployeeOrgId({
        ownerId: 'ceo',
        roster: rosterOf(CEO_ROW, STAFF_ROW),
        orgIds: ['org-live'],
      }),
    ).toBe('org-live');
  });

  it('② ⭐⭐⭐ 员工会话 ⇒ 取那个员工所在组织', () => {
    expect(
      resolveCreateEmployeeOrgId({
        ownerId: 'emp-lisa',
        roster: rosterOf(CEO_ROW, STAFF_ROW),
        orgIds: ['org-live'],
      }),
    ).toBe('org-live');
  });

  it('③ ⭐⭐⭐ ⛔ 永远不返回悬空值 default（那是隐形员工的根因）', () => {
    const got = resolveCreateEmployeeOrgId({
      ownerId: 'ceo',
      roster: rosterOf({ id: 'emp-alex', role: 'director', orgId: INVALID_ORG_ID }),
      orgIds: [INVALID_ORG_ID],
    });
    expect(got, '把悬空组织当成了归属').not.toBe(INVALID_ORG_ID);
    expect(got).toBeUndefined();
  });

  it('④ ⭐⭐ 归属人未知 + 库里只有一个组织 ⇒ 取那唯一组织', () => {
    expect(
      resolveCreateEmployeeOrgId({
        ownerId: null,
        roster: rosterOf(STAFF_ROW),
        orgIds: ['org-only'],
      }),
    ).toBe('org-only');
  });

  it('⑤ ⭐⭐ 归属人未知 + 多组织 ⇒ 交回 undefined（由桌面兜底，绝不瞎猜）', () => {
    expect(
      resolveCreateEmployeeOrgId({
        ownerId: null,
        roster: rosterOf(STAFF_ROW),
        orgIds: ['org-a', 'org-b'],
      }),
    ).toBeUndefined();
  });

  it('⑥ ⭐⭐ 归属人那行的组织是悬空值 ⇒ 继续往下兜底', () => {
    expect(
      resolveCreateEmployeeOrgId({
        ownerId: 'emp-alex',
        roster: rosterOf({ id: 'emp-alex', role: 'director', orgId: INVALID_ORG_ID }),
        orgIds: ['org-only'],
      }),
    ).toBe('org-only');
  });
});

describe('create_employee 落库载荷（组织 + 职位）', () => {
  let tool: Registered;

  beforeEach(() => {
    createEmployeeViaDesktop.mockReset();
    __setCreateEmployeeImpl(createEmployeeViaDesktop as any);
    createEmployeeViaDesktop.mockResolvedValue({ ok: true, id: 'emp-new-2' });
    __setOrgResolver(() => 'org-live');
    // ⭐ v1.0.34 / plan 092 W1 —— 同上：默认实现会等桌面弹窗回执 ⇒ 必须替换。
    __setProposalConfirmImpl(async () => ({ ok: true }) as any);
    tool = mount();
  });

  afterEach(() => {
    __resetCreateEmployeeImpl();
    __resetOrgResolver();
    __resetProposalConfirmImpl();
  });

  const run = (params: unknown) => tool.execute('tc1', params, null, null, null);

  it('① ⭐⭐⭐ 落库的 draft 必须带组织归属（少了它员工建成了却没人看得见）', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '视频导演',
      systemPrompt: '你是视频内容制作专家',
      title: '视频内容导演',
      department: '内容中心',
      icon: '🎬',
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))![1];
    await run({ mode: 'commit', approvalId });

    const [, draft] = createEmployeeViaDesktop.mock.calls[0];
    expect(draft.orgId, 'draft 没带组织 ⇒ 落库会落成悬空组织').toBe('org-live');
    expect(draft.orgId).not.toBe(INVALID_ORG_ID);
  });

  it('② ⭐⭐⭐ 落库的 draft 必须带职位 title（少了它列表显示 role=member）', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '视频导演',
      systemPrompt: '你是视频内容制作专家',
      title: '视频内容导演',
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))![1];
    await run({ mode: 'commit', approvalId });

    const [, draft] = createEmployeeViaDesktop.mock.calls[0];
    expect(draft.title).toBe('视频内容导演');
    expect(draft.roleTitle).toBe('视频内容导演');
  });

  it('③ ⭐ 没有 title 时用名字兜底（面板不许显示 member）', async () => {
    const confirm: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: 'p',
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))![1];
    await run({ mode: 'commit', approvalId });

    const [, draft] = createEmployeeViaDesktop.mock.calls[0];
    expect(draft.title).toBe('环境工程师');
  });

  it('④ ⭐⭐ 组织解析不出来时，draft 里不许出现 default', async () => {
    __setOrgResolver(() => undefined);
    const confirm: any = await run({
      mode: 'confirm',
      name: '环境工程师',
      systemPrompt: 'p',
    });
    const approvalId = /approvalId="([^"]+)"/.exec(textOf(confirm))![1];
    await run({ mode: 'commit', approvalId });

    const [, draft] = createEmployeeViaDesktop.mock.calls[0];
    expect(draft.orgId ?? undefined).toBeUndefined();
    expect(draft.orgId).not.toBe(INVALID_ORG_ID);
  });
});