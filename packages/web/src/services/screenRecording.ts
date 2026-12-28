/**
 * services/screenRecording.ts —— **屏幕录制（TCC）权限**的唯一入口。
 *
 * ── 为什么需要这一层（2026-11-03 真机事故，plan 088）──────────────────────
 *   用户用 OpenScreen 做短片制作时，提示条反复出现，
 *   **反复授权也不成功、重启客户端多次也没用**。
 *
 *   ⭐ 真机 tccd 取证（原文见 `docs/plans/v1/v1.0.34/088-screen-recording-tcc-signature.md`）：
 *   ```text
 *   Failed to match existing code requirement for subject net.clawdao and service kTCCServiceScreenCapture
 *       identifier "net.clawdao" and anchor apple generic ... OU = ZP974V22XW
 *   Service kTCCServiceScreenCapture does not allow prompting; returning denied.
 *   ```
 *   ① 系统里那条授权记录是 **Developer ID 签名**的构建写的；
 *   ② 用户日常跑的是 **ad-hoc 构建**（`Signature=adhoc` / 无 TeamIdentifier）
 *      ⇒ 代码需求**永远匹配不上**；
 *   ③ macOS 15+ 的屏幕录制**不允许应用主动弹窗** ⇒ `CGRequest…` 是空操作。
 *   ⇒ 光显示「未授权」会把人送进死循环，必须同时暴露**签名状态**。
 *
 * ── 四条命令的分工 ────────────────────────────────────────────────────
 *   · `screen_recording_permission`          —— **探测**，**绝不弹窗**。
 *   · `request_screen_recording`             —— **申请**（老系统上会弹框；
 *                                                macOS 15+ 上必然立刻返回 notGranted）。
 *   · `open_screen_recording_settings`       —— 打开「系统设置 → 隐私与安全性 →
 *                                                屏幕录制」面板。
 *   · `reset_screen_recording_permission`    —— **破坏性**：删掉当前 App 的授权记录
 *                                                （ad-hoc 构建唯一的自救路径）。
 *
 * ⚠️ 浏览器形态下这四条命令是 **native-only**（gateway 返回 503）⇒
 *   本模块一律**安静降级**（返回 null / false），绝不把异常抛给 UI。
 *
 * @module services/screenRecording
 */
import { invoke } from './tauri';

/**
 * - `granted`    —— 已授权，系统不会再询问。
 * - `notGranted` —— 未授权，录屏会被系统拦下。
 * - `unsupported`—— 当前平台没有这个概念（Windows / Linux）。
 */
export type ScreenRecordingStatus = 'granted' | 'notGranted' | 'unsupported';

/** 当前构建的代码签名摘要（决定「靠勾选能不能修好」）。 */
export interface AppSigning {
  /** 是否有真实的签名身份（Developer ID）。 */
  signed: boolean;
  /** 团队 ID；ad-hoc / 未签名时为 null。 */
  teamId: string | null;
  /** 签名 identifier（通常等于 CFBundleIdentifier）。 */
  identifier: string | null;
}

export interface ScreenRecordingPermission {
  status: ScreenRecordingStatus;
  /** 人类可读说明（Rust 侧生成，前端直接展示，避免各处各写一套话术）。 */
  detail: string;
  /**
   * 签名摘要。
   *
   * ⚠️ 旧版本后端不返回它 ⇒ 类型上可选；判断时必须兼容 `undefined`
   *   （**不能**把「不知道」当成「未签名」）。
   */
  signing?: AppSigning;
}

/**
 * 探测屏幕录制权限 —— **绝不弹窗**。
 *
 * @returns 探测结果；命令不可用（浏览器形态 / 旧版本后端）时返回 `null`。
 */
export async function getScreenRecordingPermission(): Promise<ScreenRecordingPermission | null> {
  try {
    return await invoke<ScreenRecordingPermission>('screen_recording_permission');
  } catch {
    return null;
  }
}

/**
 * 申请屏幕录制权限 —— 老系统上会弹系统的授权对话框。
 *
 * ⚠️ **macOS 15+ 上屏幕录制不允许应用主动弹窗**（tccd 直接
 *   `does not allow prompting; returning denied`）⇒ 这里会立刻返回
 *   `notGranted`。调用方**不能**把它当成「用户拒绝了」，
 *   必须把用户引导到「系统设置」。
 *
 * @returns 申请后的状态；命令不可用时返回 `null`。
 */
export async function requestScreenRecordingPermission(): Promise<ScreenRecordingPermission | null> {
  try {
    return await invoke<ScreenRecordingPermission>('request_screen_recording');
  } catch {
    return null;
  }
}

/**
 * 打开 macOS「系统设置 → 隐私与安全性 → 屏幕录制」面板。
 *
 * @returns 是否成功拉起系统设置。
 */
export async function openScreenRecordingSettings(): Promise<boolean> {
  try {
    await invoke<void>('open_screen_recording_settings');
    return true;
  } catch {
    return false;
  }
}

/**
 * **重置**当前 App 的屏幕录制授权记录（`tccutil reset ScreenCapture <bundleId>`）。
 *
 * ⭐ ad-hoc 构建唯一的自救路径：系统里那条记录是别的签名写的，勾选也匹配不上；
 *   删掉后到系统设置里用「+」添加当前 App，会按**当前**签名重新写一条。
 *
 * ⚠️ **破坏性**：会丢掉已有授权（包括本来能用的 Developer ID 记录）⇒
 *   只允许在用户**二次确认**之后调用。
 *
 * @returns 重置后的状态；命令不可用 / 失败时返回 `null`。
 */
export async function resetScreenRecordingPermission(): Promise<ScreenRecordingPermission | null> {
  try {
    return await invoke<ScreenRecordingPermission>('reset_screen_recording_permission');
  } catch {
    return null;
  }
}

/** 权限是否处于「未授权」状态 —— 通知条只在这种时候出现。 */
export function needsScreenRecordingPermission(
  permission: ScreenRecordingPermission | null,
): boolean {
  return permission?.status === 'notGranted';
}

/**
 * 当前构建是否**不可能**靠「去系统设置勾选」修好（ad-hoc / 无 TeamIdentifier）。
 *
 * ⭐ `signing` 缺失时返回 false —— 「不知道」不等于「未签名」，
 *   不能因为旧后端不返回该字段就给用户看一段错误的诊断。
 */
export function isUnsignedBuild(permission: ScreenRecordingPermission | null): boolean {
  return permission?.signing !== undefined && !permission.signing.signed;
}
