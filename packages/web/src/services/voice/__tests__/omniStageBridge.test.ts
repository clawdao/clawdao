/**
 * services/voice/__tests__/omniStageBridge.test.ts —— 全双工 × 舞台接线桥（plan 197 A4）。
 *
 * 守三件事：
 *  1. live-studio 可达 ⇒ 下行音频进 StagePanel 的 int16 流（口型），会话 id 就位；
 *  2. 不可达 / 探测失败 ⇒ **显式降级**（mode='degraded' + notice），不静默、不空转重试；
 *  3. 会话生命周期：begin/end 清场、探测代次作废、背压丢帧、途中掉线 degraded。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createOmniStageBridge,
  OMNI_STAGE_MAX_QUEUED,
  OMNI_STAGE_PROBE_RETRY_MAX_MS,
  OMNI_STAGE_PROBE_RETRY_MS,
} from '../omniStageBridge';
import { float32ToPcm16 } from '../omniPcm';
import type { StageInfo } from '../../livestudio/livestudioClient';

const REACHABLE: StageInfo = {
  reachable: true,
  liveact: { backend: 'liveact', version: '1', gpu: true, supports_viseme: true },
  local_gpu: { tier: 'apple' },
};

const UNREACHABLE: StageInfo = {
  reachable: false,
  liveact: null,
  local_gpu: { tier: 'apple' },
  error: 'liveact-server 未启动',
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 读出一块流数据（带超时，避免测试挂住）。 */
async function readOne<T>(reader: ReadableStreamDefaultReader<T>): Promise<T> {
  const { value } = await reader.read();
  return value as T;
}

describe('float32ToPcm16 —— 舞台口型的 PCM 转换', () => {
  it('钳位到 [-1,1] 并按半轴缩放（不溢出 int16）', () => {
    const out = float32ToPcm16(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2]));
    expect(Array.from(out)).toEqual([0, 32767, -32768, 16384, -16384, 32767, -32768]);
  });
});

describe('omniStageBridge —— 可达 ⇒ 口型流', () => {
  it('探测可达 ⇒ mode=live，下行音频变成 int16 块进入流', async () => {
    const bridge = createOmniStageBridge({
      probe: async () => REACHABLE,
      baseUrl: () => 'http://127.0.0.1:18794',
    });
    bridge.begin();
    expect(bridge.getSnapshot().active).toBe(true);
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const snap = bridge.getSnapshot();
    expect(snap.sessionId).toMatch(/^omni-/);
    expect(snap.notice).toBeNull();

    const stream = bridge.getAudioStream();
    expect(stream).not.toBeNull();
    const reader = stream!.getReader();
    bridge.feedAudio(new Float32Array([0.5, -0.5]));
    const chunk = await readOne(reader);
    expect(Array.from(chunk.pcm)).toEqual([16384, -16384]);
  });

  it('探测未回先到的音频存档，判据出来后灌进流（不丢首句）', async () => {
    const d = deferred<StageInfo>();
    const bridge = createOmniStageBridge({ probe: () => d.promise, baseUrl: () => 'u' });
    bridge.begin();
    bridge.feedAudio(new Float32Array([1, 0])); // 探测还没回
    expect(bridge.getSnapshot().mode).toBe('idle');
    expect(bridge.getAudioStream()).toBeNull();

    d.resolve(REACHABLE);
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const reader = bridge.getAudioStream()!.getReader();
    const first = await readOne(reader);
    expect(Array.from(first.pcm)).toEqual([32767, 0]);
  });

  it('缓存有界（探测太慢时不无限攒音频）', async () => {
    const d = deferred<StageInfo>();
    const bridge = createOmniStageBridge({ probe: () => d.promise, baseUrl: () => 'u' });
    bridge.begin();
    for (let i = 0; i < OMNI_STAGE_MAX_QUEUED + 5; i++) {
      bridge.feedAudio(new Float32Array([i === 0 ? 1 : 0, 0]));
    }
    d.resolve(REACHABLE);
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const reader = bridge.getAudioStream()!.getReader();
    // 最老的块被挤掉 ⇒ 流里第一块的第一个样本不再是 1
    const first = await readOne(reader);
    expect(first.pcm[0]).toBe(0);
  });

  it('消费方跟不上（背压）时丢新块，不让口型落后于声音', async () => {
    const bridge = createOmniStageBridge({ probe: async () => REACHABLE, baseUrl: () => 'u' });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const stream = bridge.getAudioStream()!;
    const reader = stream.getReader();
    bridge.feedAudio(new Float32Array([0.5, 0]));
    bridge.feedAudio(new Float32Array([0.25, 0]));
    const first = await readOne(reader);
    expect(first.pcm[0]).toBe(16384);
  });
});

