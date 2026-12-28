// DesktopAuthCallbackHandler — listens for the auth callback ddn-hub
// issues after a successful web login.
//
// Flow (v1.0.31; root cause re-diagnosed in v1.0.35):
//   handleLoginWeb() opens
//     `${baseUrl}/auth/desktop-callback?state=…&device_code=…&port=<port>&redirect=clawdao://auth/callback`
//   → user logs in there
//   → ddn-hub POSTs `http://127.0.0.1:<port>/auth?state=…&device_code=…`
//     (see auth_loopback.rs) — primary path: the browser's session token
//     never enters this process; only a one-time device code does.
//   → Rust emits `desktop-auth://callback` → this component validates
//     state (CSRF) and exchanges the device code for a **client-scoped
//     credential** via `accountBridgeService.loginWithClientToken()`.
//
// ⭐ plan 141 —— 两种凭证载体（新旧共存，过渡期）：
//   · `device_code`（**新协议**）：本组件拿它去服务端换一张 `lims_` 客户端专用
//     凭证 ⇒ 浏览器那张用户会话 JWT **永不进入桌面端**（两端生命周期解耦）。
//   · `token`（**旧协议**）：网页端直接把自己的会话 JWT 交过来。仅为了兼容
//     **还没升级的旧客户端**保留；旧客户端退役后删掉这条分支。
//
// Fallback (port=0, loopback failed to start):
//   → ddn-hub `window.location.replace(clawdao://auth/callback?state=…&device_code=…)`
//     → Tauri deep-link plugin emits 'deep-link://new-url' → this listener
//       catches it as well.
//   ⚠️ v1.0.35: the old note "Rust drops `clawdao://auth/*` at the source"
//   was removed together with the Rust re-emit itself. That re-emit was the
//   macOS stack-overflow root cause (self-emit of the very event it listened
//   to, see lib.rs / tmp/bugs/login.md). The plugin's emit always reached
//   this listener directly, so the fallback above never actually depended on
//   the Rust-side copy.
//
// ⭐⭐ web 形态（浏览器访问 :5291 / preview，没有 Tauri 原生壳）：
//   没有 deep-link、也没有 loopback ⇒ 回调**就在地址栏里**
//   （`<web 页面>?state=…&device_code=…`，见 services/accountWebLogin
//   的 `buildWebLoginUrl`）。这一分支直接读 `window.location` 消费，
//   消费完把参数从地址栏抹掉（state 本来就单次使用，刷新不该重放）。
//   ⚠️ 必须是上次发起登录的**同一个标签页**：state 存在 sessionStorage
//   （标签页级）。这也是 web 形态用 `_self` 而不是开新标签的原因。
//
// The credential ends up in `auth_state.ddnHub.authToken` via the existing
// persistSession path, so every downstream consumer (CEO session,
// 觉知岛智能体, marketplace, publish connector) keeps working unchanged.

import { useEffect, useRef } from 'react';
import { listen, isWebMode, type UnlistenFn } from '@/services/tauri';
import { getCurrent as getCurrentDeepLink } from '@tauri-apps/plugin-deep-link';
import { parseAuthCallback, parseWebAuthCallback, type ParsedAuthCallback } from '../../services/authCallback';
import { consumeDesktopLoginState } from '../../services/desktopLoginState';
import { ackDesktopLogin } from '../../services/desktopAuthAck';
import { accountBridgeService, type DdnHubAccountSession } from '../../services/accountBridge';
import { exchangeDeviceCodeForToken } from '../../services/accountClientToken';
import { localStore } from '../../services/store';
import { safeUnlisten, safeUnlistenAll } from '../../services/tauriUnlisten';

const showToast = (message: string, kind: 'info' | 'error' = 'info') => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: { message, kind } }));
};

interface DesktopAuthCallbackHandlerProps {
  onLoggedIn: (session: DdnHubAccountSession) => void;
  onCloseLoginModal: () => void;
}

