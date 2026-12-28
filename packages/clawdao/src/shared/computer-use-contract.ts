/**
 * computer-use-contract.ts —— computer-use 的**跨进程契约**（sidecar ⇄ 桌面共用）
 *
 * ⭐⭐ plan 197 §16.4 / §17.5：为什么这份东西必须是**唯一真相源**
 *
 * 「点哪里」「点几下」「什么算不可逆」这类判据如果两侧各写一份：
 *   · sidecar 以为 `dy` 上限是 3000，桌面按 300 截断 ⇒ 滚动量悄悄少 10 倍；
 *   · 一侧把 `send` 当无害、另一侧当高危 ⇒ 审批门形同虚设；
 *   · 事件名拼错一个字母 ⇒ 事件发出去**没人收**且**零报错**（本仓踩过，见
 *     `desktop-command-kinds.ts` 文件头）。
 *
 * ⇒ 全部常量、动作枚举、整批校验、风险判定都放在这里，两侧只 import。
 *   纯 TS / 零 DOM / 零 Bun API ⇒ web 与 sidecar 共用同一份。
 *
 * ## 数值来源
 *
 * 全部照抄 opensky v0.9.14 的源码级口径（plan 197 §17.2 已逐条核对）：
 * 0..1000 坐标网格、8 步上限、文本 ≤5000、`dy ∈ [-3000,3000]`、`seconds ∈ [1,15]`、
 * 截图长边 1440、编号选择上限 48、同动作同坐标 ±25 判重复。
 *
 * @module shared/computer-use-contract
 */

/** 坐标网格上限 —— 所有 x/y/w/h 都是 **0..1000 的相对网格**，不是像素。 */
export const COMPUTER_USE_GRID_MAX = 1000;

/** 一次 `act` 最多几步（opensky `maxSteps = 8`）。 */
export const COMPUTER_USE_MAX_STEPS = 8;

/** `type` 文本上限（opensky `text ≤ 5000`）。 */
export const COMPUTER_USE_TEXT_MAX = 5000;

/** `scroll` 的 `dy` 绝对值上限（opensky `dy ∈ [-3000, 3000]`）。 */
export const COMPUTER_USE_SCROLL_DY_MAX = 3000;

/** `wait` 的秒数范围（opensky `seconds ∈ [1, 15]`）。 */
export const COMPUTER_USE_WAIT_SECONDS_MIN = 1;
export const COMPUTER_USE_WAIT_SECONDS_MAX = 15;

/** 截图长边上限（opensky `screen-sample.js`：长边压到 1440）。 */
export const COMPUTER_USE_SCREENSHOT_MAX_EDGE = 1440;

/** 控件树最多返回多少个可编号控件（opensky `numbers.js`：`limit = 48`）。 */
export const COMPUTER_USE_UI_TREE_MAX_NODES = 48;

/** 「同动作同坐标」判重复的容差（网格单位，opensky ±25）。 */
export const COMPUTER_USE_REPEAT_TOLERANCE = 25;

/** 动作后验证：采样点击区域的宽高（opensky `review.js`：240×108）。 */
export const COMPUTER_USE_VERIFY_PATCH_WIDTH = 240;
export const COMPUTER_USE_VERIFY_PATCH_HEIGHT = 108;

/** 动作后验证：采样区域内缩边（opensky `edge = 4`）。 */
export const COMPUTER_USE_VERIFY_EDGE = 4;

/** 动作后验证：三通道差之和 > 84 判为「画面变了」（opensky）。 */
export const COMPUTER_USE_VERIFY_CHANNEL_DIFF_SUM = 84;

/** 动作后验证：判「无变化」后隔多久复采一次（opensky 120ms）。 */
export const COMPUTER_USE_VERIFY_RETRY_MS = 120;

/** 同一个动作「无效果」最多重试几次（opensky：3 次即 Paused）。 */
export const COMPUTER_USE_MAX_NO_EFFECT_RETRIES = 3;

/**
 * 动作枚举（opensky `commands.js:299-348`）。
 *
 * ⚠️ `open`（打开应用 / 文件夹）本轮**不实现**（要维护「闭集程序表」+ 别名表，
 *   且属于不可逆面）⇒ 保留在枚举里以便将来接，但执行侧会如实报「未实现」。
 */
