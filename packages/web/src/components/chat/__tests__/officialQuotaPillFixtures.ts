/**
 * `OfficialQuotaPill` 的**共用**渲染夹具（Δ172 抽出来的）。
 *
 * ⚠️ 为什么抽：药丸有两份守卫文件，各自要「一个 balance 可控的 store」。
 *   第二份（`officialQuotaPillDailyCap.test.tsx`）第一版是自己抄了一份
 *   `makeStore` —— 而「两份夹具各自漂移」正是本仓反复付过学费的那一类
 *   （Δ170 把三份语义不等的 `stripComments` 收敛成一个公共件，同因）。
 *   ⇒ 药丸的渲染条件（哪几个 slice、开关怎么置位、status 怎么给）**只有一份**。
 *
 * 药丸从 store 读 `balance` / `status`，**不是**从 props 读
 * ⇒ 不包 `<Provider>` 会在 `useSelector` 处直接抛
 * 「could not find react-redux context value」。
 */
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { OfficialQuotaPill } from '../OfficialQuotaPill';
import modelReducer from '../../../store/modelSlice';
import officialGatewayReducer from '../../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';

const OFFICIAL = OFFICIAL_GATEWAY_ENTRY_ID;

/**
 * 一份「余额充足」的 balance，好让别的东西成为唯一的阻断。
 *
 * ⚠️ 余额取 **123456** 而不是 500000：500000 渲染成 `50.0万`（一位小数，
 *   因为 `wan < 100` 走 `toFixed(1)`），而 123456 渲染成 `12.3万` ——
 *   两者都不是「50万」。第一版守卫写 `not.toContain('50万')`，
 *   于是**因为错误的原因而绿**：`50.0万` 本来就不含「50万」这个子串。
 *   ⇒ 夹具里的数字必须选一个**渲染结果无歧义**的。
 */
export const RICH_AVAILABLE = 123_456;
export const RICH_LABEL = '12.3万';

export const richBalance = (over: Record<string, unknown> = {}) => ({
  available: RICH_AVAILABLE,
  nextExpiry: null,
  dailyCap: null,
  dailyUsed: null,
  dailyResetsAt: null,
  dailyDayBoundary: null,
  dailyTimezone: null,
  items: [],
  ...over,
});

export function makePillStore(opts: { on?: boolean; balance?: any; status?: string } = {}) {
  const on = opts.on ?? true;
  return configureStore({
    reducer: { model: modelReducer, officialGateway: officialGatewayReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: {
          llm: on ? OFFICIAL : 'api-llm-deepseek-1',
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      officialGateway: {
        balance: opts.balance ?? null,
        status: opts.status ?? (opts.balance ? 'ready' : 'idle'),
        error: null,
      },
    } as never,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

/** SSR 渲染药丸。⚠️ `useEffect` 不会跑 —— 这里只验「按当前状态渲染出什么」。 */
export function renderPill(store: unknown, props: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(Provider, { store } as never, createElement(OfficialQuotaPill, props as never)),
  );
}
