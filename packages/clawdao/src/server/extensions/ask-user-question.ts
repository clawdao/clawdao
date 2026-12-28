/**
 * ask-user-question — Pi extension registering the `ask_user_question`
 * tool (Plan 047 §2.3 + W8).
 *
 * Lets the LLM pause execution and ask the user to pick between 2-4
 * options via a Modal on the desktop. The decision point is the
 * single most important UX upgrade for the CEO task-decomposition
 * flow — without it, the agent has to guess at priorities and the
 * user only finds out the agent picked wrong when the work is done.
 *
 * Protocol:
 *   1. LLM calls `ask_user_question({ question, header, options, multiSelect })`
 *   2. Extension emits `{ kind: 'ask:user-question', payload }` over the
 *      ws bus → desktop renders the modal
 *   3. Extension awaits a per-call Promise stored in module-level Map
 *   4. User picks / cancels / writes "Other" / times out
 *   5. Desktop calls `/api/ask-user-question/answer` (Tauri command
 *      → WS bridge → invokes `submitAnswer(callId, answer)` here)
 *   6. Promise resolves → tool returns `text: "User selected: ..."`
 *
 * Race / failure semantics (Plan 047 §5):
 *   - 60s default timeout (`DEFAULT_TIMEOUT_MS`); timeout = fail-open
 *     ("User did not answer in time; proceeding with the recommended
 *     option") —— 措辞与 v1.0.33 的具名推荐项一致
 *   - AbortSignal from Pi SDK → resolve with `kind: 'cancelled'`
 *   - Submit arrives after timeout → silently ignored (Map.delete
 *     already happened)
 *   - WS bus emit throws → fail-open, no error surfaces to LLM
 *
 * ⭐⭐ v1.0.34 / plan 093 —— **两条改动**（真机 2026-11-06 事故）：
 *   ① **per-session 工厂**（`createAskUserQuestionExtension(sessionKey)`）：
 *      扩展闭包持有自己的 sessionKey ⇒ 弹窗**物理上**不会发到别的
 *      会话 topic。旧形态是运行时反查 `getApprovalContext()`（无参 =
 *      「最近活跃会话」）⇒ CEO 派工后被员工的 prompt 覆盖 ⇒ CEO 弹的
 *      窗发到了**员工任务会话**的 topic ⇒ **用户根本没看到**，超时后
 *      静默按推荐项继续（真机：白干了 51 分钟）。
 *   ② **`undeliverable` 这一态**：发出去但**没人订阅** ⇒ 不能把
 *      「用户没答」和「用户没看见」混为一谈 ⇒ 禁止静默采纳推荐项。
 *
 * Why the dedicated Map: Pi SDK's execute() is the only place we can
 * await, but it has no built-in mechanism for "block until external
 * event". A module-level Map<callId, Resolver> is the smallest thing
 * that works; one entry per in-flight question, GC'd on resolve.
 */
// v1.0.32 / plan 070 W5 —— key 形态的常量来源（唯一）。
import { CEO_OWNER_ID, LEGACY_EMPLOYEE_PREFIX } from '../session-identity';
// v1.0.37 / plan 147 —— 「员工任务会话 → 归属（发起会话 / 员工 / 应用）」的登记表。
import { lookupAskQuestionOrigin } from './ask-question-origin';
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
// v1.0.32 — per-prompt session context (set by pi-runtime.promptEmployee
// with entry.key before every prompt, same source approval-gate uses).
// ExtensionContext has NO sessionKey field, so without this the publish
// topic below was always the legacy `clawdao:employee:ceo` hardcode —
// wrong for every per-session CEO (`clawdao:ceo:<id>`) and employee
// (`clawdao:employee:<id>`) session, so the modal event landed on a
// topic nobody subscribes to.
//
// ⭐⭐ v1.0.34 / plan 093 —— **`getApprovalContext` 的 import 已删除**：
// 运行时反查（无参）拿到的是「最近活跃会话」，并发时会**认错** ⇒
// 弹窗发到别人的 topic（真机 2026-11-06）。
// ⇒ 现在 sessionKey 由 **per-session 工厂**闭包捕获（见文件末的
//   `createAskUserQuestionExtension`）⇒ 不再有任何运行时反查。