export const COMPUTER_USE_ACTIONS = [
  'move',
  'click',
  'double_click',
  'right_click',
  'scroll',
  'press',
  'type',
  'wait',
] as const;

export type ComputerUseAction = (typeof COMPUTER_USE_ACTIONS)[number];

/**
 * 一步动作**声明的**效果（opensky：每步必填 `effect`）。
 *
 * ⚠️ 模型声明的 effect **只能加不能减** —— 真正的风险由 {@link needsHand}
 *   按「控件名 / 目标词表」独立判定，声明只用来在审批弹窗里给人看。
 */
export const COMPUTER_USE_EFFECTS = [
  'none',
  'pay',
  'delete',
  'run',
  'send',
  'move',
  'agree',
] as const;

export type ComputerUseEffect = (typeof COMPUTER_USE_EFFECTS)[number];

/** 一步动作。 */
export interface ComputerUseStep {
  action: ComputerUseAction;
  /** 模型声明的效果（仅用于展示，**不作为放行依据**）。 */
  effect?: ComputerUseEffect;
  /** 目标点（网格 0..1000）。`click` / `move` / `scroll` 必填。 */
  x?: number;
  y?: number;
  /** `scroll` 的滚动量（正 = 向下）。 */
  dy?: number;
  /** `type` 的文本。 */
  text?: string;
  /** `press` 的组合键（例：`primary+a` / `enter`）。 */
  combo?: string;
  /** `wait` 的秒数。 */
  seconds?: number;
}

/** 校验结果。 */
export type ComputerUseValidation =
  | { ok: true; steps: ComputerUseStep[] }
  | { ok: false; error: string; hint?: string };

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 网格坐标是否合法（0..1000）。 */
export function isGridCoord(v: unknown): v is number {
  return isFiniteNumber(v) && v >= 0 && v <= COMPUTER_USE_GRID_MAX;
}

/**
 * 「这两步是不是同一个动作打同一个地方」（opensky `repeats()`）。
 *
 * 判据：动作相同 **且** 坐标差都在 ±25 网格内（没坐标的动作只要动作相同就算）。
 */
export function isRepeatStep(a: ComputerUseStep, b: ComputerUseStep): boolean {
  if (a.action !== b.action) return false;
  if (a.text !== undefined || b.text !== undefined) return a.text === b.text;
  if (a.combo !== undefined || b.combo !== undefined) return a.combo === b.combo;
  if (!isFiniteNumber(a.x) || !isFiniteNumber(b.x)) return true;
  if (!isFiniteNumber(a.y) || !isFiniteNumber(b.y)) return true;
  return (
    Math.abs(a.x - b.x) <= COMPUTER_USE_REPEAT_TOLERANCE &&
    Math.abs(a.y - b.y) <= COMPUTER_USE_REPEAT_TOLERANCE
  );
}

/**
 * 这一步会不会**改变屏幕**（opensky `guard.js upToNextLook()` 的判据）。
 *
 * `move` / `wait` 不改变屏幕内容；其余（click / type / press / scroll）算「逻辑变更」。
 * ⇒ 变更之后必须先「看一眼」（截图 / 控件树）才能继续下一步。
 */
export function changesScreen(step: ComputerUseStep): boolean {
  return step.action !== 'move' && step.action !== 'wait';
}

/**
 * 这一步**必须人手点**（opensky `cost.js needsHand()`）。
 *
 * 判据（保守方向，宁可多问）：
 *   · 声明的 effect ∈ {pay, delete, run, send, agree}；
 *   · **没声明** effect 的 `click` / `double_click` / `right_click`（无名点击）；
 *   · 文本里命中高危词（付款 / 删除 / 发送 / 确认 / 同意 / pay / delete / send / buy …）。
 *
 * ⚠️ 模型声明 `effect: 'none'` **不会**让它变无害 —— 文本词表独立判定。
 */
