/**
 * ask-user-question.test.ts — Plan 047 W8 coverage.
 *
 * 1. validateAskUserQuestionArgs — happy path
 * 2. validateAskUserQuestionArgs — rejects 1 option / 5 options
 * 3. validateAskUserQuestionArgs — header > 12 chars rejected
 * 4. validateAskUserQuestionArgs — non-string question rejected
 * 5. submitAnswer — resolves when callId present (via _seedPendingForTest)
 * 6. submitAnswer — returns false when callId missing (idempotent retry)
 * 7. _resetPending — cancels all in-flight
 * 8. v1.0.32 (hotfix) — DEFAULT_TIMEOUT_MS aligned with UI 60s
 *    (AskUserQuestionModal.tsx:UI_AUTO_DISMISS_MS). Mismatched timeouts
 *    are the root cause of the "弹窗反复出现" bug: sidecar resolves
 *    earlier than the modal knows to close.
 */
import { describe, expect, test } from "bun:test";
import {
  _resetPending,
  _seedPendingForTest,
  ASK_USER_QUESTION_TOOL_NAME,
  DEFAULT_TIMEOUT_MS,
  listPending,
  pickRecommendedOption,
  resolveAskPublishTopic,
  submitAnswer,
  validateAskUserQuestionArgs,
} from "../extensions/ask-user-question";
// v1.0.32 — publish-topic regression coverage. The ask modal only fires
// if the `kind: 'ask:user-question'` event lands on the SAME bus topic
// the session stream uses (entry.key). Previously the extension
// hardcoded the legacy `clawdao:employee:ceo` fallback (ExtensionContext
// carries no sessionKey), which left the event on a topic nobody
// subscribes to for per-session CEO / employee sessions.