export const ASK_USER_QUESTION_TOOL_NAME = "ask_user_question";

/** v1.0.33 — default decision window. This is the ONE number both
 *  ends read: the sidecar arms its timer with it, and the event
 *  carries it to the Modal, which renders the same countdown. The old
 *  design hard-coded 60s in two files and relied on them staying
 *  equal; now the UI is told.
 *
 *  `0` means "wait forever" — see `AskUserQuestionArgs.timeoutMs`. */
export const DEFAULT_TIMEOUT_MS = 60 * 1000;

/**
 * v1.0.32 — pick the bus topic the modal event is published on. The
 * modal only fires if this equals the session's canonical key (the same
 * topic pi-runtime streams thinking/tool_call/token_usage on):
 *   - `entry.key` (via approval-state, set per-prompt by promptEmployee)
 *   - `ctx.sessionKey` — never populated by the SDK today, kept for
 *     forward-compat
 *   - legacy `clawdao:employee:ceo` — correct only for the old
 *     single-session CEO (employeeId = 'ceo'); previously ALWAYS taken,
 *     which stranded the event on a topic nobody subscribed to for
 *     per-session CEO (`clawdao:ceo:<id>`) and employee sessions.
 * Exported for unit tests (decision logic is the regression that left
 * the modal silent).
 */
export function resolveAskPublishTopic(
  approvalCtxSessionKey: string | undefined,
  ctxSessionKey: string | undefined,
): string {
  // ⭐ v1.0.32 / plan 070 W5 —— 兜底值用 identity 的**常量**（不再硬编码字符串）
  //   ⇒ 「key 的形态」只在 identity 一处定义。
  return approvalCtxSessionKey ?? ctxSessionKey ?? `${LEGACY_EMPLOYEE_PREFIX}${CEO_OWNER_ID}`;
}

export interface AskUserQuestionOption {
  label: string;
  description?: string;
  /** ASCII preview / mock-up shown beside the question (Plan 047 §2.3.3). */
  preview?: string;
  /** v1.0.33 — the option adopted when nobody answers in time. At most
   *  one per question; when absent, `options[0]` is the recommendation
   *  (the tool description instructs the model to order accordingly).
   *  The Modal badges it so the user can see what silence will pick. */
  recommended?: boolean;
}

export interface AskUserQuestionArgs {
  question: string;
  /** ≤ 12 chars (Plan 047 §7). */
  header?: string;
  /** 2..4 options. */
  options: AskUserQuestionOption[];
  /** false by default (Plan 047 §7 D-8). */
  multiSelect?: boolean;
  /**
   * v1.0.33 — how long the turn blocks waiting for an answer.
   *
   *   - omitted  → `DEFAULT_TIMEOUT_MS` (60s), then the recommended
   *     option is adopted automatically;
   *   - `0`      → block indefinitely. The turn does not proceed until
   *     the user actually answers. Use this for irreversible /
   *     destructive / costly decisions, where guessing is worse than
   *     waiting.
   *
   * Both the sidecar timer and the Modal countdown read this same
   * value, so the two can't drift (the v1.0.32 "弹窗反复出现" bug was
   * two independent 60s clocks in two files).
   */
  timeoutMs?: number;
}

export type AnswerPayload =
  | { kind: "options"; labels: string[] }
  | { kind: "custom"; text: string }
  | { kind: "cancelled" }
  | { kind: "timeout" }
  /**
   * ⭐⭐ v1.0.34 / plan 093 —— **弹窗没能送达任何客户端**。
   *
   * 为什么需要这一态：超时的默认语义是「按推荐项继续」（fail-open），
   * 而**这个默认可立在一个前提上：弹窗真的出现在用户眼前了**。
   * 一旦事件发到了没人订阅的 topic（认错会话 / 桌面端没开），
   * 「超时 ⇒ 用户选了推荐项」就是**假话** ⇒ 模型会拿着一个用户
   * 从未表达过的偏好继续干活（真机 2026-11-06：CEO 照着「精剪+字幕」
   * 剪了 51 分钟，而用户从头到尾没看过那个弹窗）。
   *
   * ⇒ 这一态**不是**「超时」，是「**没送到**」⇒ 模型必须换一种方式
   *   征询（普通文字），不能假装用户默认同意。
   */
  | { kind: "undeliverable" };

