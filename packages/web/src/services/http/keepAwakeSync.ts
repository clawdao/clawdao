/**
 * keepAwakeSync.ts —— v1.0.39 / plan 189：「任务运行时防止系统休眠」开关的同步通道。
 *
 * ## 为什么需要它
 *
 * 真机取证（2026-12-13）：一个实际只需约 6 分钟的定时任务，因为机器中途休眠，
 * 墙上时钟走了 5 小时 45 分。真正需要「保持唤醒」的是 **sidecar**（回合、派工、
 * 定时任务都在它那边跑），而开关保存在**渲染层**的设置里 ⇒ 必须有一条通道把
 * 用户的选择送过去。
 *
 * ## 行为
 *
 * - 应用启动时同步一次；之后只要设置变化就再同步（订阅 redux store）。
 * - 同步失败**不阻塞界面**，只记一条 warn；下次设置变化或重启时会重新同步。
 * - 默认**关闭**：是否阻止休眠由用户决定。
 */
import type { Store } from '@reduxjs/toolkit';

import { postSidecarJson } from './sidecarPost';

/** sidecar 侧接收该开关的端点。 */
export const KEEP_AWAKE_ENDPOINT = '/api/runtime/keep-awake';

/** 从设置里读出开关（旧数据没有这个字段 ⇒ 关闭）。 */
export function readKeepAwakeSetting(settings: { taskExecution?: { preventSleep?: boolean } } | undefined | null): boolean {
  return settings?.taskExecution?.preventSleep === true;
}

/**
 * 把开关同步给 sidecar。
 * @returns 是否同步成功（失败不抛，只返回 false）。
 */
export async function syncKeepAwakeToSidecar(enabled: boolean): Promise<boolean> {
  try {
    const res = await postSidecarJson(KEEP_AWAKE_ENDPOINT, { enabled });
    if (!res.ok) {
      console.warn('[keepAwake] 同步失败（sidecar 可能仍在按旧设置运行）:', res);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[keepAwake] 同步异常:', err);
    return false;
  }
}

/**
 * 订阅设置变化并持续同步（幂等：重复调用只会保留一个订阅）。
 * @returns 取消订阅函数（测试用）。
 */
export function startKeepAwakeSync(store: Store): () => void {
  let last = readKeepAwakeSetting(store.getState()?.settings?.settings);
  void syncKeepAwakeToSidecar(last);
  return store.subscribe(() => {
    const next = readKeepAwakeSetting(store.getState()?.settings?.settings);
    if (next === last) return;
    last = next;
    void syncKeepAwakeToSidecar(next);
  });
}
