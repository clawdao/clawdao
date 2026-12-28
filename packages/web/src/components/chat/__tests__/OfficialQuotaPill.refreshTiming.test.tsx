/**
 * Δ95：算力药丸必须在**一次回合结账后立刻**刷新，不能只靠 60 秒轮询。
 *
 * 为什么要单独测它（`OfficialQuotaPill.test.tsx` 测不了）：
 * 那个文件用 `renderToStaticMarkup` 做 SSR，**useEffect 根本不跑**。
 * 而本条要验的恰恰是 effect —— 「什么时候去取数」。
 *
 * 判据分三层，缺一条就会出现一类假绿：
 *   ① 挂载时要取一次（轮询的起点）
 *   ② **助手**消息落库 → 立刻再取一次（消耗已发生）
 *   ③ **用户**消息落库 → **不许**取（那会儿还没扣钱）
 *      这一条最容易被写漏：只判「消息数变了」的话，用户每发一次问就多一次请求。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import { OfficialQuotaPill } from '../OfficialQuotaPill';
import modelReducer from '../../../store/modelSlice';
import officialGatewayReducer from '../../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';
import { fetchOfficialGatewayBalance } from '../../../store/officialGatewayThunks';
import { isUnified } from '../../../store/slices/chatSession.slice';
import { ACCOUNT_SESSION_CHANGED_EVENT } from '../../../services/accountBridge';

// ⚠️ 前缀**从 thunk 自身取**，不手写。
//   手写的版本先写成 `officialGateway/fetchOfficialGatewayBalance`，
//   而真实值是 `officialGateway/fetchBalance` —— 于是「0 次派发」，
//   看起来像组件没取数，实际是夹具写错了（又一次假红）。
const FETCH_PREFIX = fetchOfficialGatewayBalance.typePrefix;
const PUSH = 'test/ceoChatPush';
const PUSH_UNIFIED = 'test/chatSessionPush';

/**
 * 只数「取了几次数」，不关心取回来什么。
 *
 * ⚠️ 记录器必须 **concat** 在默认中间件**之后**，不能替换 thunk ——
 *   替换掉的话 `createAsyncThunk` 的函数根本不会被执行，
 *   一个 `pending` 动作都不会发出来，于是「0 次派发」看起来像是
 *   组件没取数（实际是夹具坏了）。这种假红很容易被误判成真缺陷。
 */
function makeStore(on = true) {
  const dispatched: string[] = [];
  const store = configureStore({
    reducer: {
      model: modelReducer,
      officialGateway: officialGatewayReducer,
      // 最小 reducer：只维护 `messages`，够这个组件读即可
      ceoChat: (
        state: { messages: any[] } = { messages: [] },
        action: any,
      ) => (action.type === PUSH
        ? { messages: [...state.messages, action.payload] }
        : state),
      // 统一 slice：只维护 `sessions`，用于 Δ162 证明「本组件的触发源是 legacy」
      chatSession: (
        state: { sessions: Record<string, any> } = { sessions: {} },
        action: any,
      ) => (action.type === PUSH_UNIFIED
        ? { sessions: { ...state.sessions, 's1': { messages: [ action.payload ] } } }
        : state),
    } as any,
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: {
          llm: on ? OFFICIAL_GATEWAY_ENTRY_ID : 'api-llm-deepseek-1',
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      officialGateway: { balance: null, status: 'idle', error: null },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }).concat(() => (next) => (action: any) => {
      // ⚠️ 只数 `pending`：一次派发会产生 pending + rejected/fulfilled **两个**动作，
      //   按前缀全收的话「取一次」会被数成 2 次，判据直接错位。
      if (action && action.type === `${FETCH_PREFIX}/pending`) {
        dispatched.push(action.type);
      }
      return next(action);
    }),
  });
  return { store, dispatched };
}

const fetchCount = (d: string[]) => d.length;  // 记录器已只收 pending