// ponytail: v1.0.31 — 跨 cold-start 去重。同一个 auth 回调 URL
// （clawdao://auth/callback 或 desktop-auth://callback/…）可能在 macOS
// 重启时被 OS 重新塞回 `getCurrent()`（Launch Services 把上次的 URL 当
// "initial URL" 重发）。单纯 useRef 只在当前 session 内有效，重启后 ref
// 重置 → 同 URL 被当全新事件再处理一遍 → state CSRF token 早被
// consumeDesktopLoginState 消费过 → 走"state 不匹配"toast 兜底，体验割裂。
// 落 localStore 后：跨重启也能识别同 URL，直接 return。
// 上限 50 条避免 store.bin 无限增长（每个 URL 几百字节 ≈ 25KB 上限）。
//
// ponytail: v1.0.31 同一个 set 也用于 HTTP loopback 的 event payload
// （{state, token} 字符串化）。两个通道同一个 key namespace，避免同一次
// 登录被 deep-link + loopback 双发。
//
// ⚠️ 2026-10-16：**`processed.add(key)` 必须在 `consumeDesktopLoginState`
//   校验通过之后**，不能像原来那样在校验之前就记 + 持久化。
//   原来那个顺序等价于「**任何一次尝试都会永久拉黑这个 state**」：
//   只要有一次回调到达（哪怕因为 state 早已过期而校验失败），key 就进了
//   跨重启持久化的集合；之后用户刷新网页重试，同一个 state 会在函数第一行
//   `processed.has(key)` 被**静默 return** —— 不弹 toast、不登录、浏览器那边
//   永远停在「正在唤起桌面端…」。用户看到的现象就是「确认了也登不上」。
//   ⇒ 集合的语义必须是「**我成功处理过**」，不是「我见过」。
//   放慢一点并不削弱去重：真正成功的那次已经把 state 消费掉了
//   （consumeDesktopLoginState 是单次使用），重放必然校验失败并弹 toast，
//   不会二次落盘。
const PROCESSED_KEY = 'clawdao:desktop-auth-processed-urls';
const PROCESSED_MAX = 50;

