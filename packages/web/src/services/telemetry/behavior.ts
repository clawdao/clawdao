/**
 * Behavior tracker —— 用户行为事件。
 *
 * ── v1.0.22 引入 ────────────────────────────────────────────────────────
 *   当时只有**内存缓冲**，`flush()` 是 no-op（注释里写「no remote upload yet」）
 *   ⇒ 事件记完就丢 ⇒ 属于 plan 061 §1.5 **P-5** 点名的「无人调用的僵尸基建」。
 *
 * ── ⭐ v1.0.33（plan 061 W1）：**接上真实出口** ──────────────────────────
 *   事件现在**写进审计日志**（sidecar 的 `audit_record` ⇒ `~/.clawdao/audit/*.jsonl`）
 *   ⇒ 「用户在用哪个应用 / 哪个功能 / 哪个页面停留多久」第一次真的**看得见**。
 *
 *   ⭐ **不新建第二套机制**（coding-standards §10 单一机制）：
 *   改造前仓里已有这一套 tracker（只是没有出口）⇒ 本刀是**给它接上出口**，
 *   不是再加一个 telemetry 通道。
 *
 * ── 语义 ────────────────────────────────────────────────────────────────
 *   1. **写穿（write-through）**：`track()` 立刻发 ⇒ 崩溃前写下的事件不丢
 *      （缓冲 + 定时 flush 的方案，崩溃时缓冲里的那批全丢）。
 *   2. **失败不抛、留待重试**：sidecar 没起来时事件进 `pending` ⇒ `flush()` 重试。
 *   3. **opt-out 仍然有效**：`setOptIn(false)` ⇒ 完全不记录、不发送。
 *   4. **发送失败绝不影响业务**：所有异常都被吞掉并记一行 warn。
 */
import { counter } from './metrics';

/**
 * ⭐ 行为事件类型联合 —— **只保留「真有发射点」的种类**（plan 164 死代码收口）。
 *
 * ⚠️ **为什么只剩这 5 类**（v1.0.37 之前这里有 13 类）：
 *   逐类清点生产代码里的发射点（`track({ type: '…' })`），
 *   `app_open` / `app_close` / `agent_invoked` / `tool_called` /
 *   `feature_used` / `error_occurred` / `update_available` / `interaction`
 *   这 **8 类零发射** ⇒ 它们只是「声明了」，**从来没有真正发生过**。
 *   ⇒ 「声明了 ≠ 实现了」—— 留着就是**假能力**：
 *     读代码的人会以为「功能使用」已经在采集，平台侧也会以为
 *     `client_activity_daily.feature_counts` 有数据（其实恒空）。
 *   ⇒ 删掉。将来真要采集某类行为 ⇒ **接上发射点**再把类型加回来。
 *
 * ⭐ 判定「有没有发射点」的守卫：
 *   `packages/web/src/services/telemetry/__tests__/behaviorEventKindEmitters.guard.test.ts`
 *   （联合里的每个类型都必须在生产代码里有一个发射点 ⇒ 僵尸类型不能再进来）。
 *
 * ⚠️ 崩溃类事件（`client_error` / `rust_panic` / `server_error`）**不在这个联合里**：
 *   它们由 sidecar 内部产生（`server/crash-signals.ts`）⇒ 不走 web 的 tracker。
 */
export type BehaviorEventType =
  // ⭐ v1.0.33 plan 061 W1：行为事件种类（与 plan 061 §3.2 的 AuditKind 同名同形
  //   ⇒ snake_case ⇒ 审计日志里可以直接按 kind 筛）。
  | 'session_start'
  | 'session_end'
  | 'app_switch'
  | 'page_view'
  | 'page_leave';

export interface BehaviorEvent {
  type: BehaviorEventType;
  timestamp: number;
  properties: Record<string, string | number | boolean>;
}

export interface BehaviorTracker {
  track(event: Omit<BehaviorEvent, 'timestamp'>): void;
  flush(): Promise<void>;
  setUserProperty(key: string, value: string): void;
  setOptIn(enabled: boolean): void;
  isOptIn(): boolean;
}

/** 一条要发给 sidecar 的审计事件。 */
export interface AuditPayload {
  kind: BehaviorEventType;
  target: string;
  status: string;
  payload: Record<string, string | number | boolean>;
}

/** 发送器（测试可注入 ⇒ 不用 mock 整个 tauri 模块）。 */
export type BehaviorSender = (payload: AuditPayload) => Promise<void>;