export function needsHand(step: ComputerUseStep): boolean {
  const effect = step.effect;
  if (effect === 'pay' || effect === 'delete' || effect === 'run' || effect === 'send' || effect === 'agree') {
    return true;
  }
  if (
    (step.action === 'click' || step.action === 'double_click' || step.action === 'right_click') &&
    effect === undefined
  ) {
    return true;
  }
  if (step.action === 'type' && typeof step.text === 'string' && HIGH_RISK_TEXT.test(step.text)) {
    return true;
  }
  if (step.action === 'press' && typeof step.combo === 'string' && HIGH_RISK_COMBO.test(step.combo)) {
    return true;
  }
  return false;
}

/**
 * 高危文本词表（opensky `cost.js named()` 的五类，中英双语）。
 *
 * ⚠️ 这是**兜底**判定，不是唯一防线 —— 真正的防线是「所有写动作都要审批」。
 */
const HIGH_RISK_TEXT =
  /(付款|支付|转账|删除|清空|移除|发送|确认|同意|授权|购买|下单|提交订单|pay|payment|checkout|buy|purchase|delete|remove|erase|send|submit|confirm|agree|authorize)/i;

/** 高危组合键：回车 / 空格在「可能是发送 / 运行」的场景里按可执行处理。 */
const HIGH_RISK_COMBO = /^(enter|return|space)$/i;

/**
 * **整批校验**（opensky `validate()`）：任何一步不合法 ⇒ 整批拒绝，**一步都不执行**。
 *
 * 为什么不「执行到出错那步为止」：批量动作的价值在于「先看全貌」，
 * 执行到一半才发现第 5 步越界 = 前 4 步已经不可撤销地打出去了。
 */
export function validateComputerUseSteps(input: unknown): ComputerUseValidation {
  if (!Array.isArray(input)) {
    return { ok: false, error: 'steps 必须是数组', hint: '传入 1..8 步的动作数组' };
  }
  if (input.length === 0) {
    return { ok: false, error: 'steps 不能为空', hint: '至少要有一步动作' };
  }
  if (input.length > COMPUTER_USE_MAX_STEPS) {
    return {
      ok: false,
      error: `一次最多 ${COMPUTER_USE_MAX_STEPS} 步，收到 ${input.length} 步`,
      hint: '拆成多次调用；每次之后先看结果再决定下一步',
    };
  }

  const steps: ComputerUseStep[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `第 ${i + 1} 步不是对象` };
    }
    const action = raw.action;
    if (typeof action !== 'string' || !(COMPUTER_USE_ACTIONS as readonly string[]).includes(action)) {
      return {
        ok: false,
        error: `第 ${i + 1} 步的 action 非法：${String(action)}`,
        hint: `只支持 ${COMPUTER_USE_ACTIONS.join(' / ')}`,
      };
    }
    const effect = raw.effect;
    if (
      effect !== undefined &&
      (typeof effect !== 'string' || !(COMPUTER_USE_EFFECTS as readonly string[]).includes(effect))
    ) {
      return {
        ok: false,
        error: `第 ${i + 1} 步的 effect 非法：${String(effect)}`,
        hint: `只支持 ${COMPUTER_USE_EFFECTS.join(' / ')}`,
      };
    }

    const step: ComputerUseStep = { action: action as ComputerUseAction };
    if (effect !== undefined) step.effect = effect as ComputerUseEffect;

    const needsPoint = step.action === 'move' || step.action === 'click' || step.action === 'double_click' ||
      step.action === 'right_click' || step.action === 'scroll';
    if (needsPoint) {
      if (!isGridCoord(raw.x) || !isGridCoord(raw.y)) {
        return {
          ok: false,
          error: `第 ${i + 1} 步（${step.action}）缺 x/y 或越界`,
          hint: `x/y 必须是 0..${COMPUTER_USE_GRID_MAX} 的网格坐标`,
        };
      }
      step.x = raw.x as number;
      step.y = raw.y as number;
    } else if (raw.x !== undefined || raw.y !== undefined) {
      return {
        ok: false,
        error: `第 ${i + 1} 步（${step.action}）不接受 x/y`,
        hint: '只有 move / click / double_click / right_click / scroll 用坐标',
      };
    }

    if (step.action === 'scroll') {
      if (!isFiniteNumber(raw.dy) || Math.abs(raw.dy) > COMPUTER_USE_SCROLL_DY_MAX) {
        return {
          ok: false,
          error: `第 ${i + 1} 步（scroll）的 dy 非法：${String(raw.dy)}`,
          hint: `dy 必须在 ±${COMPUTER_USE_SCROLL_DY_MAX} 内`,
        };
      }
      step.dy = raw.dy as number;
    }
    if (step.action === 'type') {
      const text = raw.text;
      if (typeof text !== 'string' || text.length === 0) {
        return { ok: false, error: `第 ${i + 1} 步（type）缺 text`, hint: 'text 必须是非空字符串' };
      }
      if (text.length > COMPUTER_USE_TEXT_MAX) {
        return {
          ok: false,
          error: `第 ${i + 1} 步（type）的 text 超长：${text.length} 字符`,
          hint: `上限 ${COMPUTER_USE_TEXT_MAX} 字符`,
        };
      }
      step.text = text;
    }
    if (step.action === 'press') {
      const combo = raw.combo;
      if (typeof combo !== 'string' || combo.trim().length === 0) {
        return { ok: false, error: `第 ${i + 1} 步（press）缺 combo`, hint: '例：enter / primary+a / shift+tab' };
      }
      step.combo = combo.trim();
    }
    if (step.action === 'wait') {
      const seconds = raw.seconds;
      if (
        !isFiniteNumber(seconds) ||
        seconds < COMPUTER_USE_WAIT_SECONDS_MIN ||
        seconds > COMPUTER_USE_WAIT_SECONDS_MAX
      ) {
        return {
          ok: false,
          error: `第 ${i + 1} 步（wait）的 seconds 非法：${String(seconds)}`,
          hint: `seconds 必须在 ${COMPUTER_USE_WAIT_SECONDS_MIN}..${COMPUTER_USE_WAIT_SECONDS_MAX} 内`,
        };
      }
      step.seconds = seconds as number;
    }

    steps.push(step);
  }

  // 重复动作（opensky `repeats()`）：同一批里对同一个点重复同一个动作 ⇒ 整批拒绝。
  for (let i = 0; i < steps.length; i += 1) {
    for (let j = i + 1; j < steps.length; j += 1) {
      if (isRepeatStep(steps[i], steps[j])) {
        return {
          ok: false,
          error: `第 ${i + 1} 步与第 ${j + 1} 步是重复动作（${steps[i].action}）`,
          hint: '同一批里不要对同一个位置重复同一个动作 —— 先看结果再决定要不要再点',
        };
      }
    }
  }

  return { ok: true, steps };
}

