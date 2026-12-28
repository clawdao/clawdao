/**
 * services/telemetry/crashSignals.ts —— v1.0.34 / plan 083 / W1
 *
 * 「**重大错误**」的**可判定清单** + 脱敏规则（纯函数，零 IO 零副作用）。
 *
 * ── 为什么要有这份清单 ──────────────────────────────────────────────────
 *   「感觉严重就报」是不可判定的 ⇒ 报告量不可控 ⇒ 用户被轰炸 ⇒ 关掉。
 *   ⇒ 这里把每条信号写成「**判据 + 采样点 + 严重度**」三列可机器判定的东西。
 *
 * ── 纪律：清单只列**已有**的信号源，不新造 ──────────────────────────────
 *   §0.5 的表格里每一条信号**都已经在别处存在**（React 错误边界 /
 *   `window.onerror` / Rust panic / `gateway_get_status` / 审批熔断计数 /
 *   081 的 `session.turn_end` / 停滞看门狗 / SSE 重连）。
 *   ⇒ 本文件只给它们一个**统一的编号 + 严重度 + 指纹口径**。
 *
 * @module services/telemetry/crashSignals
 */

/** 信号编号（E1~E8）。 */
export type CrashSignal = 'E1' | 'E2' | 'E3' | 'E4' | 'E5' | 'E6' | 'E7' | 'E8';

/** 严重度。 */
export type CrashSeverity = 'critical' | 'high' | 'medium';

/** 一条信号的元信息。 */
export interface CrashSignalMeta {
  severity: CrashSeverity;
  /** 人话标题（用户看得懂）。 */
  title: string;
  /** 判据（人话描述「什么算」）。 */
  criterion: string;
  /** 采样点（代码位置说明，便于排查）。 */
  source: string;
}

/**
 * ⭐ **清单本体**（plan 083 §2 W1 的表格，逐条搬过来）。
 *
 * ⚠️ `E4`（Rust panic）与 `E6` / `E7`（sidecar 侧）**不由前端采集** ——
 *   它们已经落盘（`rust_panic`）或由 sidecar 自己写（`server_error`）。
 *   ⇒ 前端只读，不重写（plan 083 §2 W1 的「只加一个读取口径」纪律）。
 */
export const CRASH_SIGNAL_META: Readonly<Record<CrashSignal, CrashSignalMeta>> = {
  E1: {
    severity: 'high',
    title: '界面渲染崩溃',
    criterion: 'React 错误边界捕获到未处理异常',
    source: 'GlobalErrorBoundary.componentDidCatch',
  },
  E2: {
    severity: 'critical',
    title: '界面渲染循环失控',
    criterion: '错误信息匹配「Maximum update depth exceeded」或「Minified React error #185」',
    source: 'GlobalErrorBoundary.componentDidCatch（#185 会先被 E1 接住）',
  },
  E3: {
    severity: 'high',
    title: '未捕获异常 / Promise 拒绝',
    criterion: 'window.onerror / window.onunhandledrejection 触发',
    source: '全局监听（main.tsx）',
  },
  E4: {
    severity: 'critical',
    title: '主进程崩溃',
    criterion: '审计日志里出现 kind=rust_panic',
    source: 'Rust panic_hook（已落盘，前端只读）',
  },
  E5: {
    severity: 'high',
    title: '本地服务异常退出',
    criterion: 'gateway_get_status 的 status 不是 running，或连续 3 次非 running',
    source: '轮询器（30s）',
  },
  E6: {
    severity: 'high',
    title: '连续审批超时',
    criterion: '连续等待用户授权无响应达到熔断线（3 次）',
    source: 'sidecar approval-gate（已落盘 server_error，前端只读）',
  },
  E7: {
    severity: 'high',
    title: '回合卡死',
    criterion: '回合没有终态，或停滞告警连续 2 次',
    source: '081 的 session.turn_end + stall-watchdog（已落盘 server_error，前端只读）',
  },
  E8: {
    severity: 'medium',
    title: '事件流断流',
    criterion: 'SSE 连接关闭持续超过 30s，或 10 分钟内重连 ≥ 5 次',
    source: '前端 SSE 桥',
  },
};

/** ⭐ #185 的两种表述（React 生产构建会把错误码压成 #185）。 */
const REACT_185_PATTERN = /Maximum update depth exceeded|Minified React error #185/i;

/**
 * React 崩溃 ⇒ 信号编号。
 *
 * ⚠️ **E2 优先于 E1**（#185 也是一次 React 崩溃，但严重度是 critical）
 *   ⇒ 判据要先问「是不是 #185」。
 */
export function detectReactCrashSignal(error: { message?: string } | null | undefined): CrashSignal {
  const message = String(error?.message ?? '');
  return REACT_185_PATTERN.test(message) ? 'E2' : 'E1';
}

/**
 * ⭐ **指纹**（用于 24h 去重 / 同一崩溃聚类）。
 *
 * ⚠️ **刻意不含时间戳**：同一崩溃 20 次必须得到**同一个**指纹
 *   （否则 24h 去重形同虚设 ⇒ 用户被轰炸）。
 * ⚠️ **刻意不含变量内容**：只取栈帧的「位置部分」（`file:line`），
 *   不取函数参数、不取消息正文 ⇒ 指纹本身不泄漏内容。
 *
 * ⭐⭐⭐ **v1.0.35 / plan 131 —— 无栈时用「消息摘要」兜底**（现场取证）：
 *   Tauri 的 ACL 拒绝抛的是**字符串**（不是 Error）⇒ 没有栈 ⇒
 *   旧算法只剩 `signal + errorName` ⇒ **所有**无栈拒绝都拿到**同一个**指纹
 *   （实测：`E3-d7fejz`）⇒ 第 2、第 3 个不同的错误被 24h 去重**整个吃掉**
 *   ⇒ 「同一个崩溃聚类」退化成「所有无栈崩溃聚成一类」。
 *   ⇒ 规则：**有栈用栈（位置部分）；无栈用消息摘要**。
 *   ⭐ 摘要**先归一化**（数字 / UUID / 时间戳 / 引号串 ⇒ `#`）再哈希
 *   ⇒ 变量部分不会把同一崩溃拆成多个指纹 ⇒ 去重依然有效。
 */
