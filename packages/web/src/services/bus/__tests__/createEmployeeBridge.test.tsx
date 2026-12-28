/**
 * createEmployeeBridge.test.tsx — 对话式建员工的桌面侧应答
 *
 * v1.0.33 / plan 052 §0.2.5（D-1）
 *
 * ⚠️ 这条测试防的是**第一版那个致命假设**：
 * 我曾以为 sidecar 能直接 `POST 127.0.0.1:5292/tauri/<cmd>` 调到 Rust
 * —— 实施期核实发现 **5292 是 toolbox 端口，Rust 侧根本没有 /tauri 路由**
 * （`grep 'route("/tauri'` 零命中）。若不核实就发版，这个功能 100% 连不上。
 *
 * 现在链路是 ws bus 往返（与 ask_user_question 同构），
 * 本测试覆盖两端：桌面侧确认/落库/回填，以及幂等与失败语义。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

// ⚠️ `vi.mock` 会被**提升**到文件顶部，直接用顶层 const 会 TDZ 报错
//   （Cannot access 'invoke' before initialization）。必须用 vi.hoisted。
const { invoke, fetchWithAuth } = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetchWithAuth: vi.fn(),
}));
vi.mock('../../tauri', () => ({ invoke }));
vi.mock('../../http/gatewayService', () => ({ fetchWithAuth }));

vi.mock('antd', () => ({
  Modal: { confirm: vi.fn() },
}));

import {
  handleCreateEmployeeRequest,
  handleCreateEmployeeRequestEvent,
  handleCreateEmployeeProposalEvent,
  __setConfirmFn,
  __setProposalConfirmFn,
  type CreateEmployeeRequestEvent,
  type CreateEmployeeProposalEvent,
} from '../createEmployeeBridge';
// ⭐ v1.0.34 —— 桌面兜底用的「当前组织」是**真实 store** 的状态
//   （桥接用动态 import 取它 ⇒ 这里用同一份 store 布置夹具）。
import { store } from '../../../store';
import { setCurrentOrg, clearCurrentOrg } from '../../../store/slices/org.slice';

function evt(over: Partial<CreateEmployeeRequestEvent> = {}): CreateEmployeeRequestEvent {
  return {
    callId: 'dc_test_1',
    sessionKey: 'clawdao:ceo:x',
    draft: {
      name: '环境工程师',
      systemPrompt: '你负责装环境，必须先用 bash 实际执行',
      role: 'member',
      toolAccess: 'readwrite',
      isFallback: true,
    },
    ...over,
  };
}

describe('createEmployeeBridge（plan 052 §0.2.5）', () => {
  beforeEach(() => {
    invoke.mockReset();
    fetchWithAuth.mockReset();
    invoke.mockResolvedValue({ id: 'emp-1', name: '环境工程师' });
    fetchWithAuth.mockResolvedValue({ ok: true, status: 200 });
    __setConfirmFn(async () => true);
    // 默认：UI 正待在「直播组织」里（与真机一致）
    store.dispatch(
      setCurrentOrg({ id: 'org-live', name: '直播组织' } as any),
    );
  });

  it('① ⭐⭐ 确认后才调 Tauri employee_create', async () => {
    await handleCreateEmployeeRequest(evt());
    // ⚠️ v1.0.34 / plan 092 W1：落库成功后**还会**重拉一次员工列表
    //   （`employee_list`）⇒ 这里只数**建人**那一条。
    const creates = invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_create');
    expect(creates).toHaveLength(1);
    expect(creates[0][0]).toBe('employee_create');
  });

  it('② ⭐⭐⭐ 传给 Rust 的 payload 必须带 systemPrompt 与 toolAccess', async () => {
    await handleCreateEmployeeRequest(evt());
    const input = invoke.mock.calls[0][1].input;
    expect(input.systemPrompt).toBe('你负责装环境，必须先用 bash 实际执行');
    expect(input.toolAccess).toBe('readwrite');
    expect(input.isFallback).toBe(true);
  });

  it('③ ⭐⭐⭐ 用户取消 ⇒ 绝不能调 Tauri，且回填 ok:false', async () => {
    __setConfirmFn(async () => false);
    await handleCreateEmployeeRequest(evt());
    expect(invoke, '用户取消了却还落库了').not.toHaveBeenCalled();
    const body = JSON.parse(fetchWithAuth.mock.calls[0][1].body);
    expect(body.result.ok).toBe(false);
    expect(body.result.error).toMatch(/取消/);
  });

  it('④ ⭐⭐ 回填必须走 fetchWithAuth（裸 fetch 到不了 sidecar）', async () => {
    await handleCreateEmployeeRequest(evt());
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    const [path, opts] = fetchWithAuth.mock.calls[0];
    expect(path).toBe('/api/desktop-command/result');
    expect(opts.method).toBe('POST');
  });

  it('⑤ ⭐⭐ 落库失败 ⇒ 回填失败原因（不静默）', async () => {
    invoke.mockRejectedValue(new Error('数据库忙'));
    await handleCreateEmployeeRequest(evt());
    const body = JSON.parse(fetchWithAuth.mock.calls[0][1].body);
    expect(body.result.ok).toBe(false);
    expect(body.result.error).toBe('数据库忙');
  });

  it('⑥ ⭐⭐ 同一 callId 重复投递只处理一次（SSE 重放幂等）', async () => {
    handleCreateEmployeeRequestEvent(evt());
    handleCreateEmployeeRequestEvent(evt());
    handleCreateEmployeeRequestEvent(evt());
    await new Promise((r) => setTimeout(r, 0));
    expect(
      invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_create'),
      '重复事件导致重复建人',
    ).toHaveLength(1);
  });

  it('⑦ ⭐ 非法载荷静默丢弃并 warn（不抛给上层）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => handleCreateEmployeeRequestEvent(undefined)).not.toThrow();
    expect(() => handleCreateEmployeeRequestEvent({} as any)).not.toThrow();
    expect(warn).toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

/**
 * ⭐⭐⭐ v1.0.34 —— **组织归属 / 职位**守卫（真机 2026-11-03 的根因）。
 *
 * 现场：CEO 的「一键新建数字员工」**落库成功**（员工确实进了 employees 表），
 * 但 `org_id` 写成了字面量 `'default'` ⇒ 组织表里没这个 id
 * ⇒ 员工面板按 org 过滤 ⇒ **建成功了却永远不显示**
 * ⇒ 派工会话还报「该会话的员工数据缺失，无法发送消息」。
 */
