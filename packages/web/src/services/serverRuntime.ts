import { invoke } from './tauri';
import type { ServerRuntimeInfo } from '@clawdao/shared-types';

class ServerRuntimeService {
  private info: ServerRuntimeInfo | null = null;
  private listeners: Set<(info: ServerRuntimeInfo) => void> = new Set();

  async init(): Promise<ServerRuntimeInfo | null> {
    try {
      this.info = await invoke<ServerRuntimeInfo>('get_server_runtime_status');
      this.notify();
      return this.info;
    } catch (e) {
      console.warn('[ServerRuntime] Failed to get status:', e);
      this.info = null;
      return null;
    }
  }

  getInfo(): ServerRuntimeInfo | null {
    return this.info;
  }

  isRunning(): boolean {
    return this.info?.status === 'running';
  }

  getPort(): number | undefined {
    return this.info?.port;
  }

  onStatusChange(callback: (info: ServerRuntimeInfo) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private notify() {
    if (this.info) {
      for (const cb of this.listeners) {
        cb(this.info);
      }
    }
  }
}

export const serverRuntime = new ServerRuntimeService();
