/**
 * services/session-engine/singleton.ts — v1.0.26
 *
 * ThreadManager 全局单例。
 * 在 AppEvents 或 app 启动时初始化，供多个组件共享。
 */

import { ThreadManager } from './manager';

let _instance: ThreadManager | null = null;

export function getThreadManager(): ThreadManager {
  if (!_instance) {
    _instance = new ThreadManager(4);
  }
  return _instance;
}

export function resetThreadManager(): void {
  if (_instance) {
    _instance.clear();
    _instance = null;
  }
}