describe("validateAskUserQuestionArgs", () => {
  test("1. happy path with all fields", () => {
    const r = validateAskUserQuestionArgs({
      question: "Pick priority?",
      header: "优先级",
      options: [
        { label: "A", description: "alpha" },
        { label: "B", preview: "..." },
        { label: "C" },
      ],
      multiSelect: true,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.args.question).toBe("Pick priority?");
      expect(r.args.header).toBe("优先级");
      expect(r.args.options.length).toBe(3);
      expect(r.args.multiSelect).toBe(true);
    }
  });

  test("2a. rejects 1 option", () => {
    const r = validateAskUserQuestionArgs({
      question: "?",
      options: [{ label: "only" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_OPTIONS");
  });

  test("2b. rejects 5 options", () => {
    const r = validateAskUserQuestionArgs({
      question: "?",
      options: [
        { label: "1" },
        { label: "2" },
        { label: "3" },
        { label: "4" },
        { label: "5" },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_OPTIONS");
  });

  test("3. rejects header > 12 chars", () => {
    const r = validateAskUserQuestionArgs({
      question: "?",
      header: "this header is too long",
      options: [{ label: "A" }, { label: "B" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("HEADER_TOO_LONG");
  });

  test("4. rejects non-string question", () => {
    const r = validateAskUserQuestionArgs({
      question: 42,
      options: [{ label: "A" }, { label: "B" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MISSING_QUESTION");
  });

  test("4b. rejects null/undefined args", () => {
    expect(validateAskUserQuestionArgs(null).ok).toBe(false);
    expect(validateAskUserQuestionArgs(undefined).ok).toBe(false);
  });

  test("4c. rejects empty option label", () => {
    const r = validateAskUserQuestionArgs({
      question: "?",
      options: [{ label: "" }, { label: "B" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_OPTION");
  });
});

describe("submitAnswer", () => {
  test("5. resolves pending entry", async () => {
    _resetPending();
    const callId = "test-1";
    const pending = _seedPendingForTest(callId);
    expect(listPending()).toContain(callId);
    const ok = submitAnswer(callId, { kind: "options", labels: ["A", "B"] });
    expect(ok).toBe(true);
    const answer = await pending;
    expect(answer).toEqual({ kind: "options", labels: ["A", "B"] });
    expect(listPending()).not.toContain(callId);
  });

  test("6. returns false when callId missing (idempotent)", () => {
    _resetPending();
    expect(submitAnswer("never-registered", { kind: "options", labels: ["A"] })).toBe(false);
  });
});

describe("listPending", () => {
  test("7. _resetPending cancels + empties", () => {
    _resetPending();
    expect(listPending().length).toBe(0);
  });
});

describe("tool name", () => {
  test("exports stable identifier", () => {
    expect(ASK_USER_QUESTION_TOOL_NAME).toBe("ask_user_question");
  });
});

// ── v1.0.32: publish-topic regression ───────────────────────────────────

describe("resolveAskPublishTopic (v1.0.32)", () => {
  // The ask modal only fires if the event lands on the SAME bus topic as
  // the session stream (entry.key). Before v1.0.32 the extension took the
  // `ctx.sessionKey` fallback (never set by the SDK) → always the legacy
  // `clawdao:employee:ceo` hardcode, which is a topic nobody subscribes
  // to for per-session CEO (`clawdao:ceo:<id>`) / employee sessions.

  test("8. per-session CEO: uses the approval-context session key", () => {
    expect(
      resolveAskPublishTopic("clawdao:ceo:sess-1", undefined),
    ).toBe("clawdao:ceo:sess-1");
    expect(
      resolveAskPublishTopic("clawdao:ceo:sess-1", "clawdao:employee:ceo"),
    ).toBe("clawdao:ceo:sess-1");
  });

  test("9. employee session: uses the approval-context employee key", () => {
    expect(
      resolveAskPublishTopic("clawdao:employee:alex", undefined),
    ).toBe("clawdao:employee:alex");
  });

  test("10. no approval context (headless / no active turn): legacy fallback only", () => {
    expect(resolveAskPublishTopic(undefined, undefined)).toBe("clawdao:employee:ceo");
  });
});

// ── v1.0.32 (hotfix): sidecar timeout alignment ─────────────────────────

describe("DEFAULT_TIMEOUT_MS (v1.0.32 hotfix)", () => {
  // v1.0.33 stopped relying on the Modal's constant matching this one:
  // the value is now shipped to the UI on the event (`payload.timeoutMs`),
  // so there is a single source. What remains worth pinning is that the
  // default is still a sane, positive decision window.
  test("11. sidecar timeout equals 60s", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(60 * 1000);
  });

  test("12. timeout value is a positive finite number (sanity)", () => {
    expect(Number.isFinite(DEFAULT_TIMEOUT_MS)).toBe(true);
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(0);
  });
});

// ── v1.0.33: timeout adopts a declared option, or waits forever ─────────

describe("pickRecommendedOption (v1.0.33)", () => {
  test("13. an explicit `recommended: true` wins over position", () => {
    expect(
      pickRecommendedOption({
        question: "q",
        options: [
          { label: "A" },
          { label: "B", recommended: true },
          { label: "C" },
        ],
      }).label,
    ).toBe("B");
  });

  test("14. falls back to the first option when nothing is flagged", () => {
    // The tool description tells the model to put its preferred answer
    // first, so an unflagged question still has a defined fallback.
    expect(
      pickRecommendedOption({
        question: "q",
        options: [{ label: "A" }, { label: "B" }],
      }).label,
    ).toBe("A");
  });
});

describe("validateAskUserQuestionArgs — timeoutMs (v1.0.33)", () => {
  const base = { question: "q", options: [{ label: "A" }, { label: "B" }] };

  test("15. accepts a positive window", () => {
    const r = validateAskUserQuestionArgs({ ...base, timeoutMs: 5000 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.args.timeoutMs).toBe(5000);
  });

  test("16. accepts 0 = wait forever", () => {
    const r = validateAskUserQuestionArgs({ ...base, timeoutMs: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.args.timeoutMs).toBe(0);
  });

  test("17. rejects negative / non-finite", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = validateAskUserQuestionArgs({ ...base, timeoutMs: bad });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("INVALID_TIMEOUT");
    }
  });

  test("18. omitted → undefined (the DEFAULT_TIMEOUT_MS applies)", () => {
    const r = validateAskUserQuestionArgs(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.args.timeoutMs).toBeUndefined();
  });

  test("19. the recommended flag survives validation", () => {
    const r = validateAskUserQuestionArgs({
      ...base,
      options: [{ label: "A" }, { label: "B", recommended: true }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.args.options[0].recommended).toBeUndefined();
      expect(r.args.options[1].recommended).toBe(true);
    }
  });
});