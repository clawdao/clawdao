/**
 * services/telemetry/crashContext.ts —— v1.0.35 / plan 131 W1
 *
 * 「**操作位置**」的**唯一**采集点（上下文 ⇒ 崩溃报告里最缺的那一块）。
 *
 * ── 为什么要有它（现场取证）──────────────────────────────────────────────
 *   2026-11-18 用户报：崩溃报告里只有
 *   `{ name: 'UnhandledRejection', message: 'Command plugin:dialog|confirm not allowed by ACL' }`
 *   ⇒ **看不出当时用户在哪、点了什么** ⇒ 连「是不是任务中心删任务」都无法确认
 *   （最后是用户凭印象说的，报告本身给不出证据）。
 *   ⇒ 崩溃报告必须自带「操作位置」，否则每条都要回头问用户。
 *
 * ── ⭐ 采集边界（隐私不倒退）──────────────────────────────────────────────
 *   本模块**只采结构化身份**，**不采内容**：
 *   · 元素：标签名 / role / `data-testid`（id 段掩掉）/ 结构路径
 *   · 标签：只记「有没有、从哪来」（`aria-label` / `title` / 文本），
 *     **绝不记文本本身** ⇒ 任务名 / 会话标题 / 聊天正文不会进报告
 *   · 键盘：**只记非文本键**（Enter / Esc / 方向键 / 快捷键组合），
 *     在输入框 / textarea / contenteditable 里**完全不记** ⇒ 用户输入不泄漏
 *   · 日志：`console.error` / `console.warn` 的文本（脱敏 + 截断）
 *   · 事件：bus 事件的**类型名**计数（不含 payload、不含 topic）
 *
 *   ⚠️ 与 `crashBundle.ts` 的白名单纪律一致：**拿不到就是拿不到**，
 *   不是「先抓再删」。
 *
 * ── 单一机制 ─────────────────────────────────────────────────────────────
 *   采集入口只有这一个模块；调用方只负责**喂**（视图 / bus 事件），
 *   读取方只读 `getCrashContext()` ⇒ 不会出现「两处各记一份」。
 *
 * @module services/telemetry/crashContext
 */
import { redact } from './crashSignals';

/** 最近保留多少条用户操作。 */
export const CRASH_MAX_ACTIONS = 8;
/** 最近保留多少条 console 日志。 */
export const CRASH_MAX_LOGS = 12;
/** bus 事件类型最多保留多少种。 */
export const CRASH_MAX_BUS_TYPES = 50;
/** 最多记录多少个「当前打开的弹窗」。 */
export const CRASH_MAX_DIALOGS = 6;
/** 单条日志的字符上限。 */
export const CRASH_MAX_LOG_CHARS = 200;

// ── 类型 ────────────────────────────────────────────────────────────────

/** 用户操作种类。 */
export type CrashActionKind = 'click' | 'keydown' | 'navigate';

/** ⭐ 一次用户操作的**身份**（**不含任何用户内容**）。 */
export interface CrashActionIdentity {
  kind: CrashActionKind;
  /** 标签名（`button` / `a` / `input` …）。 */
  tag: string;
  /** ARIA 角色（有才记）。 */
  role?: string;
  /** `data-testid`（**id 段已掩掉**：长十六进制 / 数字段 ⇒ `*`）。 */
  testId?: string;
  /** 结构路径（祖先链，**不含文本**）。 */
  path?: string;
  /** 标签来源（**只记来源，不记内容**）。 */
  labelSource?: 'aria-label' | 'title' | 'own-text' | 'none';
  /** 时刻（ISO）。 */
  at: string;
}

/** 一条 console 日志。 */
export interface CrashLogEntry {
  level: 'error' | 'warn';
  message: string;
  at: string;
}

/** ⭐ 上下文快照（进 bundle 的 `context` 段）。 */
export interface CrashContextSnapshot {
  /** 当前视图（`taskCenter` / `stage` / `settings` …）。 */
  view?: string;
  /** 当前路由（`location.pathname + search`）。 */
  route?: string;
  /** ⭐ 当前 origin（`tauri://localhost` / `http://127.0.0.1:5291`）——
   *  **ACL 类问题（插件命令被拒）的第一手证据**。 */
  origin?: string;
  /** 是否在 Tauri 容器内（原生能力是否可用）。 */
  isTauri?: boolean;
  /** 最近一次用户操作。 */
  lastAction?: CrashActionIdentity;
  /** 最近 N 次用户操作（新→旧）。 */
  recentActions?: CrashActionIdentity[];
  /** 最近 N 条 console 日志（新→旧）。 */
  recentLogs?: CrashLogEntry[];
  /** 最近 bus 事件**类型**计数。 */
  busTypeCounts?: Record<string, number>;
  /** 当前打开的弹窗（`role=dialog` 的 `aria-label`）。 */
  openDialogs?: string[];
}