/**
 * 本地短路命令的解析结果（opensky `commands.js local()` 的口径）。
 *
 * ⭐ **不过模型、不截图、不找坐标**：整句命中闭集正则 ⇒ 直接转成动作。
 *   这是 opensky 中位 266ms 的来源；我们的价值在于「零视觉、零模型」。
 *
 * ⚠️ 只认**闭集**（上下滚动 / 翻页 / 回车 / 常用组合键）。凡是「点某个按钮」
 *   这类需要看屏幕的指令一律返回 `null` ⇒ 走正常的截图 / 控件树路径。
 */
export interface LocalCommand {
  step: ComputerUseStep;
  /** 命中的规则名（便于排障与测试断言）。 */
  rule: string;
}

const LOCAL_SCROLL =
  /^\s*(向上|往上|上翻|向下|往下|下翻)?\s*(?:滚动|滚|scroll)\s*(上|下|到顶|到底|up|down)?\s*(\d+)?\s*(?:一点|一点点|a little)?\s*$/i;

export function parseLocalCommand(instruction: unknown): LocalCommand | null {
  if (typeof instruction !== 'string') return null;
  const text = instruction.trim();
  if (text.length === 0 || text.length > 64) return null;

  const scroll = LOCAL_SCROLL.exec(text);
  if (scroll) {
    // 方向可能出现在动词前（「向上滚动」）或动词后（「滚动到顶」）⇒ 两处都看。
    const dirToken = `${scroll[1] ?? ''}${scroll[2] ?? ''}`.toLowerCase();
    const up = /上|up/.test(dirToken);
    const amount = scroll[3] ? Number.parseInt(scroll[3], 10) : 600;
    const magnitude = Math.min(COMPUTER_USE_SCROLL_DY_MAX, Math.max(1, amount));
    return {
      rule: up ? 'scroll-up' : 'scroll-down',
      step: {
        action: 'scroll',
        effect: 'none',
        x: COMPUTER_USE_GRID_MAX / 2,
        y: COMPUTER_USE_GRID_MAX / 2,
        dy: up ? -magnitude : magnitude,
      },
    };
  }

  const pressEnter = /^\s*(回车|按回车|enter|press enter)\s*$/i.exec(text);
  if (pressEnter) {
    // ⚠️ 回车在终端 = 运行、在 IM = 发送 ⇒ 声明为 `run`（保守方向：必须人手点）。
    return { rule: 'press-enter', step: { action: 'press', effect: 'run', combo: 'enter' } };
  }

  const pageDown = /^\s*(下一页|翻页|page down|下一页)\s*$/i.exec(text);
  if (pageDown) {
    return { rule: 'press-page-down', step: { action: 'press', effect: 'none', combo: 'pagedown' } };
  }
  const pageUp = /^\s*(上一页|page up)\s*$/i.exec(text);
  if (pageUp) {
    return { rule: 'press-page-up', step: { action: 'press', effect: 'none', combo: 'pageup' } };
  }

  return null;
}

