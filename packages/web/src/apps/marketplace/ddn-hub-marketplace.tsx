/**
 * DdnHubMarketplaceWindow — 使用 Tauri WebviewWindow 打开 DDN-Hub 应用市场
 *
 * ClawDao 项目内的"应用市场"入口统一调用本组件，
 * 通过 iframe/Tauri Webview 跳转 DDN-Hub 原生 Marketplace 页面。
 *
 * ddn-hub 内部全部使用原生页面（mobile/src/pages/marketplace/*），
 * ClawDao 项目里调用时才使用 WebView 模式（本文档唯一允许 WebView 的入口）。
 *
 * ⭐⭐ v1.0.36 / plan 142 —— **客户端身份 ⇒ webview**（本组件的核心职责）：
 *
 *   这一页是**嵌在桌面端里的 webview**。webview 自己没有身份 ⇒ 用户在里面
 *   点「安装」时会被领到 ddn-hub 自己的登录页，登录完**客户端仍然未登录**
 *   （网页会话 ≠ 客户端凭证），而且付费/积分安装还会报「缺少 DAO 信息」。
 *
 *   ⇒ 本组件负责两件事：
 *   ① **把客户端已有的身份同步给 webview**（凭证 + DAO 上下文）
 *      —— webview 就不必再自己登录一遍；
 *   ② **webview 说「我要登录」时，由客户端发起授权**
 *      （`marketplaceAuthBridge` 的一次性 device_code 握手）
 *      —— 用户在 webview 里登录的那一次，**顺带把客户端也登上**。
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit } from '@/services/tauri';
import {
  getDdnHubAdminBaseUrl,
  getDdnHubBaseUrl,
} from '../../services/ddnHubConfig';
import { getDdnHubSessionToken } from '../../services/accountBridge';
import { showAppToast } from '../../services/toast';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import {
  createClientAuthGrant,
  isAllowedMarketplaceOrigin,
  isAuthDeliveredMessage,
  isAuthRequiredMessage,
  publishAuthGrant,
  publishClientSession,
  CLIENT_AUTH_GRANT_REUSE_WINDOW_MS,
  type ClientAuthGrant,
} from '../../services/marketplaceAuthBridge';

export interface DdnHubMarketplaceWindowProps {
  /** 桌面端 WebView 窗口标题 */
  windowTitle?: string;
  /** 桌面端 WebView 窗口宽度 */
  width?: number;
  /** 桌面端 WebView 窗口高度 */
  height?: number;
  /** 桌面端 WebView 启动的 H5 路径 */
  path?: string;
}

/**
 * 在桌面端 Tauri 中打开一个新的 WebviewWindow，加载 DDN-Hub Marketplace。
 * 默认加载 mobile Taro 的 /m/marketplace（如需打开桌面级独立窗口）。
 * 返回窗口 label。
 */
export async function openDdnHubMarketplaceWindow(
  options: DdnHubMarketplaceWindowProps = {},
): Promise<string> {
  const baseUrl = getDdnHubBaseUrl();
  // 凭证只能来自 accountBridge（ADR-045）。这里原来调的是无参
  // getDdnHubAuthToken()，而那个回落读的是一个从未被写入的
  // localStorage 键 → 开窗永远不带 token。
  const token = await getDdnHubSessionToken();

  const path = options.path || '/m/marketplace';
  const url = new URL(path, baseUrl);
  if (token) url.searchParams.set('token', token);
  // ponytail: v1.0.27 — Plan 36 — 独立 WebviewWindow 也走 embed 路径，
  // ddn-hub admin handleInstall 检测到 `embed=true` 后会用 clawdao:// 唤起
  // 桌面端，不再走 ddn-hub 后端 API（避免「未登录就跳登录页」）。
  url.searchParams.set('embed', 'true');

  const label = `ddn-hub-marketplace-${Date.now()}`;
  const webview = new WebviewWindow(label, {
    url: url.toString(),
    title: options.windowTitle || '亿检链应用市场',
    width: options.width || 1180,
    height: options.height || 760,
    resizable: true,
    decorations: true,
  });

  webview.once('tauri://created', () => {
    void emit('ddn-hub-marketplace:opened', { label, url: url.toString() });
  });

  return label;
}

