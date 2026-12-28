/**
 * services/computerUseCapabilities.ts —— 桌面操控能力探测（plan 197 §24）
 *
 * 两个宿主（老板页 `ceo-chat.tsx` / 员工会话 `SessionPanel`）共用这一处：
 * 点「＋更多 › 电脑操控」开开关时，向 Tauri 侧 `computer_use_capabilities`
 * 问一次真实状态（平台 / 屏幕录制 TCC / 辅助功能 TCC），把**人话原因**
 * 回填到菜单副标题与可见提示，而不是开了开关却什么都不工作、用户猜不到为什么。
 *
 * ⚠️ 只探测、不申请权限：TCC 弹窗必须由用户在系统设置里显式授权。
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauriMode } from './tauri';

export interface ComputerUseCapabilities {
  platform: string;
  supported: boolean;
  screenRecording: boolean;
  accessibility: boolean;
  detail: string;
}

/** 取人类可读的阻塞原因；`null` = 可以工作。 */
export function computerUseBlockReason(caps: ComputerUseCapabilities | null): string | null {
  if (!caps) return '无法探测桌面权限';
  if (!caps.supported) return caps.detail || '当前平台暂不支持电脑操控';
  const missing: string[] = [];
  if (!caps.screenRecording) missing.push('屏幕录制');
  if (!caps.accessibility) missing.push('辅助功能');
  if (missing.length > 0) {
    return `缺少 ${missing.join(' / ')} 权限（系统设置 › 隐私与安全性），${caps.detail || '授权后可用'}`;
  }
  return null;
}

/** 探测桌面端能力；非 Tauri 环境或命令失败时返回 `null`（不抛错）。 */
export async function probeComputerUseCapabilities(): Promise<ComputerUseCapabilities | null> {
  if (!isTauriMode() || !window.__TAURI_INTERNALS__) return null;
  try {
    return await invoke<ComputerUseCapabilities>('computer_use_capabilities');
  } catch {
    return null;
  }
}