/**
 * 截断判据（opensky `guard.js upToNextLook()`）：
 * 「逻辑变更之后、下一个看屏动作之前」的步骤**不执行**。
 *
 * @returns 应该被截断的起始下标（`null` = 不用截断）
 */
export function truncateIndexAfterChange(steps: ComputerUseStep[]): number | null {
  for (let i = 0; i < steps.length - 1; i += 1) {
    if (changesScreen(steps[i]) && changesScreen(steps[i + 1])) {
      return i + 1;
    }
  }
  return null;
}

// ── 工具名（sidecar 注册的工具 / 审批门判定共用一份）────────────────────

/**
 * computer-use 工具名。
 *
 * ⚠️ 审批门（`approval-gate.ts`）与工具实现（`computer-use.ts`）必须用**同一份**
 *   —— 名字对不上 = 闸门对不上 = 写操作裸奔。
 */
export const COMPUTER_USE_TOOL_NAMES = {
  screenCapture: 'computer_use_screen_capture',
  uiTree: 'computer_use_ui_tree',
  act: 'computer_use_act',
  localCommand: 'computer_use_local_command',
} as const;

/** computer-use 全部工具名（工具门控的唯一清单）。 */
export const COMPUTER_USE_ALL_TOOL_NAMES: readonly string[] = [
  COMPUTER_USE_TOOL_NAMES.screenCapture,
  COMPUTER_USE_TOOL_NAMES.uiTree,
  COMPUTER_USE_TOOL_NAMES.act,
  COMPUTER_USE_TOOL_NAMES.localCommand,
];

export function isComputerUseToolName(toolName: string): boolean {
  return COMPUTER_USE_ALL_TOOL_NAMES.includes(toolName);
}

/** 会改动桌面状态的工具（**一律要审批**）。 */
export const COMPUTER_USE_WRITE_TOOL_NAMES: readonly string[] = [
  COMPUTER_USE_TOOL_NAMES.act,
  COMPUTER_USE_TOOL_NAMES.localCommand,
];

export function isComputerUseWriteTool(toolName: string): boolean {
  return COMPUTER_USE_WRITE_TOOL_NAMES.includes(toolName);
}

/**
 * 这次工具调用里有没有「必须人手点」的步骤（opensky `needsHand()`）。
 *
 * ⚠️ 解析失败 / 形状不认识 ⇒ **按需要人手点处理**（fail-closed）。
 */
export function computerUseNeedsHand(input: unknown): boolean {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;

  if (raw.steps !== undefined) {
    const validated = validateComputerUseSteps(raw.steps);
    if (!validated.ok) return true;
    return validated.steps.some(needsHand);
  }

  if (typeof raw.instruction === 'string') {
    const local = parseLocalCommand(raw.instruction);
    if (!local) return true;
    return needsHand(local.step);
  }

  // 认不出来 ⇒ 保守：当作高危。
  return true;
}