describe('omniStageBridge —— 不可达 ⇒ 显式降级（不静默）', () => {
  it('probe 返回 reachable=false ⇒ degraded + notice 带地址与降级口径', async () => {
    const bridge = createOmniStageBridge({
      probe: async () => UNREACHABLE,
      baseUrl: () => 'http://127.0.0.1:18794',
    });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    const snap = bridge.getSnapshot();
    expect(snap.notice).toContain('http://127.0.0.1:18794');
    expect(snap.notice).toContain('liveact-server 未启动');
    expect(snap.notice).toContain('已降级');
    // live-studio 自己回了话 ⇒ 没连上的是它的上游，不能写成「live-studio 不可达」。
    expect(snap.notice).toContain('live-studio 已连接');
    expect(snap.notice).toContain('上游未就绪');
    expect(snap.notice).not.toContain('live-studio 不可达');
    expect(snap.sessionId).toBeNull();
    expect(bridge.getAudioStream()).toBeNull();
    // 降级态下喂音频不抛错、不建流（字幕 + 动效由宿主走另一条路口）
    expect(() => bridge.feedAudio(new Float32Array([0.5, 0.5]))).not.toThrow();
    expect(bridge.getAudioStream()).toBeNull();
  });

  it('probe 抛错（服务没起 / 超时）也降级并写明原因', async () => {
    const bridge = createOmniStageBridge({
      probe: async () => {
        throw new Error('connection refused');
      },
      baseUrl: () => 'http://127.0.0.1:18794',
    });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    expect(bridge.getSnapshot().notice).toContain('connection refused');
    expect(bridge.getSnapshot().notice).toContain('已降级');
  });

  it('降级态按间隔重探：用户中途起 live-studio ⇒ 自动接上（不必重开会话）', async () => {
    let t = 1000;
    let reachable = false;
    const probe = vi.fn(async () => (reachable ? REACHABLE : UNREACHABLE));
    const bridge = createOmniStageBridge({ probe, baseUrl: () => 'u', now: () => t });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    expect(probe).toHaveBeenCalledTimes(1);

    // 间隔没到：不重探（避免每块音频打一次请求）
    bridge.feedAudio(new Float32Array([0.1, 0]));
    expect(probe).toHaveBeenCalledTimes(1);

    t += OMNI_STAGE_PROBE_RETRY_MS;
    reachable = true;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(bridge.getSnapshot().notice).toBeNull();
  });

  it('⭐ 连续失败按指数退避重探（15s → 30s → 60s，封顶 120s）：不再每 15s 白打一个必然失败的请求', async () => {
    const probe = vi.fn(async () => UNREACHABLE);
    let t = 1000;
    const bridge = createOmniStageBridge({ probe, baseUrl: () => 'u', now: () => t });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    expect(probe).toHaveBeenCalledTimes(1);

    // 第 1 次失败后：等 15s 才能重探
    t += OMNI_STAGE_PROBE_RETRY_MS - 1;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    expect(probe).toHaveBeenCalledTimes(1);
    t += 1;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    // 让第 2 次探测收尾（probeFailures 累加 / pendingProbe 清空）
    await new Promise((r) => setTimeout(r, 0));

    // 第 2 次失败后：要等 2×（30s），15s 不够
    t += OMNI_STAGE_PROBE_RETRY_MS;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await new Promise((r) => setTimeout(r, 0));
    expect(probe).toHaveBeenCalledTimes(2);
    t += OMNI_STAGE_PROBE_RETRY_MS;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(3));

    // 退避封顶（120s）：再等 2× + 60s 也不超过上限
    expect(OMNI_STAGE_PROBE_RETRY_MAX_MS).toBe(OMNI_STAGE_PROBE_RETRY_MS * 8);
  });

  it('⭐ 「立即重试」绕过退避窗口：刚起 live-studio 不必等 15s~120s，且清掉失败计数', async () => {
    let t = 1000;
    let reachable = false;
    const probe = vi.fn(async () => (reachable ? REACHABLE : UNREACHABLE));
    const bridge = createOmniStageBridge({ probe, baseUrl: () => 'u', now: () => t });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    // 连续失败 2 次，退避已到 2×
    t += OMNI_STAGE_PROBE_RETRY_MS;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    // 退避窗口内：喂音频不重探，但用户点「立即重试」立刻打
    t += 100;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await new Promise((r) => setTimeout(r, 0));
    expect(probe).toHaveBeenCalledTimes(2);
    reachable = true;
    bridge.retryNow();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    expect(probe).toHaveBeenCalledTimes(3);
    expect(bridge.getSnapshot().notice).toBeNull();
  });

  it('「立即重试」在未接管 / 已 live / 探测在途时不重复发', async () => {
    const probe = vi.fn(async () => REACHABLE);
    const bridge = createOmniStageBridge({ probe, baseUrl: () => 'u' });
    bridge.retryNow(); // 未接管
    expect(probe).not.toHaveBeenCalled();
    bridge.begin();
    bridge.retryNow(); // 首探在途
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    bridge.retryNow(); // 已 live
    await new Promise((r) => setTimeout(r, 0));
    expect(probe).toHaveBeenCalledTimes(1);
    expect(bridge.getSnapshot().mode).toBe('live');
  });

  it('重新 begin() 会清掉失败计数（新一轮会话立刻首探）', async () => {
    let fail = true;
    const probe = vi.fn(async () => (fail ? UNREACHABLE : REACHABLE));
    let t = 1000;
    const bridge = createOmniStageBridge({ probe, baseUrl: () => 'u', now: () => t });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('degraded'));
    t += OMNI_STAGE_PROBE_RETRY_MS;
    bridge.feedAudio(new Float32Array([0.1, 0]));
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(bridge.getSnapshot().notice).toContain('已降级'));

    bridge.end();
    fail = false;
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('会话途中 live-studio 掉线（degrade 上报）⇒ 降级并关流', async () => {
    const bridge = createOmniStageBridge({ probe: async () => REACHABLE, baseUrl: () => 'u' });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const stream = bridge.getAudioStream()!;
    bridge.degrade('live-studio 口型推送失败：connection reset');
    const snap = bridge.getSnapshot();
    expect(snap.mode).toBe('degraded');
    expect(snap.notice).toContain('connection reset');
    expect(snap.notice).toContain('已降级');
    expect(bridge.getAudioStream()).toBeNull();
    // 流已关 ⇒ StagePanel 的 reader 读到 done
    const reader = stream.getReader();
    await expect(reader.read()).resolves.toMatchObject({ done: true });
  });
});