describe('OfficialQuotaPill：刷新时机（Δ95）', () => {
  beforeEach(() => cleanup());

  it('挂载时取一次；助手消息落库再取一次；用户消息落库**不取**', async () => {
    const { store, dispatched } = makeStore(true);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });

    expect(fetchCount(dispatched), '挂载时应取一次（轮询起点）').toBe(1);

    // ② 助手消息落库 = 一次消耗已经发生并结账 ⇒ 必须立刻取
    await act(async () => {
      store.dispatch({ type: PUSH, payload: { id: 'm1', role: 'ceo' } });
    });
    expect(fetchCount(dispatched), '助手消息落库后应立刻刷新').toBe(2);

    // ③ 用户消息落库 = 还没扣钱 ⇒ 不该多取一次
    await act(async () => {
      store.dispatch({ type: PUSH, payload: { id: 'm2', role: 'user' } });
    });
    expect(
      fetchCount(dispatched),
      '用户消息落库不该触发取数 —— 那时还没扣钱；只判「消息数变了」就会每次发问都多取一次',
    ).toBe(2);
  });

  it('网关关闭时一律不取（连助手消息落库也不取）', async () => {
    const { store, dispatched } = makeStore(false);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    await act(async () => {
      store.dispatch({ type: PUSH, payload: { id: 'm1', role: 'ceo' } });
    });

    expect(fetchCount(dispatched), '网关关闭时不该发任何请求').toBe(0);
  });
});

/**
 * Δ162：`CLAWDAO_CHAT_UNIFIED` 的默认值是**安全默认**，本组件的触发源是 legacy。
 *
 * ── 为什么这条要钉 ────────────────────────────────────────────────────────
 * `OfficialQuotaPill.tsx` 的注释自己写着：
 *   「**做 stage 5 的人必须知道：本组件要跟着改。**
 *     漏改的后果是**静默**的 —— 不会报错，只是刷新悄悄不发生了。」
 *
 * ⚠️ 「静默」是这件事的全部要害：药丸停在 60 秒轮询上，**不报错、不白屏、
 *   没有任何测试会红** —— 而用户看到的是一个最多旧一分钟的算力数。
 *   一句注释约束不了任何人 ⇒ 按本 plan 的老办法，把它变成**可执行的**。
 *
 * ── 钉的是两件不同的事 ────────────────────────────────────────────────────
 *   ① **今天的安全默认**：flag 默认 OFF，且**只有** `'1'` / `'true'` 算开。
 *      这条才是**今天**就会咬人的 —— 谁把默认翻开，药丸当场静默坏掉，
 *      不用等 stage 5。
 *   ② **本组件的触发源仍是 legacy `ceoChat`**：把 flag 打开、只往统一 slice
 *      写消息，药丸**不会**刷新 —— 这正是迁移后「忘了改本组件」时的样子，
 *      现在被当成断言钉住。
 *
 * ⭐ 第 ② 条**不是**在给现状背书，是**给迁移留一个会响的铃**：
 *   迁移一旦开始（有人真往 `chatSession` 写消息、或本组件改读 `isUnified()`），
 *   本条会红并提示「迁移开始了，请把本组件一起迁」。
 */