// ── 内部状态 ────────────────────────────────────────────────────────────

let currentView = '';
let recentActions: CrashActionIdentity[] = [];
let recentLogs: CrashLogEntry[] = [];
const busTypeCounts = new Map<string, number>();
let installed = false;
let uninstall: (() => void) | null = null;
/** console 钩子的重入保护（钩子里再打日志会无限递归）。 */
let insideConsoleHook = false;

// ── 视图 ────────────────────────────────────────────────────────────────

/** 报告当前视图（由 `App.tsx` 在 `activeView` 变化时调 —— **单点**）。 */
export function setCrashView(view: string): void {
  currentView = String(view ?? '').slice(0, 40);
}

// ── bus 事件 ────────────────────────────────────────────────────────────

/**
 * 记一条 bus 事件的**类型**（由 `services/agent-events.ts` 分发点调 —— **单点**）。
 *
 * ⚠️ 只记 `type`，**不记 payload、不记 topic**（topic 里含 sessionKey）。
 */
export function recordCrashBusEvent(type: string): void {
  const key = String(type ?? '').slice(0, 64);
  if (!key) return;
  busTypeCounts.set(key, (busTypeCounts.get(key) ?? 0) + 1);
  if (busTypeCounts.size > CRASH_MAX_BUS_TYPES) {
    // 超出上限 ⇒ 丢掉最早插入的那个（Map 保插入序）。
    const oldest = busTypeCounts.keys().next();
    if (!oldest.done) busTypeCounts.delete(oldest.value);
  }
}

// ── DOM 身份 ────────────────────────────────────────────────────────────

/** 掩掉 testid 里的 id 段（`task-delete-9f3a…` ⇒ `task-delete-*`）。 */
function maskTestId(testId: string): string {
  return String(testId)
    .slice(0, 64)
    .replace(/[0-9a-f]{8,}/gi, '*')
    .replace(/-\d{3,}/g, '-*')
    .replace(/[0-9a-f]{4,}/gi, '*');
}

/** 取元素的结构路径（祖先链，最多 4 层，**不含文本**）。 */
function domPath(el: Element | null): string | undefined {
  if (!el) return undefined;
  const parts: string[] = [];
  let node: Element | null = el;
  for (let depth = 0; depth < 4 && node && node.tagName !== 'BODY'; depth += 1) {
    const tag = node.tagName.toLowerCase();
    const testId = node.getAttribute('data-testid');
    parts.push(testId ? `${tag}[${maskTestId(testId)}]` : tag);
    node = node.parentElement;
  }
  return parts.length ? parts.reverse().join(' > ') : undefined;
}

/** 标签来源（**只记来源，不记内容**）。 */
function labelSourceOf(el: Element | null): CrashActionIdentity['labelSource'] {
  if (!el) return 'none';
  if (el.getAttribute('aria-label')) return 'aria-label';
  if (el.getAttribute('title')) return 'title';
  const text = (el as HTMLElement).innerText ?? '';
  return text.trim() ? 'own-text' : 'none';
}

/** 元素是否可编辑（可编辑 ⇒ 键盘输入**不记录**）。 */
function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return el.getAttribute('contenteditable') === 'true';
}

/** ⭐ 非文本键（**可打印字符一律不记** ⇒ 用户输入不泄漏）。 */
function isMeaningfulKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  return [
    'Enter',
    'Escape',
    'Tab',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Backspace',
    'Delete',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F11',
  ].includes(event.key);
}

/** 记一次用户操作。 */
function pushAction(action: CrashActionIdentity): void {
  recentActions = [action, ...recentActions].slice(0, CRASH_MAX_ACTIONS);
}

// ── 快照 ────────────────────────────────────────────────────────────────

/** 当前打开的弹窗（`role=dialog` 的 `aria-label` —— 应用自撰的固定文案）。 */
function collectOpenDialogs(): string[] {
  if (typeof document === 'undefined') return [];
  const nodes = Array.from(document.querySelectorAll('[role="dialog"]'));
  const labels: string[] = [];
  for (const node of nodes) {
    const label = node.getAttribute('aria-label');
    if (!label) continue;
    labels.push(label.slice(0, 40));
    if (labels.length >= CRASH_MAX_DIALOGS) break;
  }
  return labels;
}

