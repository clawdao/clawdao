/**
 * MarketplaceInstallHandler — 全局监听 clawdao:// deep link
 *
 * v1.0.27 — Plan 36: ddn-hub 应用市场 WebView 内点「安装」按钮
 * → 浏览器跳 `clawdao://marketplace/install?uuid=...&name=...&url=...&priceType=...`
 * → Tauri 2 deep-link plugin 接收 → Rust emit 'deep-link://new-url' →
 *   本组件 handle → 拆出 PendingInstall → 委派给当前组织的某个员工
 *
 * 2026-08-20 — Plan 36 follow-up, 第三次迭代：
 * 弃用「创建会话 + @pi agent」模式，改为「CEO 委派员工」模式：
 * 1. 在 taskQueue 里 enqueueTask(content=系统任务)，
 *    assignerId='user' (CEO), assigneeId=当前 active 员工（或 org 第一个员工）
 * 2. taskQueueMiddleware 自动 processNextTask → 员工 (绑定 LLM) 执行
 * 3. 任务进入状态机 pending → running → done/failed，全程在 任务中心 可视
 * 4. emit Tauri event 'marketplace-install-task' 让 App.tsx 切到 taskCenter view
 * 5. 任务成功后 taskQueue.slice 自动把安装目录注册进「应用」列表
 *    （registerMarketplaceProject，等价于手动「导入 → 使用现有文件夹」）
 *
 * 2026-08-21 — 免费应用点「安装」后先弹确认框（名称 / 来源 / 安装路径可改 /
 * token 消耗提示），用户确认后才派发任务；取消不标记已处理，允许再次点击。
 *
 * 2026-08-22 — 确认弹窗 + 任务派发抽取为共享模块（services/appInstallTask.ts +
 * InstallConfirmDialog），与应用页「从 URL 导入」共用同一套 CEO 委派安装链路。
 *
 * 复用 `taskQueue` slice + `enqueueTask` thunk + 员工 → LLM 链路，
 * 不创建新角色 / 新 bizType / 新 skill。
 *
 * 付费/积分：跳 ddn-hub 完成支付，失败时建一个 task 给 fallback 员工做记录。
 */

import React, { useEffect, useRef, useState } from 'react';
import { listen, emit, type UnlistenFn } from '@/services/tauri';
import { getCurrent as getCurrentDeepLink } from '@tauri-apps/plugin-deep-link';
import { safeUnlisten, safeUnlistenAll } from '../../services/tauriUnlisten';
import { useDispatch } from 'react-redux';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import type { AppDispatch } from '../../store';
import { enqueueTask } from '../../store/slices/taskQueue.slice';
import { getDefaultProjectsDir } from '../../apps/project/services/projectDiscovery';
import { getDdnHubBaseUrl } from '../../services/ddnHubConfig';
import InstallConfirmDialog from './InstallConfirmDialog';
import {
  isMarketplaceAssetType,
  type MarketplaceAssetType,
} from '../../services/marketplace/marketplaceTransfer';
import {
  PRICE_LABEL,
  dispatchCeoInstallTask,
  joinInstallPath,
  pickAssigneeId,
  pickInstallParentDir,
  sanitizeDirName,
} from '../../services/appInstallTask';
import { approveInstall } from '../../services/marketplace/installApproval';
import { loadInstallSourceInfo } from '../../services/marketplace/installSource';

interface PendingInstall {
  uuid: string;
  name: string;
  url: string;
  priceType: 'free' | 'points' | 'paid';
  token: string;
  /**
   * ⭐ 资产类型。本组件**只负责 app**（下载 + 注册为应用）；
   * 其余 5 类由 MarketplaceImportHandler 接管 —— 因为它们的落地物
   * 根本不是目录（提示词是一段文本、组织模板是一批员工 + 一张协作图）。
   */
  type: MarketplaceAssetType;
}