describe('createEmployeeBridge 的组织归属与职位（v1.0.34）', () => {
  beforeEach(() => {
    invoke.mockReset();
    fetchWithAuth.mockReset();
    invoke.mockResolvedValue({ id: 'emp-1', name: '环境工程师' });
    fetchWithAuth.mockResolvedValue({ ok: true, status: 200 });
    __setConfirmFn(async () => true);
    store.dispatch(setCurrentOrg({ id: 'org-live', name: '直播组织' } as any));
  });

  const withDraft = (draft: Partial<CreateEmployeeRequestEvent['draft']>) =>
    evt({ draft: { ...evt().draft, ...draft } });

  it('① ⭐⭐⭐ ⛔ 绝不能把组织写成字面量 default（那是隐形员工的根因）', async () => {
    await handleCreateEmployeeRequest(evt());
    const input = invoke.mock.calls[0][1].input;
    expect(input.orgId, '落库组织是悬空值 default').not.toBe('default');
  });

  it('② ⭐⭐⭐ sidecar 给了组织归属 ⇒ 原样透传（数据库真相优先）', async () => {
    await handleCreateEmployeeRequest(withDraft({ orgId: 'org-from-sidecar' }));
    const input = invoke.mock.calls[0][1].input;
    expect(input.orgId).toBe('org-from-sidecar');
  });

  it('③ ⭐⭐⭐ sidecar 没给 ⇒ 用桌面当前组织兜底（不再写 default）', async () => {
    await handleCreateEmployeeRequest(evt());
    const input = invoke.mock.calls[0][1].input;
    expect(input.orgId).toBe('org-live');
  });

  it('④ ⭐⭐⭐ 两边都拿不到组织 ⇒ 绝不落库，且回填失败原因', async () => {
    store.dispatch(clearCurrentOrg());
    await handleCreateEmployeeRequest(evt());
    expect(invoke, '没有组织却仍然落库了（会变成隐形员工）').not.toHaveBeenCalled();
    const body = JSON.parse(fetchWithAuth.mock.calls[0][1].body);
    expect(body.result.ok).toBe(false);
    expect(body.result.error).toMatch(/组织/);
  });

  it('⑤ ⭐⭐ 职位 title 必须落库（少了它面板显示 role=member）', async () => {
    await handleCreateEmployeeRequest(withDraft({ title: '环境工程师' }));
    const input = invoke.mock.calls[0][1].input;
    expect(input.title).toBe('环境工程师');
  });

  it('⑥ ⭐⭐ 没传 title 时用 roleTitle 兜底', async () => {
    await handleCreateEmployeeRequest(withDraft({ roleTitle: '环境工程师' }));
    const input = invoke.mock.calls[0][1].input;
    expect(input.title).toBe('环境工程师');
  });
});