describe('Δ162 CLAWDAO_CHAT_UNIFIED 的安全默认与本组件的触发源', () => {
  beforeEach(() => {
    cleanup();
    delete (globalThis as any).CLAWDAO_CHAT_UNIFIED;
  });
  afterEach(() => {
    delete (globalThis as any).CLAWDAO_CHAT_UNIFIED;
  });

  it('默认是关的（没有任何地方设它 ⇒ false）', () => {
    // 破坏①：把 `process.env.CLAWDAO_CHAT_UNIFIED` 的默认值写成开 → 本条红。
    // 后果不是「以后迁移麻烦」，是**今天**药丸就静默停止响应结账刷新。
    expect(isUnified()).toBe(false);
  });

  it('只有 \'1\' / \'true\' 算开，任意其它真值不算', () => {
    // 破坏②：写成 `Boolean(flag)` → '0' / 'yes' / 'on' 全都会被当成开。
    // 这类「顺手宽松一点」的改动**看起来无害**，因为正常部署只设 '1'；
    // 但它会让「flag 到底开没开」这件事从确定的变成看运气。
    for (const v of [ '0', 'yes', 'on', 'TRUE', 'true ', 'False', '' ]) {
      (globalThis as any).CLAWDAO_CHAT_UNIFIED = v;
      expect(isUnified(), `CLAWDAO_CHAT_UNIFIED=${JSON.stringify(v)} 不该算开`).toBe(false);
    }
    for (const v of [ '1', 'true' ]) {
      (globalThis as any).CLAWDAO_CHAT_UNIFIED = v;
      expect(isUnified(), `CLAWDAO_CHAT_UNIFIED=${JSON.stringify(v)} 应当算开`).toBe(true);
    }
  });

  it('flag 打开时，本组件仍读 legacy：只往统一 slice 写消息**不会**刷新', async () => {
    // 这条钉的是**能力边界声明**。它今天成立是因为 flag 默认关；
    // 一旦迁移真的开始，它会红 —— 那正是我们要的铃。
    (globalThis as any).CLAWDAO_CHAT_UNIFIED = '1';
    const { store, dispatched } = makeStore(true);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    const mountFetches = fetchCount(dispatched);

    await act(async () => {
      store.dispatch({ type: PUSH_UNIFIED, payload: { id: 'u1', role: 'ceo' } });
    });

    expect(fetchCount(dispatched), '本组件的刷新触发源是 legacy `ceoChat`，不是统一 slice。'
      + '若这条红了，说明统一 slice 迁移已经开始 —— **请把本组件一起迁**，'
      + '否则药丸会静默退回 60 秒轮询（不报错、只是数字旧一分钟）').toBe(mountFetches);
  });

  it('flag 打开时，legacy 路径**照常**刷新（反向上面那条不是「它压根不刷新」）', async () => {
    (globalThis as any).CLAWDAO_CHAT_UNIFIED = '1';
    const { store, dispatched } = makeStore(true);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    await act(async () => {
      store.dispatch({ type: PUSH, payload: { id: 'm1', role: 'ceo' } });
    });

    expect(fetchCount(dispatched), 'legacy 路径必须照常刷新 —— 否则上一条只是「它坏了」').toBe(2);
  });
});

/**
 * Δ164：登录那一刻必须立刻刷一次余额。
 *
 * ── 用户第一眼看到什么 ────────────────────────────────────────────────────
 * 全新用户的路径：装好 → 弹窗「登录 / 注册，领取 100 万 Token」→ 浏览器登录 →
 * `persistSession` 落盘并广播 `clawdao:account-session-changed`。
 * 而 `fetchOfficialGatewayBalance` 在**没有 token 时直接返回 `null`、连网络都不发**
 * （既有那条「returns null without a network call when there is no token」钉着）。
 * ⇒ 登录前 `state.officialGateway.balance` 恒为 `null`。
 *
 * ⚠️ 而本组件的刷新触发只有两个：挂载 + 助手消息落库 + 60 秒轮询。
 *   **没有任何一个在登录时触发。** ⇒ 用户刚拿到 100 万算力，
 *   药丸上仍然是「读不到」那一档，**最多要等 60 秒**才变。
 *
 * ⭐ 这是整条漏斗上**最不该慢**的一步：产品刚要求他登录领额度，
 *   他登录完却看不到额度 —— 那一分钟里「有没有领到」是**无法回答**的。
 *   与 plan 自己的「**不知道不许显示成 0，但真的是有也不能显示成不知道**」同族：
 *   这里不是显示了 0，是**该知道的「不知道」被一直挂着**。
 *
 * ── 为什么不是「在 slice 里订阅」 ──────────────────────────────────────────
 * `ACCOUNT_SESSION_CHANGED_EVENT` 是 window 事件，slice 里订阅就等于给 store 加副作用。
 * 本组件本来就挂在 store 上、多读一个事件是它自己的事 ——
 * 与它已有的两个触发（轮询、回合结账）是同一类东西。
 * ⚠️ 而且**一处修好两处受益**：`OfficialGatewaySwitch` 读的是同一个 slice。
 */
