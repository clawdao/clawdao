/**
 * 连接（端口 / 进程）监控 —— 类型定义
 *
 * 与 Rust `src-tauri/src/endpoints/` 的序列化结构一一对应
 * （`#[serde(rename_all = "camelCase")]`）。
 */

export type EndpointState = 'running' | 'starting' | 'stopped' | 'conflict';

/** 端点种类：服务 / 子应用 / 本地模型 / 智能体 / 其它进程 */
export type EndpointKind = 'service' | 'project' | 'model' | 'agent' | 'process';

export interface EndpointStatus {
  /** 稳定标识：`service:agent-server` / `project:<path>` / `registry:<name>` */
  id: string;
  label: string;
  kind: EndpointKind | string;
  port: number | null;
  url: string | null;
  pid: number | null;
  state: EndpointState;
  /** 由 ClawDao 起（决定给不给「停止」） */
  owned: boolean;
  /** 端口被非我方进程占用时的占用者 */
  occupiedBy: string | null;
  occupiedByPid: number | null;
  startedAt: string | null;
  detail: string | null;
}

export interface PortProbe {
  port: number;
  listening: boolean;
  ownerName: string | null;
  ownerPid: number | null;
  /** 占用者是不是 ClawDao 自家进程（能否一键清理） */
  owned: boolean;
}
