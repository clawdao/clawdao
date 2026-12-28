/**
 * services/telemetry/crashBundle.ts —— v1.0.34 / plan 083 / W2
 *
 * ⭐ **唯一**的序列化函数（字段白名单 + 脱敏）。
 *
 * ── 为什么是「白名单」而不是「黑名单」────────────────────────────────────
 *   黑名单（「抓全部再删敏感字段」）在**字段增加时默默泄漏**；
 *   白名单在字段增加时**默默丢信息**（安全得多，且丢了能立刻发现）。
 *   ⇒ 这里用白名单，并由守卫对**键集合**逐字断言（plan 083 §3 A8）。
 *
 * ── 结构上拿不到的东西（不是「删」，是「没有这个字段」）──────────────────
 *   · 聊天正文 / 文件内容 / 提示词 / 用户输入
 *   · 员工 id / 会话 id / 用户 id（只保留**角色**与**工具名**）
 *
 * @module services/telemetry/crashBundle
 */
import {
  clamp,
  computeFingerprint,
  MESSAGE_MAX_CHARS,
  redact,
  STACK_MAX_CHARS,
  type CrashSignal,
} from './crashSignals';
import type { CrashContextSnapshot } from './crashContext';

/**
 * ⭐ bundle 的**版本号**（结构变了要 +1 ⇒ 老数据可辨）。
 *
 * v1.0.35 / plan 131 ⇒ **v2**：新增 `context` 段（操作位置）+ `error` 段补全
 * （来源 / 行列号 / 拒绝原因形态）+ `app` 段修正（`arch` 归位 + UA / 区域）。
 */
export const CRASH_BUNDLE_SCHEMA_VERSION = 2;

/** 应用信息（**不含** token、不含路径）。 */
export interface CrashAppInfo {
  version: string;
  buildTime?: string;
  platform: string;
  /**
   * ⭐ v1.0.35 / plan 131 —— **真实架构**（`arm64` / `x86_64` / `unknown`）。
   *
   * ⚠️ v1.0.34 之前这里塞的是 `navigator.userAgent`（**整条 UA 字符串**）——
   *   字段名与内容对不上 ⇒ 排查时以为拿到的是架构，其实是 UA。
   *   ⇒ 现在 UA 归位到 {@link CrashAppInfo.userAgent}。
   */
  arch: string;
  /** 完整 UA（截断）。 */
  userAgent?: string;
  /** 语言（如 `zh-CN`）。 */
  locale?: string;
  /** 时区（如 `Asia/Shanghai`）。 */
  timezone?: string;
  /** 屏幕尺寸。 */
  screen?: { width: number; height: number };
  /** 视口尺寸。 */
  viewport?: { width: number; height: number };
  isDev: boolean;
  /** 只有端口号（不含 token）。 */
  gatewayPort: number;
}

/** 错误信息（脱敏后）。 */
export interface CrashErrorInfo {
  name: string;
  message: string;
  /** 只留前 20 帧。 */
  stackTop: string;
  /** 只留前 10 帧。 */
  componentStackTop?: string;
  /**
   * ⭐ v1.0.35 / plan 131 —— **来源**（`window.onerror` / `unhandledrejection` /
   *   `react-boundary` / …）⇒ 区分「同一处代码的三种触发路径」。
   */
  source?: string;
  /** ⭐ `window.onerror` 的源文件（**只有它有**）。 */
  filename?: string;
  /** ⭐ 源文件行号。 */
  lineno?: number;
  /** ⭐ 源文件列号。 */
  colno?: number;
  /**
   * ⭐ v1.0.35 / plan 131 —— 拒绝原因的**形态**
   *   （`Error` / `string` / `object` / `null` / `undefined`）。
   *   ⭐ Tauri 的 ACL 拒绝抛的是**字符串** ⇒ 没有栈 ⇒ 旧报告里 `stackTop` 是空的，
   *   连「出错了」都看不出形态 ⇒ 这一栏是「无栈崩溃」的第一手证据。
   */
  reasonKind?: string;
  /** ⭐ 非 Error 时的原因原文（脱敏 + 截断）。 */
  rawReason?: string;
}

/** 本回合摘要（**不含任何文本**）。 */
export interface CrashTurnInfo {
  /** 只保留角色，不传 sessionKey / employeeId（那是身份信息）。 */
  sessionKind: 'ceo' | 'employee';
  steps: number;
  durationMs: number;
  /** 工具**名字**计数（bash / read / write…）。 */
  toolNameCounts: Record<string, number>;
  outcome: string;
}

/** 审批相关（E6 专用）。 */
export interface CrashApprovalInfo {
  streak: number;
  lastToolName?: string;
}

