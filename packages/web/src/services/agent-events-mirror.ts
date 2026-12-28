/**
 * `services/agent-events-mirror.ts` —— SSE → Redux 镜像的**写合并器**
 * （v1.0.34 / plan 091 · 生产崩溃 E3-19yvc1v 的根因修复）
 *
 * ## 现场（2026-11-05，生产包 1.0.34，`tauri://localhost`）
 *
 *   fingerprint `E3-19yvc1v`，40 次 / 56 分钟，堆栈：
 *     go@index:25:27738                 ← React 抛 #185
 *     Cv@index:25:53781                 ← react-redux forceStoreRerender（**SyncLane**）
 *     …                                  ← useSyncExternalStore 的快照比对
 *     dispatch@vendor-react:25:20610    ← redux notify
 *     index:376:10456 / 386:23300 / 376:3265   ← 中间件链
 *     index:219:2477                    ← **agent-events.ts：每收到一个 SSE 帧就 dispatch**
 *
 * ## 根因链（逐帧解码生产产物 + react-dom 生产构建源码钉死）
 *
 *   ① sidecar 的 SSE 是「**每个流式增量一帧**」
 *      （`packages/clawdao/src/server/pi-runtime.ts:996-999`：
 *        `{type:'text'|'thinking', payload:{text: delta}}`）
 *      ⇒ 帧率 == token 速率（几十~几百次/秒）。
 *   ② `agent-events.ts` **每帧 dispatch 一次** Redux（`agentEvents/record`）。
 *   ③ `record` reducer 每次给该 topic 写一个**全新对象**
 *      ⇒ 订阅 `lastByTopic[topic]` 的 `SessionStatusBadge` **每帧重渲染**
 *      ⇒ 侧栏每个会话行一个徽章 ⇒ 放大是 O(会话数 × 帧率)。
 *   ④ React 追不上 ⇒ **每次提交后仍有 SyncLane 待办**
 *      ⇒ react-dom 的 `nestedUpdateCount` 只增不减
 *      （`commitRootImpl` 末尾：`(endTime & 261930) && (remainingLanes & 42)`）
 *      ⇒ 连续 51 次 ⇒ `getRootForUpdatedFiber` 抛
 *      **#185 "Maximum update depth exceeded"**。
 *
 *   ⭐ 旁证：仓库里 `store/chatSessionPersistence.ts`（fix-35）早就写了
 *      「一个 CEO 回合会派发几十上百个 Redux action（… agentEvents 镜像 …），
 *      每一个都触发 1.8 MB `JSON.stringify`」—— 当时只治了**持久化**侧，
 *      **镜像本身的写速率**没治，这就是漏掉的那一半。
 *
 * ## 修法：合并（不是妥协，是语义正确）
 *
 *   镜像的语义是「**某个 topic 的最后一条事件**」的快照
 *   ⇒ 中间那些帧**本来就没有信息量** ⇒ 合并掉它们不丢任何信息。
 *
 *   ① `'other'`（徽章不读的类型，token 增量帧占绝大多数）⇒ **根本不进 store**。
 *   ② `'complete'` / `'error'`（终态）⇒ **立即写**，徽章马上看到结果。
 *   ③ 其余（`thinking` / `tool_call`）⇒ **按窗口合并**，每 topic 每窗口只写一条
 *      （默认 100ms；徽章的 `THINKING_FADE_MS = 3000`，⇒ 肉眼不可见）。
 *
 * ⇒ 写速率从「token 速率」降到「≤ 10 次/秒/topic」⇒ React 永远追得上
 *   ⇒ `nestedUpdateCount` 会正常归零 ⇒ **#185 不可能再由这条路径产生**。
 *
 * @module services/agent-events-mirror
 */

import type { DisplayableEventType } from '../store/slices/agentEvents.slice';

/** 镜像类型：可展示的类型 + `'other'`（徽章不读）。 */
export type MirrorType = DisplayableEventType | 'other';

/** 一条待镜像的事件。 */
export interface MirrorRecord {
  topic: string;
  type: MirrorType;
  seq: number;
}

/**
 * 合并窗口（ms）。
 *
 * ⭐ 取 100ms 的理由：徽章的「思考中」呼吸点是 1.5s 动画、
 *   `THINKING_FADE_MS = 3000` ⇒ 100ms 的粒度**肉眼不可见**；
 *   而 100ms ⇒ 每 topic 每秒最多 10 次 store 写，远低于 React 的消化能力。
 */
