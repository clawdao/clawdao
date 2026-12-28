// @vitest-environment jsdom
/**
 * `hooks/__tests__/useLocalSttService.test.ts` —— plan 151。
 *
 * ⭐ 钉住的是用户 2026-11-26 截图里那个**互相矛盾**的状态背后的行为：
 *
 * ```
 *   已装引擎：SenseVoiceSmall v1.0.0   本地 · 当前使用中
 *   当前实际生效：浏览器语音识别
 *   ⚠️ 你配置的「本地语音识别」当前不可用：本地语音识别服务未启动…
 * ```
 *
 * 根因：**配置是持久化的，进程不是** ⇒ 应用重启后本地服务没了，
 * 而**没有任何地方负责把它拉回来**。
 *
 * ⇒ 本文件钉住：
 *   ① 配置选了本地模型且服务没跑 ⇒ **自动拉起一次**；
 *   ② 同一个 engine id **只自动拉起一次**（不能每个组件挂载都起一遍）；
 *   ③ `sttLocalAutoStart === false`（用户主动停过）⇒ **不自动拉起**；
 *   ④ 服务已经在跑 ⇒ **不重复拉起**；
 *   ⑤ 状态要如实反映「跑没跑」（running / starting / stopped / not-configured）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const dispatched: any[] = [];
let fakeState: any = {};

vi.mock('react-redux', () => ({
  useDispatch: () => (action: any) => {
    dispatched.push(action);
    return action;
  },
  useSelector: (selector: (s: any) => unknown) => selector(fakeState),
}));

vi.mock('../../store/aigcSlice', () => ({
  launchModel: (pkg: any) => ({ type: 'aigc/launchModel', payload: pkg }),
  killModel: (id: string) => ({ type: 'aigc/killModel', payload: id }),
}));

import { useLocalSttService, __resetLocalSttAutoStartForTests } from '../useLocalSttService';

const ENTRY = {
  id: 'local-stt-sensevoice',
  name: 'SenseVoiceSmall',
  version: '1.0.0',
  type: 'stt',
  category: 'local',
  models: ['SenseVoiceSmall'],
  defaultModel: 'SenseVoiceSmall',
  functions: ['asr'],
  enabled: true,
  localPath: '/app/models/stt',
  configJson: {
    name: 'local-stt-sensevoice',
    functions: ['asr'],
    bridgeScript: 'funasr_sensevoice_onnx_bridge.py',
    easyServer: {
      entry: '/app/runtimes/stt/venv/bin/python',
      entryArgs: ['/app/models/stt/bridge/funasr_sensevoice_onnx_bridge.py', '--port', '${PORT}'],
      envs: [],
    },
  },
};

function stateWith(overrides: any = {}): any {
  return {
    settings: { settings: { voice: { sttProvider: 'funasr-local', sttEngineId: 'local-stt-sensevoice' } } },
    model: { entries: [ENTRY] },
    aigc: { instances: [], packages: [] },
    ...overrides,
  };
}

beforeEach(() => {
  dispatched.length = 0;
  fakeState = stateWith();
  __resetLocalSttAutoStartForTests();
});

describe('useLocalSttService —— 自动拉起', () => {
  it('⭐⭐ 配置了本地模型且服务没跑 ⇒ 自动启动一次', () => {
    renderHook(() => useLocalSttService());

    const launches = dispatched.filter((a) => a.type === 'aigc/launchModel');
    expect(launches.length).toBe(1);
    expect(launches[0].payload.config.easyServer.entryArgs.join(' ')).toContain('${PORT}');
  });

  it('⭐⭐⭐ 同一个 engine id 只自动拉起一次（多组件挂载不重复起）', () => {
    const { rerender } = renderHook(() => useLocalSttService());
    rerender();
    rerender();

    const launches = dispatched.filter((a) => a.type === 'aigc/launchModel');
    expect(launches.length).toBe(1);
  });

  it('⭐⭐⭐ 用户主动停过（sttLocalAutoStart === false）⇒ 不自动拉起', () => {
    fakeState = stateWith();
    fakeState.settings.settings.voice.sttLocalAutoStart = false;

    renderHook(() => useLocalSttService());

    expect(dispatched.filter((a) => a.type === 'aigc/launchModel').length).toBe(0);
  });

  it('⭐⭐ 服务已经在跑 ⇒ 不重复拉起', () => {
    fakeState = stateWith();
    fakeState.aigc.instances = [
      { id: 'local-stt-sensevoice', status: 'running', port: 59098 },
    ];

    const { result } = renderHook(() => useLocalSttService());

    expect(dispatched.filter((a) => a.type === 'aigc/launchModel').length).toBe(0);
    expect(result.current.status).toBe('running');
  });

  it('⭐⭐ 没配本地模型 ⇒ 不拉起，状态是 not-configured', () => {
    fakeState = stateWith();
    fakeState.settings.settings.voice = { sttProvider: 'web-speech-api' };

    const { result } = renderHook(() => useLocalSttService());

    expect(dispatched.filter((a) => a.type === 'aigc/launchModel').length).toBe(0);
    expect(result.current.status).toBe('not-configured');
  });
});

describe('useLocalSttService —— 状态如实反映', () => {
  it('⭐ 实例在但还没端口 ⇒ starting', () => {
    fakeState = stateWith();
    fakeState.aigc.instances = [
      { id: 'local-stt-sensevoice', status: 'starting', port: null },
    ];

    const { result } = renderHook(() => useLocalSttService());
    expect(result.current.status).toBe('starting');
  });

  it('⭐ 条目被删了 ⇒ entry-missing（不是「未运行」）', () => {
    fakeState = stateWith();
    fakeState.model.entries = [];

    const { result } = renderHook(() => useLocalSttService());
    expect(result.current.status).toBe('entry-missing');
  });

  it('⭐ 实例 status=error ⇒ stopped（不是 running）', () => {
    fakeState = stateWith();
    fakeState.aigc.instances = [
      { id: 'local-stt-sensevoice', status: 'error', port: 59098 },
    ];

    const { result } = renderHook(() => useLocalSttService());
    expect(result.current.status).toBe('stopped');
  });
});

describe('useLocalSttService —— 手动启停', () => {
  it('⭐⭐ stop() ⇒ 派发 killModel（真停进程）', () => {
    const { result } = renderHook(() => useLocalSttService());
    dispatched.length = 0;

    act(() => {
      result.current.stop();
    });

    const kills = dispatched.filter((a) => a.type === 'aigc/killModel');
    expect(kills.length).toBe(1);
    expect(kills[0].payload).toBe('local-stt-sensevoice');
  });
});