/** ⭐ **上报体的形状**（白名单）。 */
export interface CrashBundle {
  /** 指纹（用于去重；**不参与**上报内容判断）。 */
  fingerprint: string;
  schemaVersion: number;
  signal: CrashSignal;
  occurredAt: string;
  app: CrashAppInfo;
  error?: CrashErrorInfo;
  /** 最近 N 条 bus_events 的**类型分布**（只计数，不含 payload、不含 topic）。 */
  busTypeCounts: Record<string, number>;
  turn?: CrashTurnInfo;
  approval?: CrashApprovalInfo;
  /**
   * ⭐ v1.0.35 / plan 131 —— **操作位置**（用户当时在哪、点了什么、
   *   当时开着哪些弹窗、出错前打过什么日志）。
   *
   * ⚠️ 这一段是「崩溃报告能不能自己讲清楚」的关键：
   *   v1.0.34 的报告里**没有任何位置信息** ⇒ 每条都要回头问用户。
   */
  context?: CrashContextSnapshot & {
    /** 用户在提交弹窗里写的复现描述（**只有用户自己填了才有**）。 */
    userDescription?: string;
    /** 用户主动附的截图（data URL，**只有用户点了「附加截图」才有**）。 */
    screenshot?: string;
  };
}

/** 构建 bundle 时的输入（**调用方给什么就采什么**，没有的字段就不出现）。 */
export interface CrashBundleInput {
  signal: CrashSignal;
  occurredAt?: string;
  app: CrashAppInfo;
  error?: {
    name?: string;
    message?: string;
    stack?: string;
    componentStack?: string;
    /** v1.0.35 —— 来源。 */
    source?: string;
    /** v1.0.35 —— `window.onerror` 的源文件 / 行列号。 */
    filename?: string;
    lineno?: number;
    colno?: number;
    /** v1.0.35 —— 拒绝原因的形态。 */
    reasonKind?: string;
    /** v1.0.35 —— 非 Error 时的原因原文。 */
    rawReason?: string;
  };
  busTypeCounts?: Record<string, number>;
  turn?: CrashTurnInfo;
  approval?: CrashApprovalInfo;
  /** v1.0.35 —— 操作位置。 */
  context?: CrashBundle['context'];
}

/** 栈里最多留几帧。 */
const STACK_FRAMES = 20;
/** 组件栈里最多留几帧。 */
const COMPONENT_STACK_FRAMES = 10;

/**
 * ⭐ **唯一**的序列化函数。
 *
 * ⚠️ 指纹在**这里**算（不是调用方）⇒ 指纹与内容**同源** ⇒
 *   不会出现「内容变了但指纹没变」的错配。
 */
export function buildCrashBundle(input: CrashBundleInput): CrashBundle {
  const errorName = String(input.error?.name ?? 'Error');
  const stack = input.error?.stack;
  const message = input.error?.message ?? '';
  // ⭐ v1.0.35 —— 无栈时把消息摘要喂进指纹（否则所有无栈拒绝撞成一个指纹）。
  const fingerprint = computeFingerprint(input.signal, errorName, stack, message);

  const bundle: CrashBundle = {
    fingerprint,
    schemaVersion: CRASH_BUNDLE_SCHEMA_VERSION,
    signal: input.signal,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    app: {
      version: String(input.app?.version ?? 'unknown'),
      ...(input.app?.buildTime ? { buildTime: String(input.app.buildTime) } : {}),
      platform: String(input.app?.platform ?? 'unknown'),
      arch: String(input.app?.arch ?? 'unknown'),
      ...(input.app?.userAgent ? { userAgent: clamp(String(input.app.userAgent), 200) } : {}),
      ...(input.app?.locale ? { locale: String(input.app.locale).slice(0, 32) } : {}),
      ...(input.app?.timezone ? { timezone: String(input.app.timezone).slice(0, 64) } : {}),
      ...(input.app?.screen
        ? {
            screen: {
              width: Number(input.app.screen.width ?? 0),
              height: Number(input.app.screen.height ?? 0),
            },
          }
        : {}),
      ...(input.app?.viewport
        ? {
            viewport: {
              width: Number(input.app.viewport.width ?? 0),
              height: Number(input.app.viewport.height ?? 0),
            },
          }
        : {}),
      isDev: Boolean(input.app?.isDev),
      gatewayPort: Number(input.app?.gatewayPort ?? 0),
    },
    busTypeCounts: sanitizeCounts(input.busTypeCounts),
  };

  if (input.error) {
    bundle.error = {
      name: redact(errorName),
      message: clamp(redact(message), MESSAGE_MAX_CHARS),
      stackTop: clamp(redact(takeFrames(stack, STACK_FRAMES)), STACK_MAX_CHARS),
      ...(input.error.componentStack
        ? {
            componentStackTop: clamp(
              redact(takeFrames(input.error.componentStack, COMPONENT_STACK_FRAMES)),
              STACK_MAX_CHARS,
            ),
          }
        : {}),
      ...(input.error.source ? { source: String(input.error.source).slice(0, 40) } : {}),
      ...(input.error.filename
        ? { filename: clamp(redact(String(input.error.filename)), 200) }
        : {}),
      ...(typeof input.error.lineno === 'number' && Number.isFinite(input.error.lineno)
        ? { lineno: input.error.lineno }
        : {}),
      ...(typeof input.error.colno === 'number' && Number.isFinite(input.error.colno)
        ? { colno: input.error.colno }
        : {}),
      ...(input.error.reasonKind ? { reasonKind: String(input.error.reasonKind).slice(0, 24) } : {}),
      ...(input.error.rawReason
        ? { rawReason: clamp(redact(String(input.error.rawReason)), MESSAGE_MAX_CHARS) }
        : {}),
    };
  }

  if (input.turn) {
    bundle.turn = {
      sessionKind: input.turn.sessionKind === 'ceo' ? 'ceo' : 'employee',
      steps: Number(input.turn.steps ?? 0),
      durationMs: Number(input.turn.durationMs ?? 0),
      toolNameCounts: sanitizeCounts(input.turn.toolNameCounts),
      outcome: String(input.turn.outcome ?? 'unknown'),
    };
  }

  if (input.approval) {
    bundle.approval = {
      streak: Number(input.approval.streak ?? 0),
      ...(input.approval.lastToolName
        ? { lastToolName: String(input.approval.lastToolName) }
        : {}),
    };
  }

  if (input.context) {
    bundle.context = sanitizeContext(input.context);
  }

  return bundle;
}