/** ⭐ 取上下文快照（**只读拷贝**）。 */
export function getCrashContext(): CrashContextSnapshot {
  const snapshot: CrashContextSnapshot = {};
  if (currentView) snapshot.view = currentView;
  if (typeof window !== 'undefined') {
    snapshot.route = `${window.location.pathname}${window.location.search}`.slice(0, 120);
    snapshot.origin = String(window.location.origin ?? '').slice(0, 80);
    snapshot.isTauri = Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  }
  if (recentActions.length) {
    snapshot.lastAction = recentActions[0];
    snapshot.recentActions = [...recentActions];
  }
  if (recentLogs.length) snapshot.recentLogs = [...recentLogs];
  if (busTypeCounts.size) {
    snapshot.busTypeCounts = Object.fromEntries(busTypeCounts.entries());
  }
  const dialogs = collectOpenDialogs();
  if (dialogs.length) snapshot.openDialogs = dialogs;
  return snapshot;
}

// ── 安装 ────────────────────────────────────────────────────────────────

/**
 * ⭐ 装上上下文采集器（**幂等** —— 重复调用只装一次）。
 *
 * @returns 卸载函数（测试用）。
 */
export function installCrashContextTracker(): () => void {
  if (installed) return uninstall ?? (() => undefined);
  if (typeof window === 'undefined') return () => undefined;
  installed = true;

  const onClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target || typeof target.tagName !== 'string') return;
    pushAction({
      kind: 'click',
      tag: target.tagName.toLowerCase(),
      ...(target.getAttribute('role') ? { role: target.getAttribute('role') as string } : {}),
      ...(target.getAttribute('data-testid')
        ? { testId: maskTestId(target.getAttribute('data-testid') as string) }
        : {}),
      ...(domPath(target) ? { path: domPath(target) as string } : {}),
      labelSource: labelSourceOf(target),
      at: new Date().toISOString(),
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isMeaningfulKey(event)) return;
    const target = event.target as Element | null;
    // ⚠️ 输入框里的按键 = 用户在打字 ⇒ 不记（隐私）。
    if (isEditable(target)) return;
    pushAction({
      kind: 'keydown',
      tag: target?.tagName?.toLowerCase() ?? 'unknown',
      ...(target?.getAttribute('role') ? { role: target.getAttribute('role') as string } : {}),
      ...(target?.getAttribute('data-testid')
        ? { testId: maskTestId(target.getAttribute('data-testid') as string) }
        : {}),
      ...(domPath(target) ? { path: domPath(target) as string } : {}),
      labelSource: labelSourceOf(target),
      at: new Date().toISOString(),
    });
  };

  const onNavigate = () => {
    pushAction({
      kind: 'navigate',
      tag: 'window',
      path: `${window.location.pathname}${window.location.search}`.slice(0, 120),
      at: new Date().toISOString(),
    });
  };

  // ── console 钩子（只 hook error / warn）──────────────────────────────
  const originalError = console.error;
  const originalWarn = console.warn;
  const hook = (level: 'error' | 'warn', original: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      if (!insideConsoleHook) {
        insideConsoleHook = true;
        try {
          const text = args
            .map((arg) => {
              if (typeof arg === 'string') return arg;
              if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
              try {
                return JSON.stringify(arg);
              } catch {
                return '[unserializable]';
              }
            })
            .join(' ');
          recentLogs = [
            {
              level,
              message: redact(text).slice(0, CRASH_MAX_LOG_CHARS),
              at: new Date().toISOString(),
            },
            ...recentLogs,
          ].slice(0, CRASH_MAX_LOGS);
        } finally {
          insideConsoleHook = false;
        }
      }
      original(...args);
    };
  const patchedError = hook('error', originalError);
  const patchedWarn = hook('warn', originalWarn);
  console.error = patchedError;
  console.warn = patchedWarn;

  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('popstate', onNavigate);
  window.addEventListener('hashchange', onNavigate);

  uninstall = () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('popstate', onNavigate);
    window.removeEventListener('hashchange', onNavigate);
    console.error = originalError;
    console.warn = originalWarn;
    installed = false;
    uninstall = null;
  };
  return uninstall;
}

/** 测试 seam：清空全部状态。 */
export function _resetCrashContextForTests(): void {
  uninstall?.();
  uninstall = null;
  installed = false;
  currentView = '';
  recentActions = [];
  recentLogs = [];
  busTypeCounts.clear();
  insideConsoleHook = false;
}