interface PendingQuestion {
  resolve: (a: AnswerPayload) => void;
  reject: (err: unknown) => void;
  /** Absent when `timeoutMs` is 0 — that question blocks forever. */
  timer?: ReturnType<typeof setTimeout>;
  sessionKey: string;
  /** ⭐ v1.0.37 / plan 147 —— 提问的会话（弹窗的第一个投递目标）。 */
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
  timeoutMs: number;
  createdAt: number;
  /** ⭐ plan 147 —— 第二投递目标（发起派工的 CEO 会话）。 */
  originSessionKey?: string;
  /** ⭐ plan 147 —— 归属的员工 / 应用（前端逐级定位用）。 */
  employeeId?: string;
  projectId?: string;
  projectPath?: string;
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 147 —— **待答问题清单**（前端拉取用）。
 *
 * ## 为什么需要它
 *
 * 弹窗事件只走**那一条会话**的 SSE ⇒ 用户不在那个会话就**收不到**
 * ⇒ 前端**不知道**有个问题等着回答 ⇒ 员工只能退化成「在正文里手写选项」
 * （真机 2026-11-24：员工明说「原因是弹窗没送到你那边」）。
 *
 * ⇒ 这里把「待答问题」变成一份**可拉取的清单** ⇒ 前端据此
 *   ① 在**员工 Tab / 应用分组 / 会话标题**上逐级显示「有问题需要回答」
 *   ② 把弹窗补画出来（复用同一个队列，不新增弹窗 UI）。
 */
export interface PendingQuestionView {
  callId: string;
  /** 提问所在的会话（员工任务会话）。 */
  sessionKey: string;
  /** 发起派工的 CEO 会话（= 第二投递目标）。 */
  originSessionKey?: string;
  employeeId?: string;
  projectId?: string;
  projectPath?: string;
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
  timeoutMs: number;
  createdAt: number;
  /** 到期时刻（毫秒时间戳）；`timeoutMs=0` ⇒ 无期限。 */
  expiresAt: number | null;
}

/** 待答问题清单（给 `GET /api/ask-user-question/pending`）。 */
export function listPendingQuestions(): PendingQuestionView[] {
  return [...pending.entries()].map(([callId, entry]) => ({
    callId,
    sessionKey: entry.sessionKey,
    ...(entry.originSessionKey ? { originSessionKey: entry.originSessionKey } : {}),
    ...(entry.employeeId ? { employeeId: entry.employeeId } : {}),
    ...(entry.projectId ? { projectId: entry.projectId } : {}),
    ...(entry.projectPath ? { projectPath: entry.projectPath } : {}),
    question: entry.question,
    ...(entry.header ? { header: entry.header } : {}),
    options: entry.options,
    multiSelect: entry.multiSelect,
    timeoutMs: entry.timeoutMs,
    createdAt: entry.createdAt,
    expiresAt: entry.timeoutMs > 0 ? entry.createdAt + entry.timeoutMs : null,
  }));
}

/**
 * v1.0.33 — the option the turn falls back to when the user doesn't
 * answer. An explicit `recommended: true` wins; otherwise the first
 * option is the recommendation. Exported for unit tests.
 */
export function pickRecommendedOption(args: AskUserQuestionArgs): AskUserQuestionOption {
  return args.options.find((o) => o.recommended === true) ?? args.options[0]!;
}

/** Module-level single source of truth for in-flight questions. One
 *  entry per active modal; deleted on resolve or timeout. */
const pending: Map<string, PendingQuestion> = new Map();

/**
 * Submit an answer for an in-flight question. Called by the Tauri
 * command `/api/ask-user-question/answer` (Plan 047 §2.3.2 WS bridge).
 * Returns true when the callId was found + resolved; false when the
 * question already timed out or never existed (idempotent — safe to
 * retry from a flaky WS).
 */
export function submitAnswer(callId: string, answer: AnswerPayload): boolean {
  const entry = pending.get(callId);
  if (!entry) return false;
  pending.delete(callId);
  if (entry.timer) clearTimeout(entry.timer);
  entry.resolve(answer);
  return true;
}

/** For tests / diagnostics: snapshot of current callIds. */
export function listPending(): string[] {
  return [...pending.keys()];
}

/** For tests: wipe state between cases. */
export function _resetPending(): void {
  for (const [, entry] of pending) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve({ kind: "cancelled" });
  }
  pending.clear();
}