/** 安装确认弹窗的状态：点「安装」后、真正派发任务前展示 */
interface InstallConfirmState {
  /** 原始 deep-link URL（用于去重：弹窗开着时重复点击不再触发） */
  raw: string;
  parsed: PendingInstall;
  targetDir: string;
  /** 可手动下载的源码包直链（Rust 推导；拿不到就是空数组） */
  downloadUrls: string[];
}

const MarketplaceInstallHandler: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  // 去重：同一 URL 不要弹两次（macOS 启动 + onOpenUrl 双触发常见）。
  // 注意：只有用户「确认安装」后才加入——取消时不标记，允许再次点击重新弹出。
  const processedRef = useRef<Set<string>>(new Set());
  const [confirmState, setConfirmState] = useState<InstallConfirmState | null>(null);
  const [dispatching, setDispatching] = useState(false);

  // 解析 clawdao:// URL → PendingInstall
  const parseUrl = (raw: string): PendingInstall | null => {
    try {
      // Plan 056 §6.3 风险 22 — reject oversize deep links + format
      // every field through a regex allowlist. Anything that looks
      // weird (newlines, control chars, percent-encoding tricks)
      // is refused outright.
      if (typeof raw !== 'string' || raw.length > 2048) return null;
      if (/[\r\n\t\0]/.test(raw)) return null;

      const url = new URL(raw);
      if (url.protocol !== 'clawdao:') return null;
      // clawdao://marketplace/install?uuid=...&name=...&url=...&priceType=...
      const host = url.hostname; // 'marketplace'
      const path = url.pathname.replace(/^\/+/, ''); // 'install'
      if (host !== 'marketplace' || path !== 'install') return null;
      const params = url.searchParams;
      const uuid = params.get('uuid') || '';
      const url2 = params.get('url') || '';
      // UUID: 32 hex chars (with optional dashes). URL: http(s) only.
      if (!/^[a-zA-Z0-9-]{8,64}$/.test(uuid)) return null;
      if (!/^https?:\/\//.test(url2)) return null;
      if (url2.length > 1024) return null;
      const priceType = (params.get('priceType') || 'free') as PendingInstall['priceType'];
      const token = params.get('token') || '';
      if (token.length > 512) return null;
      // ⭐ 资产类型（2026-10-12 / plan 069）。
      //   之前这条 deeplink **没有 type**，于是 6 类资产共用一条「下载目录 +
      //   注册为应用」的落地路径 —— 装提示词会真的去下载一个目录。
      //   不认识的值必须拒掉，绝不能默默当 app。
      const rawType = params.get('type');
      if (rawType && !isMarketplaceAssetType(rawType)) return null;
      return {
        uuid,
        name: (params.get('name') || '应用').slice(0, 80),
        url: url2,
        priceType: ['free', 'points', 'paid'].includes(priceType) ? priceType : 'free',
        token,
        // 没有 type 参数 = 老版本市场生成的链接，向后兼容按 app 处理
        type: (rawType || 'app') as MarketplaceAssetType,
      };
    } catch {
      return null;
    }
  };

  // 付费 / 积分应用 → 跳 ddn-hub 完成支付
  const dispatchPaidInstall = async (parsed: PendingInstall) => {
    const baseUrl = getDdnHubBaseUrl();
    const target = `${baseUrl}/m/marketplace/asset/${parsed.uuid}${
      parsed.token ? `?token=${encodeURIComponent(parsed.token)}` : ''
    }`;
    try {
      await openExternal(target);
    } catch (err) {
      console.error('[marketplace-install] openExternal failed:', err);
      // 失败回退：派一个通知任务（让员工 / 用户在任务中心看到支付链接）
      try {
        const assigneeId = pickAssigneeId();
        await dispatch(
          enqueueTask({
            content: `【系统通知】付费应用「${parsed.name}」需要先在 DDN-Hub 完成支付。请手动打开：${target}`,
            assignerId: 'user',
            assigneeId,
            priority: 'normal',
            dependsOn: [],
            source: 'direct',
            delegationChain: [assigneeId],
            taskType: 'generic',
          }),
        );
        await emit('marketplace-install-task', {});
      } catch (innerErr) {
        console.error('[marketplace-install] paid fallback enqueue failed:', innerErr);
      }
    }
  };

  // 免费应用：点「安装」后先弹确认框（名称 / 来源 / 安装路径 / token 提示），
  // 用户确认后才真正派发任务——避免误点 / 反复点击装一堆不需要的应用。
  const prepareFreeInstall = async (parsed: PendingInstall, raw: string) => {
    try {
      const dir = await getDefaultProjectsDir();
      // ⚠️ 必须用 joinInstallPath（跨平台分隔符）——
      //    硬拼 `/` 会在 Windows 上得到 `...\projects/亿检链智能体`（混分隔符）。
      const targetDir = await joinInstallPath(dir, sanitizeDirName(parsed.name, parsed.uuid));
      setDispatching(false);
      // ⚠️ 先弹窗、再补下载链接：查直链要问托管方 API（最多 3s），
      //    不能让用户对着空白屏幕干等。查询失败也不影响弹窗（只少几个链接）。
      setConfirmState({ raw, parsed, targetDir, downloadUrls: [] });
      void loadInstallSourceInfo(parsed.url).then((info) => {
        setConfirmState((cur) =>
          cur && cur.raw === raw ? { ...cur, downloadUrls: info.downloadUrls } : cur,
        );
      });
    } catch (err) {
      console.error('[marketplace-install] prepareFreeInstall failed:', err);
    }
  };

  // 确认弹窗「更改…」：选一个父目录，目标路径 = 父目录/应用名
  const handleChangeDir = async () => {
    if (!confirmState) return;
    const next = await pickInstallParentDir(confirmState.parsed.name, confirmState.parsed.uuid);
    if (next) setConfirmState({ ...confirmState, targetDir: next });
  };

  // 确认弹窗「确认安装」→ CEO 委派员工（共享派发链路）
  const handleConfirmInstall = async () => {
    if (!confirmState || dispatching) return;
    const { raw, parsed, targetDir } = confirmState;
    setDispatching(true);
    // 确认后才标记已处理：防止同一次安装被双触发；取消则不标记，允许重试
    processedRef.current.add(raw);
    try {
      // ⭐ 先登记「用户批准过的这次安装」——
      //   AI 员工稍后调 `install_app` 时，桌面桥接会拿 (url, targetDir) 来比对，
      //   对不上就拒绝（防止 LLM 自己挑 URL / 自己挑目录）。
      approveInstall(parsed.url, targetDir);
      await dispatchCeoInstallTask(dispatch, {
        name: parsed.name,
        url: parsed.url,
        targetDir,
        priceType: parsed.priceType,
        uuid: parsed.uuid,
        origin: 'marketplace',
      });
    } finally {
      setDispatching(false);
      setConfirmState(null);
    }
  };

  // 调度入口：去重 + 解析 + 委派
  const handleUrl = (raw: string) => {
    if (processedRef.current.has(raw)) return;
    // 同一 URL 的确认弹窗已打开：忽略重复点击
    if (confirmState?.raw === raw) return;
    const parsed = parseUrl(raw);
    if (!parsed) return;
    // ⭐ 非 app 一律**不碰**。
    //   这不是「顺手支持一下」的地方：提示词/员工/组织模板的落地物不是目录，
    //   走完这段会真的去下载一个目录并注册成应用 —— 那正是线上在发生的错误。
    //   它们由 MarketplaceImportHandler 接管；这里放行等于把 bug 留着。
    if (parsed.type !== 'app') return;
    if (parsed.priceType === 'paid' || parsed.priceType === 'points') {
      // 付费/积分：跳 ddn-hub 支付页本身就是确认环节，不再弹窗
      processedRef.current.add(raw);
      void dispatchPaidInstall(parsed);
    } else {
      void prepareFreeInstall(parsed, raw);
    }
  };

  useEffect(() => {
    // ponytail: race fix — `listen()` is async; if the component unmounts
    // between the call and the `.then()` that pushes the unlisten into
    // the cleanup array, the listener registers AFTER cleanup and leaks
    // on the Rust side. `cancelled` guards both pushes; on unmount we
    // also call any unlisten that already landed (defence in depth).
    let cancelled = false;
    const unlistenFns: UnlistenFn[] = [];

    // 1. 启动时：补一次（macOS 启动通过 custom URL 唤起，可能 listener 还没注册）
    getCurrentDeepLink()
      .then((urls: string[] | null) => {
        if (cancelled || !urls) return;
        urls.forEach((u: string) => handleUrl(u));
      })
      .catch((e: unknown) => console.warn('[deep-link] getCurrent failed:', e));

    // 2. 运行时：监听 Rust emit 的 'deep-link://new-url'（OS scheme 唤起链）
    listen<string[]>('deep-link://new-url', (event) => {
      const urls = event.payload || [];
      urls.forEach((u: string) => handleUrl(u));
    })
      .then((u: UnlistenFn) => {
        if (cancelled) {
          safeUnlisten(u);
          return;
        }
        unlistenFns.push(u);
      })
      .catch((e: unknown) => console.error('[deep-link] listen failed:', e));

    // 3. ponytail: v1.0.27 — Plan 36 — 监听 ddn-hub iframe postMessage 桥接事件。
    // DdnHubMarketplaceView 在 ClawDao 父窗口收到 iframe 的 clawdeeplink postMessage 后
    // emit 'marketplace-install' 给我们。这条路径完全不走 OS scheme 唤起，
    // 绕开 wkwebview 拦截 webview 内 custom protocol 导航的限制。
    // ⚠️ payload 形态有两种，**两种都要认**：
    //   · 裸字符串 `{url}` —— 旧版 ddn-hub 发的，也是 OS deeplink 的形态
    //   · 对象 `{url, payload}` —— 2026-10-12 起，桥接要顺带把内联正文带过来
    //     （见 ddn-hub-marketplace.tsx 的 emit）
    // 只认其中一种的后果很隐蔽：桥接改成对象后，这里把对象喂给 parseUrl，
    // `typeof raw !== 'string'` 直接返回 null ⇒ **应用安装静默失效**，
    // 而所有日志都是绿的。所以这里对两种形态都做归一化。
    listen<Array<string | { url: string; payload?: unknown }>>(
      'marketplace-install',
      (event) => {
        const items = event.payload || [];
        for (const item of items) {
          handleUrl(typeof item === 'string' ? item : item?.url);
        }
      },
    )
      .then((u: UnlistenFn) => {
        if (cancelled) {
          safeUnlisten(u);
          return;
        }
        unlistenFns.push(u);
      })
      .catch((e: unknown) => console.error('[marketplace-install] listen failed:', e));

    return () => {
      cancelled = true;
      safeUnlistenAll(unlistenFns);
    };
  }, []);

  // 无确认需求时只负责监听 + 委派；有待确认安装时渲染确认弹窗
  if (!confirmState) return null;

  return (
    <InstallConfirmDialog
      title="确认安装应用"
      name={confirmState.parsed.name}
      sourceUrl={confirmState.parsed.url}
      priceLabel={PRICE_LABEL[confirmState.parsed.priceType]}
      targetDir={confirmState.targetDir}
      downloadUrls={confirmState.downloadUrls}
      dispatching={dispatching}
      onChangeDir={handleChangeDir}
      onConfirm={handleConfirmInstall}
      onCancel={() => setConfirmState(null)}
    />
  );
};

export default MarketplaceInstallHandler;

// 旧版 PendingInstall 类型保留供外部 import
export type { PendingInstall };
