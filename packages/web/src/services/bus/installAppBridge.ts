/**
 * installAppBridge.ts — 桌面对 `install-app-request` 的应答
 *
 * v1.0.33 / fix-09（Windows 兼容）+ v1.0.33 / fix-46（AI 自主安装）
 *
 * 与 `createEmployeeBridge.ts` 同构的 bus 往返，但**多一道授权闸门**：
 *   1. **Receive**：sidecar 在 ws bus 上发 `install-app-request`
 *   2. **Authorize**：这次安装是**用户批准过**的那一次吗？
 *      —— 批准过（应用市场 / 应用页 / 刚才在聊天里点过确认）⇒ 直接执行；
 *      —— 没批准过 ⇒ 说明是 **AI 自己发起的** ⇒ 走
 *         ① **路径策略**（必须落在 ClawDao 的受管目录内）
 *         ② **一次用户确认**（复用 `ApprovalDialog`，与 `bash`/`write` 同一套）
 *   3. **Execute**：调 Tauri `install_remote_app`（有 Git 走 clone，没 Git 走下载源码包）
 *   4. **Answer**：把结果 POST 回 sidecar `/api/desktop-command/result`
 *
 * ⚠️ 为什么授权闸门在桌面侧而不是 sidecar 侧：
 *   sidecar 拿不到「用户点过确认」这个事实，只有桌面端知道
 *   （确认弹窗就在桌面端）。所以授权只能由桌面端裁决。
 *
 * ⭐⭐ v1.0.33 / fix-46 —— **「用户批准过」不再等于「走过应用市场」**：
 *   旧实现里那张登记表**只有**市场 / 应用页会写 ⇒ 聊天里让 AI 装东西**必然被拒**
 *   （2026-10-30 用户实测：CEO 说「系统要求必须在应用市场确认」）。
 *   ⇒ 现在这张登记表有**第三个写入口**：**聊天里的这一次确认**
 *   ⇒ 登记表仍是**唯一真相源**（`installApproval.ts`），只是它的入口变多了。
 *
 * @module services/bus/installAppBridge
 */

import { invoke } from '../tauri';
// ⭐⭐ v1.0.34 / plan 082 W3 —— 回填走 **`postSidecarJson`**（独立连接池）。
//
// ⚠️ 以前这里是 `fetchWithAuth(path)` —— 走**渲染进程**的连接池，
//   而那个池与 SSE 长连接**共用**（每主机 6 条上限）⇒ 被占满时
//   回填请求**排队等一个永远不来的 socket** ⇒ 用户点了「确认」，
//   sidecar 那边等 **5 分钟**才报「桌面端 300000ms 内未响应」。
// ⇒ `postSidecarJson` 走**原生 IPC**（Rust 自己的连接池）⇒ SSE 挤不到它。
//
// ⚠️ 判定逻辑**不许顺手改**（404 仍然要当「幂等忽略」）。
import { postSidecarJson } from '../http/sidecarPost';
import { approveInstall, findApprovedInstall } from '../marketplace/installApproval';
import {
  checkInstallTarget,
  describeRoots,
  managedInstallRoots,
} from '../marketplace/installTargetPolicy';
import { requestInstallApproval } from '../security/requestInstallApproval';

export interface InstallAppRequestEvent {
  callId: string;
  /** 源码地址 */
  url: string;
  /** 目标目录 */
  targetDir: string;
  /**
   * ⭐ v1.0.33 / fix-46 —— 本会话是否「始终授权」（🔓）。
   *
   * 由**侧写**带上来（它持有那个状态，且与 `bash`/`write` 的审批门同源）
   * ⇒ 桌面端不必跨「FE session id ↔ 侧写 sessionKey」做映射。
   */
  alwaysApprove?: boolean;
  /**
   * ⭐ v1.0.34 / plan 085 W3 —— sidecar 愿意等这次安装多久（毫秒）。
   * 确认弹窗的自毁时长直接用它 ⇒ 两端同源。
   */
  timeoutMs?: number;
}

/** Rust `install_remote_app` 的返回形状（camelCase）。 */
interface InstallRemoteAppResult {
  ok: boolean;
  path?: string;
  method?: string;
  errorCode?: string;
  errorMessage?: string;
  manualDownloadUrl?: string;
  hasGit?: boolean;
  isGitRepo?: boolean;
  files?: string[];
}

/** 把结果回填给 sidecar。失败只记日志 —— 回填失败时 sidecar 会超时，那是它自己的错误路径。 */
async function submitResult(
  callId: string,
  result: {
    ok: boolean;
    error?: string;
    path?: string;
    method?: string;
    errorCode?: string;
    manualDownloadUrl?: string;
  },
): Promise<void> {
  try {
    const res = await postSidecarJson('/api/desktop-command/result', { callId, result });
    if (!res.ok) {
      console.warn(
        `[installAppBridge] 回填失败 HTTP ${res.status}（callId=${callId}）`,
      );
    }
  } catch (err) {
    console.warn('[installAppBridge] 回填请求异常:', err);
  }
}