export function computeFingerprint(
  signal: CrashSignal,
  errorName: string,
  stack: string | undefined,
  message?: string,
): string {
  const frames = (stack ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, 3)
    .map((line) => {
      // `at fn (file:///path/x.ts:12:3)` ⇒ 只留 `file:line`
      const m = line.match(/([^()\s]+):(\d+)(?::\d+)?\)?\s*$/);
      return m ? `${m[1]}:${m[2]}` : line.slice(0, 80);
    });
  const parts = [signal, String(errorName || 'Error'), ...frames];
  // ⭐ 无栈 ⇒ 补一段**归一化消息摘要**（哈希值，不含原文）。
  if (frames.length === 0 && message) {
    parts.push(messageDigest(message));
  }
  // ⭐ 稳定哈希（不依赖运行时的 crypto，浏览器/Node 都能跑）
  let hash = 5381;
  const raw = parts.join('|');
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  }
  return `${signal}-${hash.toString(36)}`;
}

/**
 * ⭐ 消息归一化（**只为算指纹**）：把「会变的部分」统统换成 `#`。
 *
 * | 原样 | 归一化 |
 *---|---|
 * | `failed at 12:03:45` | `failed at #:#:#` |
 * | `id 9f3ac1-…` | `id #` |
 * | `「我的年度总结」` | `#` |
 * | `port 5291` | `port #` |
 *
 * ⇒ 同一崩溃的**变量**变化不会拆散指纹；**真正不同**的错误仍会分开。
 */
export function normalizeForFingerprint(text: string): string {
  return String(text ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '#')
    .replace(/[「」『』“”"']([^「」『』“”"']*)[「」『』“”"']/g, '#')
    // ⭐ 数字（含单位 / 分隔符）：`12:03:45` / `1200ms` / `192.168.1.1` / `500` ⇒ 全是 `#`。
    //   ⚠️ 必须连**单位**一起吃掉，否则 `1200ms` 与 `980ms` 会分成两个指纹
    //   ⇒ 同一个崩溃被拆成 N 个 ⇒ 24h 去重失效 ⇒ 用户被轰炸。
    .replace(/\b\d+(?:[.,:_-]\d+)*[a-z%]{0,6}\b/gi, '#')
    .trim()
    .slice(0, 160);
}

/** ⭐ 消息摘要（**单向哈希** ⇒ 指纹不泄漏原文）。 */
export function messageDigest(message: string): string {
  const normalized = normalizeForFingerprint(message);
  let hash = 5381;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = ((hash << 5) + hash + normalized.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

// ── 脱敏 ────────────────────────────────────────────────────────────────

/** ⭐ 路径打码：`<用户>/ClawDao/projects/<应用>/…` ⇒ `<应用>/…` */
const PROJECT_PATH_PATTERN = /\/Users\/[^/\s"']+\/ClawDao\/projects\/([^/\s"']+)/g;
/** ⭐ 路径打码（其余）：`/Users/<用户>/…` ⇒ `~/…` */
const USER_HOME_PATTERN = /\/Users\/[^/\s"']+/g;
/** ⭐ 路径打码（Windows）：`C:\Users\<用户>\…` ⇒ `~\…` */
const WINDOWS_HOME_PATTERN = /[A-Za-z]:\\Users\\[^\\\s"']+/g;
/** ⭐ token / key 兜底（错误栈里偶尔会带 header）。 */
const SECRET_PATTERN = /(sk-|Bearer\s|lims_)[A-Za-z0-9_-]{8,}/g;

/** 单条 `message` 的长度上限。 */
export const MESSAGE_MAX_CHARS = 500;
/** 栈顶的字符上限。 */
export const STACK_MAX_CHARS = 4000;

/**
 * ⭐ **脱敏**（plan 083 §2 W2 的规则表）。
 *
 * | 规则 | 做法 |
 * |---|---|
 * | 路径打码到**项目级** | `/Users/<u>/ClawDao/projects/<app>/src/x.ts` ⇒ `<app>/src/x.ts`；`/Users/<u>/…` ⇒ `~/…` |
 * | token / key | `/(sk-\|Bearer \|lims_)[A-Za-z0-9_-]{8,}/g` ⇒ `***` |
 * | 长度 | `message` ≤ 500 字符、栈 ≤ 4000 字符 |
 *
 * ⚠️ **聊天正文 / 文件内容不是「删」出来的，是「结构上拿不到」**
 *   （字段表里没有 text / content / prompt 字段）—— 见 `crashBundle.ts`。
 */
export function redact(text: string | undefined | null): string {
  let out = String(text ?? '');
  out = out.replace(PROJECT_PATH_PATTERN, (_m, app: string) => `<${app}>`);
  out = out.replace(WINDOWS_HOME_PATTERN, '~');
  out = out.replace(USER_HOME_PATTERN, '~');
  out = out.replace(SECRET_PATTERN, '***');
  return out;
}

/** 截断（带省略标记，让人知道被截过）。 */
export function clamp(text: string, max: number): string {
  const s = String(text ?? '');
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}
