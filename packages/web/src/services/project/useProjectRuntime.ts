/**
 * useProjectRuntime — 订阅 project_runtime 的运行状态
 *
 * 初始通过 `project_status` 恢复状态（卡片重挂载 / 切换 tab 不丢失），
 * 然后订阅 `project:runtime:state` 事件增量更新。
 * 返回真实 pid / entryUrl（端口探测得出），不再有 Date.now() 假 pid。
 *
 * 2026-09-10 hotfix-5: accept `string | null` so callers can hoist
 * this hook above an early-return (e.g. `CurrentAppTab` returns
 * the empty-state when no app is bound). Without `null` support
 * the caller has to choose between:
 *   (a) calling the hook only when bound — works until the
 *       bound/unbound transition happens, at which point React
 *       sees the hook count change and throws "Rendered more
 *       hooks than during the previous render";
 *   (b) calling the hook before the early-return with a fake
 *       path string — fires a real IPC for a non-existent project.
 * `null` is the only correct answer; we short-circuit every
 * side-effecting effect / callback when the path is null while
 * keeping the hook count stable across renders.
 *
 * ⭐ 2026-12-07（本次）：
 *   1. `start()` **不再 reject** —— 失败（端口被占 / 注入校验 / 目录不存在）
 *      统一写进 `error` 状态并返回 `false`。此前 `project_start` 回 400 时，
 *      调用点 `void runtime.start()` / `await runtime.start()` 都没有 catch
 *      ⇒ 变成 `unhandledrejection`，用户点「启动」**毫无反应**（真机上报）。
 *   2. 启动成功后用 `project_start` 的返回值置状态，并**轮询** `project_status`
 *      直到落定 —— 因为 `project:runtime:state` 事件目前**没有任何一端发射**
 *      （只有这里在监听），不轮询的话 UI 永远停在 stopped。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@/services/tauri';
import {
  RUNTIME_EVENT,
  getProjectRuntimeState,
  startProject,
  stopProject,
  type ProjectRuntimeState,
} from './runtime';

/** 启动后轮询间隔 / 上限（sidecar 的端口监控宽限期是 20s）。 */
const POLL_TICK_MS = 1000;
const POLL_AFTER_START_MS = 25_000;

/** 没有启动脚本时的统一文案（**唯一真值** —— 各 surface 不再各写一份）。 */
export const NO_START_COMMAND_ERROR =
  '启动失败：未检测到启动脚本（缺少 lifecycle.start 或 package.json scripts）';

export interface UseProjectRuntimeResult {
  runState: 'stopped' | 'starting' | 'running' | 'error';
  pid: number | null;
  entryUrl: string | null;
  error: string | null;
  start: () => Promise<boolean>;
  stop: () => Promise<void>;
}

export function useProjectRuntime(projectPath: string | null): UseProjectRuntimeResult {
  const [state, setState] = useState<ProjectRuntimeState | null>(null);
  const mountedRef = useRef(true);
  /** 每次 start / stop 递增 ⇒ 让上一轮轮询自行作废。 */
  const pollTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 挂载时恢复状态（可能在别处/上次挂载时已启动）
  useEffect(() => {
    if (!projectPath) return;
    let cancelled = false;
    getProjectRuntimeState(projectPath).then((s) => {
      if (!cancelled && s && s.state !== 'stopped') setState(s);
    });
    return () => {
      cancelled = true;
    };
  }, [projectPath]);

  // 订阅状态事件
  useEffect(() => {
    if (!projectPath) return;
    const unlisten = listen<ProjectRuntimeState>(RUNTIME_EVENT, (event) => {
      if (event.payload.path === projectPath) {
        setState(event.payload.state === 'stopped' ? null : event.payload);
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [projectPath]);

  /** 启动后轮询到落定（running / error / 进程没了）。 */
  const pollUntilSettled = useCallback(async (path: string, token: number) => {
    const deadline = Date.now() + POLL_AFTER_START_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_TICK_MS));
      if (!mountedRef.current || pollTokenRef.current !== token) return;
      const s = await getProjectRuntimeState(path).catch(() => null);
      if (!mountedRef.current || pollTokenRef.current !== token) return;
      if (!s) {
        setState(null); // 进程已经不在了（起手就挂）
        return;
      }
      setState(s);
      if (s.state !== 'starting') return;
    }
  }, []);

  const start = useCallback(async () => {
    if (!projectPath) return false;
    const token = ++pollTokenRef.current;
    try {
      const dto = await startProject(projectPath);
      if (!mountedRef.current) return false;
      if (!dto) {
        setState({
          path: projectPath,
          state: 'error',
          pid: null,
          port: null,
          entryUrl: null,
          startedAt: null,
          error: NO_START_COMMAND_ERROR,
        });
        return false;
      }
      setState(dto.state === 'stopped' ? null : dto);
      if (dto.state === 'starting') void pollUntilSettled(projectPath, token);
      return true;
    } catch (err) {
      // ⭐ 启动失败必须**看得见**：写进 error 状态，UI 直接展示。
      if (!mountedRef.current) return false;
      setState({
        path: projectPath,
        state: 'error',
        pid: null,
        port: null,
        entryUrl: null,
        startedAt: null,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }, [projectPath, pollUntilSettled]);

  const stop = useCallback(async () => {
    if (!projectPath) return;
    pollTokenRef.current += 1; // 作废在途轮询
    await stopProject(projectPath);
    setState(null);
  }, [projectPath]);

  const runState: UseProjectRuntimeResult['runState'] = !state || !projectPath
    ? 'stopped'
    : state.state === 'error'
      ? 'error'
      : state.state === 'running'
        ? 'running'
        : 'starting';

  return {
    runState,
    pid: state?.pid ?? null,
    entryUrl: state?.entryUrl ?? null,
    error: state?.error ?? null,
    start,
    stop,
  };
}