export const MIRROR_MERGE_WINDOW_MS = 100;

export interface MirrorWriterOptions {
  /** 真正写进 store（生产 = `store.dispatch(agentEventsSlice.actions.record(...))`）。 */
  dispatch: (record: MirrorRecord) => void;
  /** 合并窗口（ms）。默认 {@link MIRROR_MERGE_WINDOW_MS}。 */
  mergeWindowMs?: number;
  /** 注入定时器（测试用假时钟 ⇒ 量具不依赖真实时间）。 */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  /** 注入定时器清理（测试用）。 */
  clearTimeoutFn?: (handle: unknown) => void;
}

export interface MirrorWriterStats {
  /** 真正写进 store 的次数。 */
  writes: number;
  /** 因为类型不可展示而**没有**写进 store 的次数。 */
  skipped: number;
  /** 当前还留在缓冲区、没写出去的条目数。 */
  pending: number;
}

export interface MirrorWriter {
  /** 收下一条事件（内部决定要不要写、什么时候写）。 */
  record(input: MirrorRecord): void;
  /** 立即写掉所有缓冲（退出前 / 测试收尾）。 */
  flush(): void;
  /** 丢掉某 topic 的缓冲（配合 slice 的 `forget`，避免写回一条已被忘掉的条目）。 */
  drop(topic: string): void;
  /** 清掉所有定时器与缓冲。 */
  dispose(): void;
  /** 诊断计数（测试断言用）。 */
  stats(): MirrorWriterStats;
}

/**
 * 终态类型：**必须立刻**写进 store。
 *
 * ⭐ 徽章的「完成 / 失败」是用户最在意的信号，延迟一个窗口（100ms）
 *   肉眼可见 ⇒ 终态不走合并，直接同步写。
 */
const TERMINAL_TYPES: ReadonlySet<MirrorType> = new Set<MirrorType>(['complete', 'error']);

export function createMirrorWriter(options: MirrorWriterOptions): MirrorWriter {
  const mergeWindowMs = options.mergeWindowMs ?? MIRROR_MERGE_WINDOW_MS;
  const setTimeoutFn = options.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  /** 每个 topic 只留**最新**一条（latest wins）。 */
  const pending = new Map<string, MirrorRecord>();
  /** 每个 topic 的合并定时器。 */
  const timers = new Map<string, unknown>();

  let writes = 0;
  let skipped = 0;

  const flushTopic = (topic: string): void => {
    const handle = timers.get(topic);
    if (handle !== undefined) {
      timers.delete(topic);
      clearTimeoutFn(handle);
    }
    const rec = pending.get(topic);
    if (!rec) return;
    pending.delete(topic);
    writes += 1;
    options.dispatch(rec);
  };

  return {
    record(input: MirrorRecord): void {
      // ① 不可展示的类型（token 增量帧）⇒ 一个都不进 store。
      //    这是写放大的**主因**：帧率 == token 速率。
      if (input.type === 'other') {
        skipped += 1;
        return;
      }
      // 最新覆盖旧的（合并 = 只保留最后一条 ⇒ 不丢信息）。
      pending.set(input.topic, input);
      // ② 终态立即写。
      if (TERMINAL_TYPES.has(input.type)) {
        flushTopic(input.topic);
        return;
      }
      // ③ 其余按窗口合并：每 topic 每窗口最多写一条。
      if (!timers.has(input.topic)) {
        const handle = setTimeoutFn(() => {
          timers.delete(input.topic);
          flushTopic(input.topic);
        }, mergeWindowMs);
        timers.set(input.topic, handle);
      }
    },

    flush(): void {
      for (const topic of [...pending.keys()]) flushTopic(topic);
    },

    drop(topic: string): void {
      const handle = timers.get(topic);
      if (handle !== undefined) {
        timers.delete(topic);
        clearTimeoutFn(handle);
      }
      pending.delete(topic);
    },

    dispose(): void {
      for (const handle of timers.values()) clearTimeoutFn(handle);
      timers.clear();
      pending.clear();
    },

    stats(): MirrorWriterStats {
      return { writes, skipped, pending: pending.size };
    },
  };
}