/**
 * MarketplaceView — 集成到 ClawDao 主窗口内的 iframe 视图
 *
 * 用于在 App.tsx 主窗口的某个 view 类型下显示 DDN-Hub 市场。
 * 与 openDdnHubMarketplaceWindow 的区别：前者用 iframe 在主窗口内显示，
 * 后者用 Tauri WebviewWindow 创建独立窗口。
 *
 * 默认指向 ddn-hub admin (Umi) 的 /marketplace 公开页（桌面级样式）。
 * - 需要 Taro mobile H5 时显式传 path="/m/marketplace" + baseUrl=getDdnHubBaseUrl()
 */
export const DdnHubMarketplaceView: React.FC<{
  path?: string;
  baseUrl?: string;
  className?: string;
  /**
   * 暴露内部 iframe 句柄（可选，向后兼容）。
   *
   * 「发布到市场」需要**父 → 子**方向把导出的正文 postMessage 进去，
   * 而 React 的 ref 不能穿过本组件的内部 iframe。
   * 此前没有出口，所以父组件只能 querySelector 去猜 DOM —— 那种写法
   * 一旦本组件调整结构就静默失效（发不出 prefill，用户看到空表单）。
   */
  frameRef?: React.RefObject<HTMLIFrameElement>;
  /** iframe 画完第一帧后触发（比 ref 存在更早可用） */
  onFrameLoad?: () => void;
}> = ({ path = '/marketplace', baseUrl, className, frameRef, onFrameLoad }) => {
  const [src, setSrc] = useState<string>('');
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [probeNonce, setProbeNonce] = useState(0);
  const [frameReady, setFrameReady] = useState(false);
  /**
   * ⭐⭐ v1.0.36 / plan 142 —— 客户端身份（ADR-045：凭证只有一处保管）。
   *
   * ⚠️ 原来这里是 `useSelector((s: any) => s.account)` —— 而 **redux store 里
   *   根本没有 `account` 这个 slice**（见 `store/index.ts` 的 reducer 列表）
   *   ⇒ `account` 恒为 `undefined` ⇒ `token` / `daoId` **永远传不进 iframe**
   *   ⇒ webview 永远是匿名访客 ⇒ 任何需要身份的操作都会把用户领到
   *   ddn-hub 自己的登录页（网页会话）⇒ **客户端始终未登录**。
   */
  const { session } = useDdnHubAccountSession();
  /** 内部 iframe 句柄（父 → 子方向要用：推授权材料 / 推客户端身份）。 */
  const innerFrameRef = useRef<HTMLIFrameElement | null>(null);
  /**
   * 尚未被消费的授权材料。
   *
   * ⭐ 去重的理由：`state` 是**单次消费 + 5 分钟 TTL** 的 CSRF 锚点，
   *   同一时刻只允许存在一次待用的登录 ⇒ 再发一份新的会把前一份作废。
   */
  const pendingGrantRef = useRef<ClientAuthGrant | null>(null);

  // ponytail: ddn-hub 不在桌面侧启动，host 不可达时 iframe 空白毫无反馈。
  // 解决：fetch no-cors 探活（4s 超时），不可达 → 空状态 + 重试。
  // no-cors 模式下返回 opaque 即代表网络通；DNS 失败/连接拒绝/证书错误才 reject。
  useEffect(() => {
    const host = baseUrl || getDdnHubAdminBaseUrl();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4000);
    setReachable(null);
    fetch(host, { mode: 'no-cors', signal: ac.signal, cache: 'no-store' })
      .then(() => setReachable(true))
      .catch(() => setReachable(false))
      .finally(() => clearTimeout(timer));
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [baseUrl, probeNonce]);

  useEffect(() => {
    const host = baseUrl || getDdnHubAdminBaseUrl();
    const url = new URL(path, host);
    // ponytail: ddn-hub embed mode — 去掉 header/footer/floating-toolbar
    url.searchParams.set('embed', 'true');
    // ⭐⭐ v1.0.36 / plan 142 —— **URL 里不再带 token / daoId**。
    //
    //   两个理由：
    //   ① **安全**：客户端凭证（`lims_`）不该出现在 URL 里 ——
    //      URL 会进 webview 历史、Referer、截图。
    //   ② **不能重载**：以前 token/daoId 在 URL 上，客户端一换 token
    //      这个 effect 就重跑 ⇒ iframe 整个重载 ⇒ **用户正在看的详情页被冲掉**
    //      （webview 内部的 SPA 路由属于 ddn-hub，父窗口读不到）。
    //
    //   ⇒ 身份改由 postMessage 递送（见下面的 publishClientSession effect）。
    //      ⭐ 但**不能**塞进 iframe 的 src —— iframe 首次加载前发的消息
    //      会落到 about:blank 上、真正的文档装好监听器时已经收不到 ⇒
    //      必须等 `frameReady`（iframe onLoad）之后再发。
    setSrc(url.toString());
  }, [path, baseUrl]);

  // src 变了（切 dao / 换 token）就是一次全新的加载，遮罩要重新盖上，
  // 否则第二次加载期间会露出白屏。
  useEffect(() => {
    setFrameReady(false);
  }, [src]);

  /**
   * ⭐ plan 142 —— **客户端身份 ⇒ webview**。
   *
   * 客户端已经登录时，把它的凭证 + DAO 上下文同步给 webview
   * ⇒ webview 不必再自己登录一遍，也就不会出现
   * 「在 webview 里登录了、客户端却还是未登录」的割裂。
   *
   * 时机：**iframe 画完第一帧之后**（之前发，iframe 还没装好监听器 ⇒ 消息丢失）。
   */
  useEffect(() => {
    if (!frameReady) return;
    const token = session?.authToken?.trim();
    if (!token) return;
    publishClientSession(innerFrameRef.current, {
      token,
      daoId: session?.daoId?.trim() || undefined,
    });
  }, [frameReady, session]);

  /**
   * ⭐ plan 142 —— webview 说「我要登录」⇒ **由客户端发起授权**。
   *
   * 流程（webview ↔ 客户端的一次性握手）：
   *   1. webview 发 `clawdao-client-auth-required`；
   *   2. 客户端生成 `{state, deviceCode, port}` 递回去；
   *   3. webview 用**自己的网页会话**去服务端换一张**客户端专用凭证**，
   *      再把 `deviceCode` 投递到客户端的 loopback；
   *   4. 客户端用 `deviceCode` 换到自己的凭证 ⇒ **客户端登录完成**。
   *
   * ⭐ 浏览器那张会话 JWT **永远不经过桌面端**（plan 141 的不变量）。
   */
  const handleAuthRequired = useCallback(async () => {
    // 同一份授权材料只发一次（重复发新的会把前一份 state 作废）。
    // ⚠️ 但超过 state 的 TTL 就不许再复用 —— 复用过期的 state，回调会被判
    //   「state 不匹配」，用户看到的是一句莫名其妙的「登录回调已过期」。
    const pending = pendingGrantRef.current;
    if (
      pending &&
      Date.now() - pending.createdAt < CLIENT_AUTH_GRANT_REUSE_WINDOW_MS
    ) {
      publishAuthGrant(innerFrameRef.current, pending);
      return;
    }
    try {
      const grant = await createClientAuthGrant();
      if (grant.port <= 0) {
        // Rust 的 loopback 没起来 ⇒ webview 没法把授权材料投递回来。
        showAppToast('客户端登录通道不可用，请在应用市场窗口内登录', 'error');
        return;
      }
      pendingGrantRef.current = grant;
      publishAuthGrant(innerFrameRef.current, grant);
      showAppToast('请在应用市场窗口完成登录，登录后客户端账号会自动同步', 'info');
    } catch (err) {
      showAppToast(
        `客户端登录发起失败：${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }, []);

  // ponytail: v1.0.27 — Plan 36 — iframe postMessage 桥接
  // ddn-hub 的 handleInstall 在 iframe 内通过 window.parent.postMessage 发
  // {type: 'clawdeeplink', url: 'clawdao://...', requestId?: '...'} 给 ClawDao 父窗口，
  // 我们 emit 一个 Tauri event 'marketplace-install' 让 MarketplaceInstallHandler 弹窗。
  // 这条路径完全不走 OS scheme 唤起，绕开 wkwebview 拦截 webview 内 custom protocol 导航。
  //
  // 2026-08-20 — 加 ack 握手：ddn-hub iframe 在 blur 检测失效（postMessage 不触发 blur）
  // 时会 3s 后误报「未检测到 ClawDao 桌面端」。我们在 emit 之后回一个 ack 给 iframe，
  // ddn-hub 收到 ack 就清 timer + 显示「已发送桌面端」成功。
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      // Plan 056 §6.3 风险 21 — reject postMessage from unknown origins.
      // ddn-hub iframe runs in `https://www.limschain.com` (or *.limschain.com in dev).
      // Anything else is a hostile page trying to invoke clawdeeplink.
      //
      // ⭐ plan 142：白名单判定收进 `marketplaceAuthBridge`（单一机制），
      //   并补上了「**当前配置的 admin base URL 的 origin**」——
      //   原来的硬编码只有两个线上域名 ⇒ **dev 模式（localhost:8000）
      //   的 postMessage 全被丢弃** ⇒ ddn-hub 侧只能等 5s 超时。
      if (!isAllowedMarketplaceOrigin(e.origin)) {
        console.warn('[ddn-hub-marketplace] postMessage from unknown origin:', e.origin);
        return;
      }

      // ⭐ plan 142 —— 「webview 要登录」/「授权材料投递结果」两条新协议。
      //   放在 deeplink 分支**之前**：它们和 clawdeeplink 是并列的两种消息，
      //   混在一起会让「先判 type 再判语义」的顺序变成两套。
      if (isAuthRequiredMessage(e.data)) {
        void handleAuthRequired();
        return;
      }
      if (isAuthDeliveredMessage(e.data)) {
        const ok = (e.data as { ok?: unknown }).ok === true;
        const message = (e.data as { message?: unknown }).message;
        pendingGrantRef.current = null;
        showAppToast(
          ok
            ? '已登录，客户端账号已同步'
            : `客户端登录失败${typeof message === 'string' && message ? `：${message}` : ''}`,
          ok ? 'info' : 'error',
        );
        return;
      }

      // ⭐ payload：内联发布的正文（组织模板 / 员工模板）。
      //   deeplink URL 有 2048 长度上限，装不下组织结构，所以正文走同一条消息的第二个字段。
      //   没有它时，app 类照旧工作，非 app 类会在 import 侧明确报「没有正文」。
      const data = e.data as {
        type?: string;
        url?: string;
        requestId?: string;
        payload?: unknown;
      } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'clawdeeplink' || typeof data.url !== 'string') return;
      if (!data.url.startsWith('clawdao:')) return;

      // ⭐ v1.0.33：「数字员工」分类的空态按钮（demo §7「📄 去导出我的员工模板」）
      //   发的是 clawdao://employee-templates —— 这是**导航**语义，不是安装语义。
      //   必须在这里分流：直接 emit 'marketplace-install' 会让
      //   MarketplaceInstallHandler 去解析一个"要安装的应用 URL" ⇒ 语义错位。
      //   复用 App.tsx 既有的 `navigate-to-employees` 事件，不新增协议。
      if (data.url === 'clawdao://employee-templates') {
        window.dispatchEvent(
          new CustomEvent('navigate-to-employees', { detail: { subView: 'templates' } }),
        );
        void emit('marketplace-navigate', { view: 'employees', subView: 'templates' });
        return;
      }

      // 传**对象**而不是裸 URL 字符串：下游 MarketplaceImportHandler 需要 payload。
      // MarketplaceInstallHandler 已兼容两种形态（string | {url,payload}），
      // 所以这里换形状不会打断 app 的安装链路。
      void emit('marketplace-install', [
        { url: data.url, payload: data.payload },
      ]);
      // 回 ack 给 iframe（ddn-hub 等这个 ack 清 timer）
      if (data.requestId && e.source && 'postMessage' in e.source) {
        try {
          (e.source as Window).postMessage(
            { type: 'clawdeeplink-ack', requestId: data.requestId },
            '*',
          );
        } catch (err) {
          console.warn('[ddn-hub-marketplace] ack postMessage failed:', err);
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleAuthRequired]);

  if (reachable === false) {
    const host = baseUrl || getDdnHubAdminBaseUrl();
    return (
      <div
        className={`flex h-full flex-col items-center justify-center gap-3 bg-claude-bg p-8 text-center ${className || ''}`}
      >
        <div className="text-4xl">🌐</div>
        <div className="text-base font-medium text-claude-text">亿检链服务暂时不可达</div>
        <div className="max-w-md text-sm text-claude-textSecondary">
          无法连接 <code className="font-mono text-xs">{host}</code>。<br />
          请检查 ddn-hub 服务是否启动，或在设置中修改 DDN-Hub 地址。
        </div>
        <button
          type="button"
          onClick={() => setProbeNonce((n) => n + 1)}
          className="mt-2 rounded-md bg-claude-accent px-4 py-1.5 text-sm font-medium text-white hover:opacity-90"
        >
          重试
        </button>
      </div>
    );
  }

  const probing = !src || reachable === null;
  const loading = probing || !frameReady;

  return (
    <div className={`relative ${className || 'w-full h-full'}`}>
      {!probing && (
        <iframe
          /**
           * ⭐ plan 142 —— 内部句柄 + 可选的外部句柄**同时**挂上。
           *
           * 内部句柄是「父 → 子」方向（推授权材料 / 推客户端身份）的唯一出口；
           * 外部 `frameRef` 是「发布到市场」导出的既有接口，不能破坏。
           */
          ref={(el: HTMLIFrameElement | null) => {
            innerFrameRef.current = el;
            if (frameRef) {
              (frameRef as { current: HTMLIFrameElement | null }).current = el;
            }
          }}
          src={src}
          title="亿检链应用市场"
          className="w-full h-full border-0"
          onLoad={() => {
            setFrameReady(true);
            onFrameLoad?.();
          }}
          // ponytail: v1.0.27 — Plan 36 — iframe sandbox 给 allow-scripts + allow-same-origin
          // 让 ddn-hub 能 postMessage 给父窗口（跨域 postMessage 是允许的），
          // 父窗口再 emit Tauri event 触发 MarketplaceInstallHandler 弹窗。
          // 早先以为需要 allow-top-navigation 让 location.href 跳 custom scheme，
          // 实测 wkwebview 会静默拦截 webview 内任何 custom protocol 导航 —— 必须 postMessage。
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          // Plan 056 §6.3 风险 20 — drop clipboard-write. clipboard-read
          // still allowed (used by explicit copy buttons); write would
          // let ddn-hub silently paste into the user's clipboard.
          allow="clipboard-read"
          referrerPolicy="no-referrer"
        />
      )}

      {/* 遮罩一直盖到 iframe 自己画出第一帧为止（v1.0.29 fix-03 引入的 UX fix，
          合并时与 Plan 056 security hardening 合并保留）。
          跨域 iframe 的 onLoad 在子文档 load 完时照样会触发，读不到内容不影响。 */}
      {loading && (
        <div
          className="absolute inset-0 flex items-center justify-center bg-claude-bg"
          data-testid="ddn-hub-loading"
        >
          <div className="text-center">
            <div className="animate-spin text-2xl mb-2">⏳</div>
            <p className="text-sm text-claude-textSecondary">
              {probing ? '正在连接应用市场…' : '正在加载应用市场…'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default DdnHubMarketplaceView;