/**
 * 处理一次安装请求：授权 → 执行 → 回填。
 *
 * 导出以便 `handleInstallAppRequestEvent` 之外直接调用（单测）。
 */
export async function handleInstallAppRequest(evt: InstallAppRequestEvent): Promise<void> {
  try {
    // ── 授权闸门 ────────────────────────────────────────────────────
    //
    // ⭐ v1.0.33 / fix-46 —— 三种来源，一个登记表：
    //   ① 已批准（应用市场 / 应用页）⇒ 直接执行；
    //   ② AI 自发 + 🔓 始终授权 ⇒ 自动批准（与 bash/write 的语义一致）；
    //   ③ AI 自发 ⇒ **路径策略 + 一次用户确认**。
    const preApproved = findApprovedInstall(evt.url, evt.targetDir);
    let targetDir = evt.targetDir;

    if (!preApproved) {
      // ③ AI 自发 ⇒ 先过路径策略（越界 ⇒ 直接拒，**连弹窗都不给**：
      //    弹窗里点「允许」也不该放行「写到受管目录之外」）。
      const roots = await managedInstallRoots();
      const verdict = await checkInstallTarget(evt.targetDir, roots);
      if (!verdict.allowed) {
        await submitResult(evt.callId, {
          ok: false,
          error:
            `${verdict.reason ?? '目标目录不被允许。'}\n` +
            `可用目录：\n${describeRoots(roots)}\n` +
            '请改用上面的目录后重试。',
          errorCode: 'TARGET_NOT_ALLOWED',
        });
        return;
      }
      targetDir = verdict.resolvedPath;

      // ② 🔓 始终授权 ⇒ 免弹窗（与 bash/write/edit 同一套语义）。
      if (evt.alwaysApprove !== true) {
        const decision = await requestInstallApproval({
          url: evt.url,
          targetDir,
          // ⭐ v1.0.34 / plan 085 W3 —— 弹窗自毁时长由 sidecar 下发。
          timeoutMs: evt.timeoutMs,
        });
        if (!decision.approved) {
          await submitResult(evt.callId, {
            ok: false,
            error:
              '用户没有批准这次安装。' +
              '请告诉用户「需要在弹出的确认框里点『本次允许』」，' +
              '**不要重复调用** install_app。',
            errorCode: 'NOT_APPROVED',
          });
          return;
        }
      }

      // 登记进**唯一真相源** ⇒ 后续同一 (url, 目录) 直接放行。
      approveInstall(evt.url, targetDir);
    } else {
      // ⚠️ 用**登记时**的目标目录，而不是 LLM 传过来的那串 ——
      //   LLM 可能把路径写法改了（斜杠方向、多余空格…），
      //   落地目录必须与用户点确认时看到的完全一致。
      targetDir = preApproved.targetDir;
    }

    // ── 执行（Rust 原生：有 Git 走 clone，没 Git 下载源码包）──
    const res = await invoke<InstallRemoteAppResult>('install_remote_app', {
      args: { url: evt.url, targetDir },
    });

    if (!res?.ok) {
      const detail = res?.errorMessage || '未知错误';
      const manual = res?.manualDownloadUrl
        ? `\n用户可以手动下载：${res.manualDownloadUrl}`
        : '';
      await submitResult(evt.callId, {
        ok: false,
        error: `${detail}${manual}`,
        errorCode: res?.errorCode,
        manualDownloadUrl: res?.manualDownloadUrl,
      });
      return;
    }

    await submitResult(evt.callId, {
      ok: true,
      path: res.path ?? targetDir,
      method: res.method,
      errorCode: undefined,
    });
  } catch (err) {
    await submitResult(evt.callId, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 事件分发入口（供 `adapters/agent-server.ts` 的 bus 订阅调用）。
 *
 * ⭐ 校验失败**静默丢弃**并留下 warn：bus 的每一帧都可能是 SSE 重放的，
 *   重复投递由这里的 `handledCallIds` 幂等吸收（同 create-employee 的处理）。
 */
const handledCallIds = new Set<string>();

export function handleInstallAppRequestEvent(payload: unknown): void {
  const evt = payload as InstallAppRequestEvent | undefined;
  if (!evt || typeof evt !== 'object' || !evt.callId || !evt.url || !evt.targetDir) {
    console.warn('[installAppBridge] 收到不合法载荷，已丢弃');
    return;
  }
  if (handledCallIds.has(evt.callId)) return;
  handledCallIds.add(evt.callId);
  if (handledCallIds.size > 200) {
    const first = handledCallIds.values().next().value;
    if (first) handledCallIds.delete(first);
  }
  void handleInstallAppRequest(evt);
}
