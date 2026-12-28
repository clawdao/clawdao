/**
 * agentPreset.slice — 内置模板种子同步
 *
 * 锁的是一个静默失效：读取逻辑 `persisted ?? builtInPresets` 让 localStorage
 * 缓存一旦写入就永远压过种子。2026-06-13 把 `default` 从「小秋」改名成
 * 「夏至」，用户机器上过了三个月还显示「小秋」——名字改了，缓存不动，
 * 谁也没报错。
 *
 * 修法是给缓存加 `seedVersion`，落后就用种子覆盖内置项、保留用户自建项。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/tauri', () => ({
  invoke: vi.fn().mockRejectedValue(new Error('no backend in test')),
}));

import { fetchAgentPresets } from './agentPreset.slice';
import { agentPresets as builtInPresets } from '../../features/agent-manager/data/employeeTemplates';

const KEY = 'clawdao.agentPresets.v1';

interface Preset {
  id: string;
  name: string;
}

/** 跑 thunk，拿到 fulfilled 的 payload。 */
async function runFetch(): Promise<{ items: Preset[]; source: string }> {
  const dispatch = vi.fn();
  const getState = () => ({}) as never;
  const action = await fetchAgentPresets()(dispatch, getState, undefined);
  return action.payload as unknown as { items: Preset[]; source: string };
}

beforeEach(() => {
  localStorage.clear();
});

describe('内置模板种子同步', () => {
  it('首次启动没有缓存 → 用种子并写入带版本戳的缓存', async () => {
    const { items } = await runFetch();
    expect(items.map((p) => p.id)).toEqual(builtInPresets.map((p) => p.id));

    const written = JSON.parse(localStorage.getItem(KEY)!);
    expect(written.seedVersion).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(written.items)).toBe(true);
  });

  it('v1 裸数组缓存（老用户）→ 内置项被种子刷新，旧名字消失', async () => {
    // 用户报告的原形：缓存里是改名前的「小秋」。
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { id: 'default', name: '小秋', isBuiltIn: true },
        { id: 'my-own', name: '我自建的', isBuiltIn: false },
      ]),
    );

    const { items } = await runFetch();

    expect(items.find((p) => p.id === 'default')?.name).toBe(
      builtInPresets.find((p) => p.id === 'default')!.name,
    );
    expect(items.some((p) => p.name === '小秋')).toBe(false);
    // 用户自建的预设不能被种子同步冲掉。
    expect(items.find((p) => p.id === 'my-own')?.name).toBe('我自建的');
  });

  it('缓存已是当前版本 → 原样返回，不回写', async () => {
    const current = JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? null;
    expect(current).toBeNull(); // 前置：干净状态

    await runFetch(); // 第一次写入缓存
    const before = localStorage.getItem(KEY);

    const second = await runFetch();
    expect(localStorage.getItem(KEY)).toBe(before); // 没有第二次写入
    expect(second.source).toBe('local');
  });

  it('本次三个改名在种子里就位', async () => {
    const { items } = await runFetch();
    const name = (id: string) => items.find((p) => p.id === id)?.name;
    expect(name('code-assistant')).toBe('编码经理');
    expect(name('browser-agent')).toBe('网络探索');
    expect(name('data-analyst')).toBe('数据分析');
  });
});