/** For tests: seed a pending entry so submitAnswer can be exercised
 *  without spinning up the full Pi SDK execute() chain. The returned
 *  Promise resolves when submitAnswer() / timeout / reset is called. */
export function _seedPendingForTest(
  callId: string,
  sessionKey = `${LEGACY_EMPLOYEE_PREFIX}${CEO_OWNER_ID}`,
): Promise<AnswerPayload> {
  return new Promise<AnswerPayload>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.has(callId)) {
        pending.delete(callId);
        resolve({ kind: "timeout" });
      }
    }, DEFAULT_TIMEOUT_MS);
    pending.set(callId, {
      resolve,
      reject,
      timer,
      sessionKey,
      question: '',
      options: [],
      multiSelect: false,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      createdAt: Date.now(),
    });
  });
}

function contentBlocks(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function formatAnswer(args: AskUserQuestionArgs, answer: AnswerPayload): {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
} {
  let text: string;
  let detailKind: string;
  let labels: string[] | undefined;
  if (answer.kind === "options") {
    labels = answer.labels;
    if (args.multiSelect) {
      text = `User selected: ${answer.labels.join(", ")}`;
    } else {
      text = `User selected: ${answer.labels[0] ?? "(none)"}`;
    }
    detailKind = "options";
  } else if (answer.kind === "custom") {
    text = `User wrote: ${answer.text}`;
    detailKind = "custom";
  } else if (answer.kind === "timeout") {
    // v1.0.33 — name the option we adopted, instead of the old vague
    // "proceeding with default". That phrasing left the model to
    // improvise a default of its own, which is how a turn ran to
    // completion while the user was away and their answer arrived
    // after the fact, moot. Now the model gets a concrete branch to
    // follow, and the user's silence has a defined, pre-declared
    // meaning.
    const fallback = pickRecommendedOption(args);
    labels = [fallback.label];
    text = `User did not answer in time. Proceeding with the recommended option: ${fallback.label}`;
    detailKind = "timeout";
  } else if (answer.kind === "undeliverable") {
    // ⭐⭐ v1.0.34 / plan 093 —— 弹窗**没送达**（≠「用户没答」）。
    //
    // ⚠️ 这两种情况必须分开：
    //   超时   ⇒ 用户看了、没选 ⇒ 采纳推荐项是**预先声明过**的默认；
    //   没送达 ⇒ 用户**根本没看见** ⇒ 采纳推荐项 = **伪造用户的同意**。
    // 真机 2026-11-06：CEO 照着「精剪+中文字幕」白干了 51 分钟，
    // 而用户从头到尾没看过那个弹窗（事件发到了别的会话的 topic）。
    text =
      '弹窗未能送达用户（该会话没有活跃的桌面端连接，用户没有看到这个问题）。' +
      '请不要把用户的沉默当作默许：改用普通文字说明你需要拍板的那一点，' +
      '并停下来等用户回复；不要按任何"推荐项"继续执行。';
    detailKind = "undeliverable";
  } else {
    text = "User skipped this question.";
    detailKind = "cancelled";
  }
  return {
    content: [{ type: "text", text }],
    details: { kind: detailKind, ...(labels ? { labels } : {}) },
  };
}

/** Pure validation — exported for unit tests. */
export type AskUserQuestionValidationResult =
  | { ok: true; args: AskUserQuestionArgs }
  | { ok: false; code: string; error: string };

export function validateAskUserQuestionArgs(raw: unknown): AskUserQuestionValidationResult {
  if (!raw || typeof raw !== "object") {
    return { ok: false, code: "INVALID_ARGS", error: "ask_user_question 参数必须是对象" };
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.question !== "string" || r.question.trim().length === 0) {
    return { ok: false, code: "MISSING_QUESTION", error: "question 字段必须是非空字符串" };
  }
  if (!Array.isArray(r.options) || r.options.length < 2 || r.options.length > 4) {
    return { ok: false, code: "INVALID_OPTIONS", error: "options 必须是 2..4 个元素的数组" };
  }
  const options: AskUserQuestionOption[] = [];
  for (const [i, opt] of r.options.entries()) {
    if (!opt || typeof opt !== "object") {
      return { ok: false, code: "INVALID_OPTION", error: `options[${i}] 必须是对象` };
    }
    const o = opt as Record<string, unknown>;
    if (typeof o.label !== "string" || o.label.trim().length === 0) {
      return { ok: false, code: "INVALID_OPTION", error: `options[${i}].label 必须是非空字符串` };
    }
    const normalized: AskUserQuestionOption = { label: o.label };
    if (typeof o.description === "string") normalized.description = o.description;
    if (typeof o.preview === "string") normalized.preview = o.preview;
    if (o.recommended === true) normalized.recommended = true;
    options.push(normalized);
  }
  const args: AskUserQuestionArgs = {
    question: r.question,
    options,
    multiSelect: r.multiSelect === true,
  };
  if (typeof r.header === "string") {
    if (r.header.length > 12) {
      return { ok: false, code: "HEADER_TOO_LONG", error: "header 最长 12 字符" };
    }
    args.header = r.header;
  }
  // v1.0.33 — decision window. 0 is legal and means "block forever".
  if (r.timeoutMs !== undefined) {
    if (typeof r.timeoutMs !== "number" || !Number.isFinite(r.timeoutMs) || r.timeoutMs < 0) {
      return { ok: false, code: "INVALID_TIMEOUT", error: "timeoutMs 必须是非负有限数（0 = 一直等）" };
    }
    args.timeoutMs = r.timeoutMs;
  }
  return { ok: true, args };
}

/** Lazy bus loader — same pattern as auto-compact.ts / pi-runtime.ts. */
type BusPublisher = (sessionKey: string, event: unknown) => void;
type BusSubscriberCounter = (topic: string) => number;
function getBus(): BusPublisher | undefined {
  try {
    const mod = require("../ws-bus") as { busPublish: BusPublisher };
    return mod.busPublish;
  } catch {
    return undefined;
  }
}

/**
 * ⭐⭐ v1.0.34 / plan 093 —— 这个 topic 上**有没有人订阅**。
 *
 * 「有没有人订阅」是「弹窗能不能被看到」的**唯一**可判定信号：
 * 桌面端对每个会话 topic 持有一条常驻 SSE（`services/agent-events.ts`），
 * ⇒ 订阅数 0 ⇒ **没有人能收到这个弹窗** ⇒ 用户不可能回答它。
 *
 * ⚠️ 返回 `-1` 表示**测不出来**（旧 sidecar / bus 加载失败）⇒
 *   这种情况**保持旧行为**（不阻断、不改口径）—— 宁可少说，也不要
 *   在测不出来的时候瞎断言「没人收」。
 */
function getSubscriberCount(topic: string): number {
  try {
    const mod = require("../ws-bus") as { busGetSubscriberCount?: BusSubscriberCounter };
    if (typeof mod.busGetSubscriberCount !== "function") return -1;
    const n = mod.busGetSubscriberCount(topic);
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : -1;
  } catch {
    return -1;
  }
}

/**
 * ⭐ v1.0.32 / plan 071 —— **可编程入口**（派工冲突阶梯要用它征询用户）。
 *
 * 与工具的 `execute()` **同一套实现**（同一份 pending Map、同一个 bus 事件、
 * 同一个超时语义）⇒ 不会出现「工具能问、代码不能问」的两套行为。
 *
 * 为什么派工需要它：用户的应用 A 与目标员工的常驻应用 B 冲突时，
 * 阶梯 ② 要**问用户**「在 A 执行 / 临时编排 / 在 B 执行」——
 * 而这条问询发生在**工具执行过程中**，不是模型主动调工具 ⇒ 只能编程调。
 */
export async function askUserQuestion(
  args: AskUserQuestionArgs,
  opts: { toolCallId: string; sessionKey: string; signal?: AbortSignal },
): Promise<AnswerPayload> {
  const { toolCallId, sessionKey, signal } = opts;
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // ⭐⭐⭐ v1.0.37 / plan 147 —— **投递目标不止一个**。
  //
  // 弹窗默认发到「提问所在的会话」—— 但那是**员工任务会话**，
  // 而桌面端只为**当前打开的会话**持有 SSE ⇒ 用户不在那个会话时
  // **根本收不到**（真机 2026-11-24：员工明说「弹窗没送到你那边」，
  // 只好把 A/B/C 选项手写进正文 ⇒ 用户看不到）。
  //
  // ⇒ 再投一份到「发起这次派工的 CEO 会话」—— 用户多半正开着它。
  //   ⭐ 同一个 `callId` ⇒ 前端按 callId 去重 ⇒ **不会弹两次**。
  const origin = lookupAskQuestionOrigin(sessionKey);
  const targets = origin?.originSessionKey && origin.originSessionKey !== sessionKey
    ? [sessionKey, origin.originSessionKey]
    : [sessionKey];

  const bus = getBus();
  // ponytail: emit FIRST so the modal renders before any await —
  // the user might pick before our Promise is even constructed, and we
  // don't want a race where submit arrives but Map is empty.
  if (bus) {
    for (const target of targets) {
      try {
        bus(target, {
          kind: "ask:user-question",
          payload: {
            callId: toolCallId,
            sessionKey,
            question: args.question,
            header: args.header,
            options: args.options,
            multiSelect: args.multiSelect === true,
            timeoutMs,
            publishedAt: Date.now(),
          },
        });
      } catch (err) {
        console.warn(`[ask-user-question] bus emit failed (${target}):`, err);
      }
    }
  }

  // ⭐⭐ v1.0.34 / plan 093 —— **这个弹窗有人能看见吗？**
  //
  // 发出去 ≠ 有人收。桌面端对每个会话 topic 持有一条常驻 SSE ⇒
  // 订阅数 0 ⇒ 用户不可能看到 ⇒ 「等用户回答」是**等不到的**。
  //
  // ⚠️ 真机 2026-11-06：事件被发到了**另一个会话**的 topic（认错会话）
  //   ⇒ 这个 topic 上订阅数为 0 ⇒ 弹窗 120s 后静默超时 ⇒ 模型按推荐项
  //   继续 ⇒ 用户全程不知情。
  //
  // ⭐⭐⭐ plan 147 —— 判定改为「**任一投递目标**有人订阅」
  //   （旧实现只看提问会话 ⇒ 员工会话没人订阅 ⇒ 直接判「未送达」
  //   ⇒ 哪怕发起会话正开着也白搭 —— 这正是真机 2026-11-24 的病根）。
  const delivered = targets.some((t) => getSubscriberCount(t) !== 0);
  if (!delivered) {
    console.warn(
      `[ask-user-question] 弹窗已发布到 ${targets.join(', ')}，但这些 topic 都没有活跃订阅者 ` +
      `⇒ 用户看不到 ⇒ 不会按推荐项静默继续`,
    );
    // ⭐ 必须确认的决策（timeoutMs: 0）⇒ 死等一个**永远不会来的回答**
    //   比立刻说「问不到」更糟 ⇒ 立刻回「未送达」，让模型改用文字征询。
    if (timeoutMs === 0) {
      return { kind: "undeliverable" };
    }
  }

  // Build the resolver BEFORE we await, so submit() arriving in the
  // microtask gap still finds the entry.
  return await new Promise<AnswerPayload>((resolve, reject) => {
    // `timeoutMs: 0` arms no timer at all: the caller blocks on this
    // Promise until the user answers or the SDK aborts the turn.
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (pending.has(toolCallId)) {
            pending.delete(toolCallId);
            // ⭐ v1.0.34 / plan 093 —— 超时的那一刻**再查一次**订阅数：
            //   用户可能刚好在这期间连上了（桌面端重开）⇒ 那就是真的超时
            //   （用户看了没选）⇒ 采纳推荐项合法；
            //   仍然没人 ⇒ 是「没送达」⇒ 不能伪造用户的同意。
            // ⭐ plan 147 —— 同样按「任一投递目标」判定。
            const stillDelivered = targets.some((t) => getSubscriberCount(t) !== 0);
            resolve({ kind: stillDelivered ? "timeout" : "undeliverable" });
          }
        }, timeoutMs)
      : undefined;

    // Hook the SDK's abort signal (user cancelled turn, /compact,
    // session restart, etc.) — Plan 047 §7 D-9.
    if (signal) {
      const onAbort = () => {
        if (pending.has(toolCallId)) {
          pending.delete(toolCallId);
          if (timer) clearTimeout(timer);
          resolve({ kind: "cancelled" });
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    pending.set(toolCallId, {
      resolve,
      reject,
      timer,
      sessionKey,
      question: args.question,
      ...(args.header ? { header: args.header } : {}),
      options: args.options,
      multiSelect: args.multiSelect === true,
      timeoutMs,
      createdAt: Date.now(),
      ...(origin?.originSessionKey ? { originSessionKey: origin.originSessionKey } : {}),
      ...(origin?.employeeId ? { employeeId: origin.employeeId } : {}),
      ...(origin?.projectId ? { projectId: origin.projectId } : {}),
      ...(origin?.projectPath ? { projectPath: origin.projectPath } : {}),
    });
  });
}

/**
 * ⭐⭐ v1.0.34 / plan 093 —— **per-session 工厂**。
 *
 * 为什么必须 per-session：扩展要知道自己属于哪个会话（弹窗发到哪个
 * bus topic，桌面端才收得到）。旧形态是「裸扩展 + 运行时反查
 * `getApprovalContext()`」⇒ 反查到的是「**最近活跃会话**」⇒ 并发
 * 场景下会认错（真机 2026-11-06 的「弹窗没真弹出」）。
 *
 * ⇒ 与 `createApprovalGateExtension(sessionKey)` /
 *   `createDispatchFirstGateExtension(sessionKey, …)` 保持**同一形态**：
 *   pi-runtime 建会话时把 sessionKey 传进来 ⇒ 闭包捕获 ⇒ 物理上不会认错。
 */
export function createAskUserQuestionExtension(ownSessionKey: string) {
  return function askUserQuestionExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: ASK_USER_QUESTION_TOOL_NAME,
    label: "Ask User Question",
    description:
      "Pause execution and ask the user to pick between 2-4 options via a Modal.\n" +
      "The turn BLOCKS until the user answers, cancels, or the timeout fires —\n" +
      "nothing downstream runs while the question is open.\n" +
      "ALWAYS mark one option `recommended: true` (or put it first). On timeout\n" +
      "that option is adopted automatically and reported back to you, so the\n" +
      "silence of a user who walked away still lands on a choice you declared\n" +
      "up front rather than one you improvise later.\n" +
      "Set `timeoutMs: 0` when the decision must NOT be made without the user —\n" +
      "irreversible, destructive, or costly steps (deleting data, spending\n" +
      "money, publishing, overwriting finished work). Waiting is then the\n" +
      "correct outcome: the turn stays blocked until the user actually answers.\n" +
      "NEVER use a timeout for those; never guess them yourself either.\n" +
      "For ordinary, reversible choices (direction / style / priority) use the\n" +
      "default timeout: after it elapses the recommended option is adopted and\n" +
      "you continue with it — but you still wait out the full timeout, you do\n" +
      "not pre-select anything yourself.\n" +
      "USE for decision points where:\n" +
      "  - Multiple viable approaches exist (priority / style / scope)\n" +
      "  - User preference is ambiguous\n" +
      "  - Cross-employee / cross-module coordination needs explicit choice\n" +
      "DO NOT use for: factual clarifications, single-answer technical decisions.\n" +
      "Max 4 options; header ≤ 12 chars; one question per call.",
    promptSnippet: "ask_user_question · 对用户弹 Modal 收集决策 (2-4 选项)",
    parameters: Type.Object({
      question: Type.String({ description: "要问用户的问题" }),
      header: Type.Optional(
        Type.String({ maxLength: 12, description: "短标签（≤12 字符）" }),
      ),
      options: Type.Array(
        Type.Object({
          label: Type.String({ description: "按钮标签" }),
          description: Type.Optional(Type.String({ description: "tooltip / 提示" })),
          preview: Type.Optional(
            Type.String({ description: "可选 ASCII preview（显示在问题右侧）" }),
          ),
          recommended: Type.Optional(
            Type.Boolean({
              description:
                "超时自动采纳的选项。每个问题应当有一个（缺省时取第一个）。"
                + "用户界面会标出它，让用户知道不回答会选哪个。",
            }),
          ),
        }),
        { minItems: 2, maxItems: 4 },
      ),
      multiSelect: Type.Optional(Type.Boolean({ description: "是否允许多选" })),
      timeoutMs: Type.Optional(
        Type.Number({
          minimum: 0,
          description:
            "等待用户回答的毫秒数，默认 60000。传 0 = 一直等，直到用户回答，"
            + "用于不可逆 / 破坏性 / 花钱的决策。",
        }),
      ),
    }),
    async execute(toolCallId, params, signal, _onUpdate, _ctx) {
      const validated = validateAskUserQuestionArgs(params);
      if (!validated.ok) {
        return {
          ...contentBlocks(JSON.stringify({ ok: false, code: validated.code, error: validated.error })),
          details: { error: true, code: validated.code, message: validated.error },
        };
      }
      const args = validated.args;
      // ⭐⭐ v1.0.34 / plan 093 —— **用闭包里的 sessionKey**，不再运行时反查。
      //
      // ⛔ 旧写法 `getApprovalContext()`（无参）= 「**最近活跃会话**」
      //   ⇒ 并发场景下它指向的是**另一个**会话（真机 2026-11-06：
      //   CEO 派工给 Jobs 后，Jobs 的 prompt 把 lastActiveSessionKey
      //   改成了 Jobs 的任务会话 ⇒ CEO 紧接着弹的窗发到了 Jobs 的
      //   topic ⇒ **用户根本没看到**，120s 后静默按推荐项继续）。
      //
      // ✅ 现在：扩展是 **per-session 工厂**（与 `createApprovalGateExtension`
      //   / `createDispatchFirstGateExtension` 同一形态）⇒ sessionKey 由
      //   pi-runtime 在**建会话时**闭包捕获 ⇒ 物理上不可能认错。
      const topic = resolveAskPublishTopic(
        ownSessionKey,
        (_ctx as { sessionKey?: string } | undefined)?.sessionKey,
      );

      // ⭐ v1.0.32 / plan 071 —— 实现抽到 `askUserQuestion()`（可编程入口）。
      //   派工的冲突阶梯要在**工具执行过程中**问用户 ⇒ 不能让模型自己调工具。
      const answer = await askUserQuestion(args, { toolCallId, sessionKey: topic, signal });
      return formatAnswer(args, answer);
    },
  });
  };
}

export default createAskUserQuestionExtension;