const loadProcessedUrls = async (): Promise<Set<string>> => {
  try {
    const arr = await localStore.getItem<string[]>(PROCESSED_KEY);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
};

const saveProcessedUrls = async (set: Set<string>): Promise<void> => {
  // FIFO trim to keep store size bounded.
  const arr = Array.from(set);
  const trimmed = arr.length > PROCESSED_MAX ? arr.slice(arr.length - PROCESSED_MAX) : arr;
  try {
    await localStore.setItem(PROCESSED_KEY, trimmed);
  } catch {
    // best effort — localStore failure shouldn't break login flow
  }
};

const DesktopAuthCallbackHandler: React.FC<DesktopAuthCallbackHandlerProps> = ({
  onLoggedIn,
  onCloseLoginModal,
}) => {
  // Re-entry guard: same deep-link payload fired twice (macOS cold
  // start + onOpenUrl race) must only consume the state once.
  // Persisted to localStore so a macOS relaunch that re-dispatches
  // the same URL doesn't trigger a second `loginViaCallback`.
  const processedRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unlistenFns: UnlistenFn[] = [];

    /**
     * ⭐ plan 141 —— 两条回调通道（deep-link / loopback）**共用**这一段收尾。
     *
     * · 新协议（`deviceCode`）：拿它去服务端换一张**客户端专用凭证**（`lims_`）——
     *   浏览器那张用户会话 JWT **不参与**这一步，也**不会**落进本进程；
     * · 旧协议（`token`）：直接用网页端交来的会话 JWT（过渡期兼容）。
     */
    const completeLogin = async (
      state: string,
      credential: { token?: string; deviceCode?: string },
    ): Promise<void> => {
      try {
        const session = credential.deviceCode
          ? await (async () => {
              const clientCredential = await exchangeDeviceCodeForToken(credential.deviceCode!);
              return accountBridgeService.loginWithClientToken({
                token: clientCredential.token,
                state,
                tokenUuid: clientCredential.tokenUuid,
              });
            })()
          : await accountBridgeService.loginViaCallback({
              token: credential.token ?? '',
              state,
            });
        void ackDesktopLogin({ state, ok: true });
        showToast(`已登录为 ${session.displayName}`, 'info');
        onLoggedIn(session);
        onCloseLoginModal();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void ackDesktopLogin({ state, ok: false, message: `登录失败：${message}` });
        showToast(`登录失败：${message}`, 'error');
      }
    };

    const handleParsed = (parsed: ParsedAuthCallback, dedupeKey: string) => {
      const processed = processedRef.current;
      if (!processed || processed.has(dedupeKey)) return;

      // ⚠️ 去重键**只能在真正处理过之后**才记 —— 见 PROCESSED_KEY 上方注释。
      if (!consumeDesktopLoginState(parsed.state)) {
        showToast('登录回调已过期或 state 不匹配，请重新发起网页登录', 'error');
        void ackDesktopLogin({ state: parsed.state, ok: false, message: '登录回调已过期或 state 不匹配' });
        return;
      }
      processed.add(dedupeKey);
      void saveProcessedUrls(processed);

      void completeLogin(parsed.state, {
        token: parsed.token,
        deviceCode: parsed.deviceCode,
      });
    };

    const handle = (raw: string) => {
      const parsed = parseAuthCallback(raw);
      if (!parsed) return;
      handleParsed(parsed, raw);
    };

    // ponytail: v1.0.31 — HTTP loopback payload（Rust auth_loopback.rs emit）。
    // {state, device_code} 直接从 event payload 取，跳过 URL 解析。
    // 用同样的 processedRef / consumeDesktopLoginState 路径，保持一致性。
    // ⭐ plan 141 —— payload 里带的是 **device_code**（一次性授权凭据），
    //   不是凭证本身；`token` 字段是**旧协议**的兼容位。
    const handlePayload = (
      state: string,
      payload: { token?: string; device_code?: string },
    ) => {
      const processed = processedRef.current;
      const key = `loopback:${state}`;
      if (!processed || processed.has(key)) return;

      // ⚠️ 去重键**只能在真正处理过之后**才记 —— 见 PROCESSED_KEY 上方注释。
      if (!consumeDesktopLoginState(state)) {
        showToast('登录回调已过期或 state 不匹配，请重新发起网页登录', 'error');
        void ackDesktopLogin({ state, ok: false, message: '登录回调已过期或 state 不匹配' });
        return;
      }
      processed.add(key);
      void saveProcessedUrls(processed);

      void completeLogin(state, {
        token: payload.token,
        deviceCode: payload.device_code,
      });
    };

    // ⭐⭐ web 形态：回调在地址栏里（ddn-hub 把 state + device_code 重定向回
    //   当前 web 页面）⇒ 消费一次，然后把参数从地址栏抹掉。
    //   这条路**不注册**任何 Tauri 监听（浏览器里 deep-link / loopback 都不存在，
    //   `getCurrentDeepLink()` 在浏览器里还会抛 `reading 'invoke'`）。
    if (isWebMode()) {
      const currentUrl = window.location.href;
      const parsedWeb = parseWebAuthCallback(currentUrl);
      if (!parsedWeb) {
        return () => {
          cancelled = true;
        };
      }
      // 先把一次性参数从地址栏抹掉：state 是单次使用的 ⇒ 刷新不该再重放，
      // 也不该留在浏览器历史里（浏览器返回键能回到带参数的 URL）。
      try {
        const clean = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', clean);
      } catch {
        /* 抹不掉也不影响消费（state 已被 consumeDesktopLoginState 单次使用） */
      }
      void loadProcessedUrls().then((set) => {
        if (cancelled) return;
        processedRef.current = set;
        handleParsed(parsedWeb, currentUrl);
      });
      return () => {
        cancelled = true;
      };
    }

    // ponytail: load persisted processed-set BEFORE registering the runtime
    // listener — otherwise a macOS cold-start that re-dispatches the same
    // URL on relaunch would slip through `processedRef.has(raw)` returning
    // false (ref still null) and re-trigger `loginViaCallback` even though
    // the URL was already consumed in the previous session.
    loadProcessedUrls()
      .then((set) => {
        if (cancelled) return;
        processedRef.current = set;
      })
      .catch((e) => {
        console.warn('[auth-callback] loadProcessedUrls failed:', e);
        if (!cancelled) processedRef.current = new Set();
      })
      .finally(() => {
        if (cancelled) return;

        // Cold-start path (macOS launch via clawdao://).
        getCurrentDeepLink()
          .then((urls: string[] | null) => {
            if (cancelled || !urls) return;
            urls.forEach((u) => handle(u));
          })
          .catch((e) => console.warn('[auth-callback] getCurrent failed:', e));

        // Runtime path (Tauri Rust → 'deep-link://new-url').
        listen<string[]>('deep-link://new-url', (event) => {
          const urls = event.payload || [];
          urls.forEach((u) => handle(u));
        })
          .then((u) => {
            if (cancelled) {
              // v1.0.31 — `safeUnlisten`, not `try { u(); } catch {}`:
              // Tauri v2 unlisten rejects ASYNCHRONOUSLY (see
              // services/tauriUnlisten.ts), which try/catch cannot catch.
              safeUnlisten(u);
              return;
            }
            unlistenFns.push(u);
          })
          .catch((e) => console.error('[auth-callback] listen failed:', e));

        // v1.0.31 — primary auth callback path: HTTP loopback (Rust → this event).
        // Bypasses tauri-plugin-deep-link's macOS recursion entirely.
        // ⭐ plan 141 —— payload 带的是 **device_code**（一次性授权凭据），
        //   `token` 只是旧协议的兼容位 ⇒ 两者至少要有一个。
        listen<{ state: string; token?: string; device_code?: string }>('desktop-auth://callback', (event) => {
          const p = event.payload;
          if (!p || !p.state || (!p.token && !p.device_code)) {
            // ⚠️ plan 065 Δ221：**只报存在性，绝不把 payload 本身交给 logger。**
            //
            // 原来这一行打的是 `p`。而这条分支的条件恰恰是「`p` 存在、
            // 但 `state` 或 `token` 缺了」—— 也就是**另一半仍然完整**的情形：
            // 缺 `state` 就把**完整的 token** 原样写进日志，缺 `token` 就把
            // OAuth `state`（CSRF 令牌）写进去。
            //
            // 这是「整对象打印」最隐蔽的一种形态：**诊断分支自己成了泄漏点**，
            // 而且它只在出错时触发 —— 而出错时人正打算把这段日志贴进 issue。
            //
            // 与 Δ144/Δ145「逐字段白名单，不把整个对象丢给 logger」是**同一条纪律**
            //（那两处守的是 ddn-hub 服务端 openaiCompat 的日志出口，这是客户端侧的第一个）。
            console.warn('[auth-callback] loopback payload missing state/credential:', {
              hasPayload: !!p,
              hasState: !!p?.state,
              hasToken: !!p?.token,
              hasDeviceCode: !!p?.device_code,
            });
            return;
          }
          handlePayload(p.state, { token: p.token, device_code: p.device_code });
        })
          .then((u) => {
            if (cancelled) {
              safeUnlisten(u);
              return;
            }
            unlistenFns.push(u);
          })
          .catch((e) => console.error('[auth-callback] loopback listen failed:', e));
      });

    return () => {
      cancelled = true;
      safeUnlistenAll(unlistenFns);
    };
  }, [onLoggedIn, onCloseLoginModal]);

  return null;
};

export default DesktopAuthCallbackHandler;