/**
 * ⭐⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认**守卫（真机 2026-11-05 的根因）。
 *
 * 现场（用户原话）：「AI 提示弹窗，等用户确认，其实没有，用户反复『同意』
 * 之后，才出现弹窗」+「创建数字员工成功，但是右侧列表里并没有显示出来」。
 *
 * 取证结论：
 *   ① `confirm` 阶段**从不弹窗** ⇒ 模型说「请在弹窗里确认」时**弹窗不存在**
 *      （老实现把弹窗放在 `commit` 阶段）⇒ 用户只能反复口头同意；
 *   ② 落库走**裸 invoke**（绕过 redux thunk）⇒ **没人刷新员工列表**
 *      ⇒ 右侧「成员」列表永远看不到刚建的员工（库里其实有那一行）。
 */
describe('createEmployeeBridge 提案确认与列表刷新（plan 092 W1）', () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  // ⚠️ callId 必须**逐条不同** —— 桥接按 callId 幂等（同一 id 只处理一次），
  //   而那个集合是**模块级**的（跨用例共享）⇒ 重号会被静默吞掉。
  let proposalSeq = 0;

  function proposalEvt(
    over: Partial<CreateEmployeeProposalEvent> = {},
  ): CreateEmployeeProposalEvent {
    proposalSeq += 1;
    return {
      callId: `dc_prop_${proposalSeq}`,
      sessionKey: 'clawdao:ceo:x',
      draft: {
        name: '环境工程师',
        systemPrompt: '你负责装环境，必须先用 bash 实际执行',
        role: 'member',
        toolAccess: 'readwrite',
        isFallback: false,
        orgId: 'org-live',
      },
      ...over,
    };
  }

  beforeEach(() => {
    invoke.mockReset();
    fetchWithAuth.mockReset();
    // ⭐ `employee_list` 必须返回**数组**（thunk 的 fulfilled reducer 会 map 它）
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'employee_list' ? [] : { id: 'emp-1', name: '环境工程师' },
    );
    fetchWithAuth.mockResolvedValue({ ok: true, status: 200 });
    __setConfirmFn(async () => true);
    __setProposalConfirmFn(async () => true);
    store.dispatch(setCurrentOrg({ id: 'org-live', name: '直播组织' } as any));
  });

  it('① ⭐⭐⭐ 提案事件 ⇒ 弹窗问人 ⇒ 回填 ok:true（sidecar 才知道用户点了同意）', async () => {
    handleCreateEmployeeProposalEvent(proposalEvt());
    await tick();
    const body = JSON.parse(fetchWithAuth.mock.calls[0][1].body);
    expect(body.result.ok).toBe(true);
  });

  it('② ⭐⭐⭐ 用户取消 ⇒ 回填 ok:false（sidecar 据此**不发** approvalId）', async () => {
    __setProposalConfirmFn(async () => false);
    handleCreateEmployeeProposalEvent(proposalEvt());
    await tick();
    const body = JSON.parse(fetchWithAuth.mock.calls[0][1].body);
    expect(body.result.ok).toBe(false);
    expect(body.result.error).toMatch(/没有确认/);
  });

  it('③ ⭐⭐⭐ 提案阶段**绝不落库**（这一步只是问人，一个字节都不写）', async () => {
    handleCreateEmployeeProposalEvent(proposalEvt());
    await tick();
    expect(
      invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_create'),
      '提案阶段就落库了 ⇒ 确认闸门形同虚设',
    ).toHaveLength(0);
  });

  it('④ ⭐⭐ 人已点头（confirmed:true）⇒ 落库时**不再弹第二次**', async () => {
    const confirmSpy = vi.fn(async () => true);
    __setConfirmFn(confirmSpy);
    await handleCreateEmployeeRequest(evt({ confirmed: true }));
    expect(confirmSpy, '同一个弹窗被弹了两次（用户要反复点同意）').not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_create')).toHaveLength(1);
  });

  it('⑤ ⭐⭐ 同一个 approvalId 重复 commit ⇒ 只建**一个**员工（幂等）', async () => {
    await handleCreateEmployeeRequest(
      evt({ confirmed: true, approvalId: 'emp_same_1', callId: 'dc_a' }),
    );
    await handleCreateEmployeeRequest(
      evt({ confirmed: true, approvalId: 'emp_same_1', callId: 'dc_b' }),
    );
    expect(
      invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_create'),
      '同一个提案建出了两个员工',
    ).toHaveLength(1);
  });

  it('⑥ ⭐⭐⭐ 建人成功后必须**重拉员工列表**（真机：建成了却看不见）', async () => {
    await handleCreateEmployeeRequest(evt({ confirmed: true }));
    await tick();
    const listCalls = invoke.mock.calls.filter((c: any[]) => c[0] === 'employee_list');
    expect(
      listCalls.length,
      '没有重新拉员工列表 ⇒ 右侧「成员」列表永远看不到刚建的员工',
    ).toBeGreaterThan(0);
    expect(listCalls[0][1]).toEqual({ orgId: 'org-live' });
  });
});