/**
 * ⭐ 上下文清洗（plan 131 W2）。
 *
 * - 日志 / 描述：**再脱敏一次**（采集侧已脱敏，这里是第二道闸）。
 * - 截图：data URL，**原样保留**（用户主动附的）⇒ 但限长，避免撑爆落盘。
 * - 计数表：走 `sanitizeCounts`（最多 50 项）。
 */
function sanitizeContext(context: NonNullable<CrashBundle['context']>): NonNullable<CrashBundle['context']> {
  const out: NonNullable<CrashBundle['context']> = {};
  if (context.view) out.view = String(context.view).slice(0, 40);
  if (context.route) out.route = String(context.route).slice(0, 120);
  if (context.origin) out.origin = String(context.origin).slice(0, 80);
  if (typeof context.isTauri === 'boolean') out.isTauri = context.isTauri;
  if (context.lastAction) out.lastAction = sanitizeAction(context.lastAction);
  if (context.recentActions?.length) {
    out.recentActions = context.recentActions.slice(0, 8).map(sanitizeAction);
  }
  if (context.recentLogs?.length) {
    out.recentLogs = context.recentLogs.slice(0, 12).map((entry) => ({
      level: entry.level,
      message: clamp(redact(String(entry.message ?? '')), 200),
      at: String(entry.at ?? ''),
    }));
  }
  if (context.busTypeCounts) out.busTypeCounts = sanitizeCounts(context.busTypeCounts);
  if (context.openDialogs?.length) {
    out.openDialogs = context.openDialogs.slice(0, 6).map((d) => String(d).slice(0, 40));
  }
  if (context.userDescription) {
    out.userDescription = clamp(redact(String(context.userDescription)), 2000);
  }
  if (context.screenshot) {
    out.screenshot = String(context.screenshot).slice(0, 1_500_000);
  }
  return out;
}

/** 单条操作身份清洗（**字段白名单**：多余字段直接丢掉）。 */
function sanitizeAction(action: NonNullable<CrashContextSnapshot['lastAction']>): NonNullable<CrashContextSnapshot['lastAction']> {
  return {
    kind: action.kind,
    tag: String(action.tag ?? '').slice(0, 24),
    ...(action.role ? { role: String(action.role).slice(0, 32) } : {}),
    ...(action.testId ? { testId: String(action.testId).slice(0, 64) } : {}),
    ...(action.path ? { path: String(action.path).slice(0, 160) } : {}),
    ...(action.labelSource ? { labelSource: action.labelSource } : {}),
    at: String(action.at ?? ''),
  };
}

/**
 * ⭐ 键集合快照（守卫 G2 用）。
 *
 * ⚠️ **这个函数本身就是守卫的一部分** —— 新增字段时它会**立刻**变，
 *   逼着人回头更新快照 ⇒ 「以后有人顺手把正文塞进 bundle」会被抓住。
 */
export function crashBundleKeys(): string[] {
  return [
    'app',
    'approval',
    'busTypeCounts',
    'context',
    'error',
    'fingerprint',
    'occurredAt',
    'schemaVersion',
    'signal',
    'turn',
  ].sort();
}

/** 计数表清洗：只留数字，最多 50 项（防止一张表塞爆 bundle）。 */
function sanitizeCounts(counts: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!counts) return out;
  for (const [key, value] of Object.entries(counts).slice(0, 50)) {
    const n = Number(value);
    if (Number.isFinite(n)) out[String(key).slice(0, 64)] = n;
  }
  return out;
}

/** 取前 N 帧（栈形如 `\n    at fn (...)`）。 */
function takeFrames(stack: string | undefined, max: number): string {
  return String(stack ?? '')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .slice(0, max)
    .join('\n');
}