describe('Δ164 登录那一刻必须立刻刷一次余额', () => {
  beforeEach(() => cleanup());
  afterEach(() => cleanup());

  it('登录（会话变更）→ 立刻再取一次', async () => {
    const { store, dispatched } = makeStore(true);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    const afterMount = fetchCount(dispatched);
    expect(afterMount, '前置自检：挂载取了一次').toBe(1);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    expect(fetchCount(dispatched),
      '登录后没有刷新余额 —— 而登录前余额恒为 null（没 token 时连请求都不发），'
      + '于是用户刚拿到 100 万算力，药丸上却还是「读不到」，最多要等 60 秒的轮询。'
      + '产品刚要求他登录领额度，他登录完却看不到额度。').toBe(afterMount + 1);
  });

  it('反向：别的 window 事件**不得**触发取数（否则上面那条是「什么事件都触发」）', async () => {
    const { store, dispatched } = makeStore(true);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    const afterMount = fetchCount(dispatched);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('some-unrelated-event'));
    });

    expect(fetchCount(dispatched), '无关事件不该触发余额请求').toBe(afterMount);
  });

  it('网关关闭时，登录**也不取**（用户用不到算力，与其余触发一致）', async () => {
    const { store, dispatched } = makeStore(false);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    expect(fetchCount(dispatched), '网关关闭时不该发任何请求').toBe(0);
  });

  /**
   * ⭐⭐ 这一条比上面三条都严重：它不是「慢」，是**显示别人的数**。
   *
   * `officialGatewaySlice` 的 `null` 分支是**刻意**保留旧值的
   * （注释：「Keep whatever we last knew rather than blanking the pill
   * — a stale number is more useful than no number」）。
   * 那个理由对「网络失败」成立，对「**没有凭证**」不成立 ——
   * 后者不是「读不到这个账号的额度」，而是「**这个账号根本不存在**」。
   *
   * ⭐ 而 `fetchOfficialGatewayBalance` 在没 token 时**直接返回 `null`、连请求都不发**
   *   （既有那条「returns null without a network call when there is no token」钉着），
   *   于是登出后触发的那次刷新拿回的正是 `null` ⇒ 旧值被**永久保留**。
   *
   * ⇒ 上一条账号（可能是家人 / 前同事 / 客户的机器）登出后，
   *   药丸与「我的权益」**一直**显示他的算力与额度明细，直到重启应用。
   *   `App.tsx` 的 `handleClearAccount` 只清了 accountBridge，没有任何东西清这个 slice。
   */
  it('登出（会话变更）→ 上一个账号的余额必须被**清掉**，不得留在屏幕上', async () => {
    const { store } = makeStore(true);

    // 先把「上一个账号的余额」放进去（直接派发 fulfilled，等价于真取到了数）
    store.dispatch({
      type: `${FETCH_PREFIX}/fulfilled`,
      payload: {
        available: 1000000,
        total: 1000000,
        nextExpiry: '2026-10-07T08:00:00.000Z',
        dailyUsed: 0,
        dailyCap: 200000,
        items: [ { title: '上一个账号的赠送算力', status: 'active', expiresAt: null, remaining: { tokens: 1000000 }, scope: 'global' } ],
      },
    });
    expect((store.getState() as any).officialGateway.balance?.available,
      '前置自检：余额没放进去').toBe(1000000);

    await act(async () => {
      render(createElement(Provider, { store }, createElement(OfficialQuotaPill, {})));
    });

    // 登出：`accountBridgeService.clearSession()` → `persistSession(null)` → 广播
    await act(async () => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    expect((store.getState() as any).officialGateway.balance,
      '登出后上一个账号的算力还留在屏幕上。这不是「数字旧了一分钟」，'
      + '是**另一个人的额度**。slice 保留旧值的理由（「读不到时旧数字比没数字有用」）'
      + '只对「网络失败」成立，对「没有凭证」不成立 —— 后者是「这个账号不存在」，'
      + '不是「读不到」。正确做法是**先清再重取**：登录时重取新账号的，登出时重取拿回 null，'
      + '两种情况都落在「屏幕上只有当前账号的数」这个不变式上。').toBeNull();
  });
});
