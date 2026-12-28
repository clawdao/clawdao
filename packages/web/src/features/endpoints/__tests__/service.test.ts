/**
 * stopEndpoint 的路由 —— 端点 id 前缀 → 各自的停止命令。
 *
 * 这里唯一的非平凡逻辑是 id 的拆解：`project:<path>` 的 path 本身可能带冒号
 * （Windows 盘符 / 用户目录里的 `:`），所以只能切第一个冒号。切错就等于把
 * 错误的路径喂给 `project_stop`。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn().mockResolvedValue(undefined);
// ⭐ plan 076 W1：mock 挂在**集中抽象**这一层（源码现在走那一层）。
vi.mock('@/services/tauri', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { stopEndpoint } from '../service';
import type { EndpointStatus } from '../types';

const ep = (id: string) => ({ id } as EndpointStatus);

describe('stopEndpoint', () => {
  beforeEach(() => invoke.mockClear());

  it('routes project ids to project_stop with the full path', async () => {
    await stopEndpoint(ep('project:/Users/me/apps/demo'));
    expect(invoke).toHaveBeenCalledWith('project_stop', { projectPath: '/Users/me/apps/demo' });
  });

  it('keeps colons inside the path intact', async () => {
    await stopEndpoint(ep('project:/Users/me/weird:name'));
    expect(invoke).toHaveBeenCalledWith('project_stop', { projectPath: '/Users/me/weird:name' });
  });

  it('routes registry ids to process_registry_kill', async () => {
    await stopEndpoint(ep('registry:toolbox'));
    expect(invoke).toHaveBeenCalledWith('process_registry_kill', { name: 'toolbox' });
  });

  it('routes service ids to gateway_stop', async () => {
    await stopEndpoint(ep('service:agent-server'));
    expect(invoke).toHaveBeenCalledWith('gateway_stop');
  });

  it('refuses unknown kinds instead of guessing', async () => {
    await expect(stopEndpoint(ep('mystery:1'))).rejects.toThrow(/无法停止/);
    expect(invoke).not.toHaveBeenCalled();
  });
});