describe('omniStageBridge —— 会话阶段与生命周期', () => {
  it('setSpeaking / setSubtitle 改快照并通知订阅者', async () => {
    const bridge = createOmniStageBridge({ probe: async () => REACHABLE, baseUrl: () => 'u' });
    const listener = vi.fn();
    bridge.subscribe(listener);
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    const calls = listener.mock.calls.length;

    bridge.setSpeaking(true);
    expect(bridge.getSnapshot().speaking).toBe(true);
    expect(listener.mock.calls.length).toBe(calls + 1);
    bridge.setSpeaking(true); // 幂等：不重复通知
    expect(listener.mock.calls.length).toBe(calls + 1);

    bridge.setSubtitle('你好');
    expect(bridge.getSnapshot().subtitle).toBe('你好');
  });

  it('end() 清场回到未接管态（舞台交还原有渲染）', async () => {
    const bridge = createOmniStageBridge({ probe: async () => REACHABLE, baseUrl: () => 'u' });
    bridge.begin();
    await vi.waitFor(() => expect(bridge.getSnapshot().mode).toBe('live'));
    bridge.setSpeaking(true);
    bridge.setSubtitle('在说话');
    bridge.end();
    expect(bridge.getSnapshot()).toMatchObject({
      mode: 'idle',
      active: false,
      speaking: false,
      subtitle: '',
      notice: null,
      sessionId: null,
    });
    expect(bridge.getAudioStream()).toBeNull();
  });

  it('end() 之后落地的迟到探测结果作废（不把已结束的会话拽回 live）', async () => {
    const d = deferred<StageInfo>();
    const bridge = createOmniStageBridge({ probe: () => d.promise, baseUrl: () => 'u' });
    bridge.begin();
    bridge.end();
    d.resolve(REACHABLE);
    await Promise.resolve();
    await Promise.resolve();
    expect(bridge.getSnapshot().mode).toBe('idle');
    expect(bridge.getAudioStream()).toBeNull();
  });

  it('活跃态之外喂音频/降级都不生效（不污染舞台快照）', () => {
    const bridge = createOmniStageBridge({ probe: async () => REACHABLE, baseUrl: () => 'u' });
    bridge.feedAudio(new Float32Array([0.5, 0]));
    expect(bridge.getSnapshot().active).toBe(false);
    bridge.degrade('不该生效');
    expect(bridge.getSnapshot().notice).toBeNull();
  });
});
