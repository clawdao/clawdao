/**
 * Project Runtime — 应用 Project 进程生命周期的 IPC 薄封装
 *
 * 进程管理（spawn / kill / 真实 pid / 监听端口探测 / 状态事件）全部在
 * Rust 侧 `src-tauri/src/project_runtime.rs`；本模块只做：
 *   - 调用 projectInspector 解析启动命令与声明端口
 *   - invoke project_start / project_stop / project_status
 *   - 事件订阅辅助（RUNTIME_EVENT）
 *
 * 前端不再直接 spawn 进程，也不再用 Date.now() 假 pid / 卡片本地状态。
 */

import { invoke } from '@/services/tauri';
import { inspectProject } from './projectInspector';

/** Rust `project:runtime:state` 事件名 */
export const RUNTIME_EVENT = 'project:runtime:state';

/** 与 Rust ProjectStateDto 对齐（serde camelCase） */
export interface ProjectRuntimeState {
  path: string;
  /** starting | running | stopped | error */
  state: 'starting' | 'running' | 'stopped' | 'error';
  pid: number | null;
  port: number | null;
  entryUrl: string | null;
  startedAt: string | null;
  error: string | null;
}

/**
 * 启动 Project。自动解析启动命令：
 *   1. manifest `protocol.lifecycle.start`
 *   2. projectInspector 文件探测（scripts/start-all、package.json scripts…）
 *
 * @returns 进程状态 DTO（`project_start` 的返回值）；**`null` = 未检测到任何启动方式**
 * @throws 启动失败（端口被占 / 注入校验 / 目录不存在…）—— 调用方负责展示，
 *         `useProjectRuntime.start()` 已经统一接住并写进 `error`。
 */
export async function startProject(projectPath: string): Promise<ProjectRuntimeState | null> {
  const caps = await inspectProject(projectPath);
  if (!caps.startCommand) {
    console.warn(`[runtime] no start command for ${projectPath} (lifecycle=${caps.lifecycle})`);
    return null;
  }
  return invoke<ProjectRuntimeState>('project_start', {
    projectPath,
    command: caps.startCommand,
    declaredPort: caps.http?.port ?? null,
    declaredPorts: caps.declaredPorts,
  });
}

/** 停止 Project（整树 kill）。未运行时为幂等成功。 */
export async function stopProject(projectPath: string): Promise<boolean> {
  try {
    await invoke<ProjectRuntimeState>('project_stop', { projectPath });
    return true;
  } catch (err) {
    console.warn(`[runtime] stop failed for ${projectPath}:`, err);
    return false;
  }
}

/** 重启 Project。 */
export async function restartProject(projectPath: string): Promise<ProjectRuntimeState | null> {
  await stopProject(projectPath);
  // 等待端口释放
  await new Promise((r) => setTimeout(r, 1000));
  return startProject(projectPath);
}

/** 查询 Rust 侧的运行状态（卡片重挂载时恢复状态用）。未运行返回 null。 */
export async function getProjectRuntimeState(
  projectPath: string,
): Promise<ProjectRuntimeState | null> {
  try {
    return await invoke<ProjectRuntimeState | null>('project_status', { projectPath });
  } catch (err) {
    console.warn(`[runtime] status failed for ${projectPath}:`, err);
    return null;
  }
}

/** 列出所有运行中项目的路径。 */
export async function listRunningProjects(): Promise<string[]> {
  try {
    const list = await invoke<ProjectRuntimeState[]>('project_list_running');
    return list.map((s) => s.path);
  } catch (err) {
    console.warn('[runtime] list_running failed:', err);
    return [];
  }
}

/** 停止所有运行中的 Project（应用退出时调用；关窗时 Rust 侧也会 kill_all 兜底）。 */
export async function stopAllProjects(): Promise<void> {
  const paths = await listRunningProjects();
  await Promise.allSettled(paths.map((p) => stopProject(p)));
}

/**
 * 兼容旧签名（ProjectDetail 轮询用）：{ running, healthy, uptime, version }。
 * healthy 以「探测到监听端口」为准（Rust 已做 TCP 探活）。
 */
export async function getProjectStatus(projectPath: string): Promise<{
  running: boolean;
  healthy: boolean;
  uptime?: number;
  version?: string;
}> {
  const state = await getProjectRuntimeState(projectPath);
  if (!state || state.state === 'stopped' || state.state === 'error') {
    return { running: false, healthy: false };
  }
  const uptime = state.startedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(state.startedAt).getTime()) / 1000))
    : undefined;
  return {
    running: state.state === 'running' || state.state === 'starting',
    healthy: state.port !== null,
    uptime,
  };
}