/**
 * 默认发送器：走 sidecar 的 `audit_record` 命令。
 *
 * ⭐ **动态 import**：不在模块加载期把 `services/tauri`（及其 gateway 依赖链）
 *   拖进来 ⇒ 这个 tracker 在没有 Tauri runtime 的环境里也能被 import。
 */
const defaultSender: BehaviorSender = async (payload) => {
  const { invoke } = await import('../tauri');
  await invoke('audit_record', {
    kind: payload.kind,
    target: payload.target,
    status: payload.status,
    payload: payload.payload,
    actor: 'webview',
  });
};

let sender: BehaviorSender = defaultSender;

/** 测试钩子：替换发送器（传 `null` 恢复默认）。 */
export function _setBehaviorSenderForTests(next: BehaviorSender | null): void {
  sender = next ?? defaultSender;
}

class InMemoryBehaviorTracker implements BehaviorTracker {
  private events: BehaviorEvent[] = [];
  private userProps: Record<string, string> = {};
  private optInFlag = true;  // default opt-in
  private maxBuffer = 5000;
  /** 发送失败、等待 `flush()` 重试的事件。 */
  private pending: AuditPayload[] = [];

  track(event: Omit<BehaviorEvent, 'timestamp'>): void {
    if (!this.optInFlag) return;
    const e: BehaviorEvent = { ...event, timestamp: Date.now() };
    this.events.push(e);
    if (this.events.length > this.maxBuffer) {
      this.events.splice(0, Math.floor(this.maxBuffer * 0.1));
    }
    counter(`behavior.${event.type}`, 1);

    // ⭐ 写穿：立刻发一条。失败不抛（埋点不该搞挂业务）⇒ 进 pending 等 flush 重试。
    const payload = toAuditPayload(e);
    void sender(payload).catch((err: unknown) => {
      this.pending.push(payload);
      // eslint-disable-next-line no-console
      console.warn('[behavior] audit send failed:', err);
    });
  }

  /**
   * 重试发送失败的事件。
   *
   * ⭐ v1.0.22 时这里是 no-op（"no remote upload yet"）⇒ 现在是**真实出口**的补偿。
   */
  async flush(): Promise<void> {
    if (!this.optInFlag) return;
    if (this.pending.length === 0) return;
    const retry = this.pending.splice(0);
    for (const payload of retry) {
      try {
        await sender(payload);
      } catch (err) {
        // 还是失败 ⇒ 放回 pending（下一轮再试；不无限增长 ⇒ 最多留 500 条）。
        this.pending.push(payload);
        if (this.pending.length > 500) this.pending.splice(0, this.pending.length - 500);
        // eslint-disable-next-line no-console
        console.warn('[behavior] audit retry failed:', err);
      }
    }
  }

  setUserProperty(key: string, value: string): void {
    if (!this.optInFlag) return;
    this.userProps[key] = value;
  }

  setOptIn(enabled: boolean): void {
    this.optInFlag = enabled;
    if (!enabled) this.pending = [];
  }

  isOptIn(): boolean {
    return this.optInFlag;
  }

  // Test-only accessors
  getEvents(): readonly BehaviorEvent[] {
    return this.events;
  }
  getUserProps(): Readonly<Record<string, string>> {
    return this.userProps;
  }
  getPending(): readonly AuditPayload[] {
    return this.pending;
  }
  clear(): void {
    this.events = [];
    this.userProps = {};
    this.pending = [];
  }
}

/**
 * 行为事件 ⇒ 审计事件。
 *
 * ⭐ `target` 取 `properties` 里的 `target` / `page` / `app_id`（第一个字符串的）
 *   ⇒ 审计列表里「事件对象」这一列有值；都没有 ⇒ 空串。
 */
function toAuditPayload(e: BehaviorEvent): AuditPayload {
  const props = e.properties ?? {};
  const target =
    firstStringProp(props, 'target') ?? firstStringProp(props, 'page') ?? firstStringProp(props, 'app_id') ?? '';
  return { kind: e.type, target, status: 'ok', payload: props };
}

function firstStringProp(
  props: Record<string, string | number | boolean>,
  key: string,
): string | null {
  const v = props[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

let _tracker: InMemoryBehaviorTracker | null = null;

export function getBehaviorTracker(): BehaviorTracker {
  if (!_tracker) _tracker = new InMemoryBehaviorTracker();
  return _tracker;
}

export function _resetForTest(): void {
  _tracker = null;
  _setBehaviorSenderForTests(null);
}
