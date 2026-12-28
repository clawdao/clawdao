/**
 * 连接监控 —— 与 Rust `src-tauri/src/endpoints/` 的通信层
 *
 * 只做 invoke 包装，不含状态。状态在 `hooks/useEndpoints.ts`。
 */
import { invoke } from '@/services/tauri';
import type { EndpointStatus, PortProbe } from './types';

/** 端点全量快照（Rust 侧把 registry / agent-server / 子应用 / 真实端口合成）。 */
export async function fetchEndpoints(): Promise<EndpointStatus[]> {
  return invoke<EndpointStatus[]>('endpoints_snapshot');
}

/** 单独查一个端口是谁的（用户问「这个端口怎么被占了」时用）。 */
export async function probePort(port: number): Promise<PortProbe> {
  return invoke<PortProbe>('endpoints_probe', { port });
}

/**
 * 清理端口上的自家孤儿进程。**只对 ClawDao 自家进程生效** ——
 * 别的进程会 reject（原因文案直接给用户看）。
 */
export async function cleanOrphan(port: number): Promise<string> {
  return invoke<string>('endpoints_clean_orphan', { port });
}

/**
 * 停止一个端点 —— 按 id 前缀路由到各自既有的停止命令。
 * id 里可能有冒号（`project:/a/b:c`），所以只切第一个。
 */
export async function stopEndpoint(endpoint: EndpointStatus): Promise<void> {
  const sep = endpoint.id.indexOf(':');
  const prefix = sep === -1 ? endpoint.id : endpoint.id.slice(0, sep);
  const key = sep === -1 ? '' : endpoint.id.slice(sep + 1);
  switch (prefix) {
    case 'project':
      await invoke('project_stop', { projectPath: key });
      return;
    case 'registry':
      await invoke('process_registry_kill', { name: key });
      return;
    case 'service':
      await invoke('gateway_stop');
      return;
    default:
      throw new Error(`无法停止该端点：${endpoint.id}`);
  }
}
