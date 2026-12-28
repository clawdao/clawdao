/**
 * computer-use.ts —— 桌面操作工具（Pi extension，plan 197 §19 B 线）
 *
 * ## 形态裁决（§19.0 #4）
 *
 * **不新建执行框架**：截屏 / 控件树 / 输入注入都已在桌面端 Rust 里
 * （`apps/desktop/src-tauri/src/computer_use/`），这里只是把既有
 * `desktop-command` 往返包成 Pi 工具 —— 与 `create_employee` / `memory_search`
 * 完全同构。
 *
 * ## 四个工具
 *
 * | 工具 | 读/写 | 说明 |
 * |---|---|---|
 * | `computer_use_screen_capture` | 读 | 全屏截图（长边 ≤1440，JPEG），**落盘后返回路径** |
 * | `computer_use_ui_tree` | 读 | 当前窗口的可访问性控件树（带编号，0..1000 网格坐标） |
 * | `computer_use_act` | **写** | 批量动作（≤8 步）：整批校验 → 逐个执行 → 动作后验证 |
 * | `computer_use_local_command` | **写** | 本地短路命令（`向下滚动` / `回车` …）：**不过模型、不截图** |
 *
 * ## 默认关闭（⚠️ 重要）
 *
 * 工具常注册，但 `tool-gating.ts` 按轮剥离：只有 `allowComputerUse === true`
 * （用户在「＋更多 › 电脑操控」显式打开）才进入活跃工具集；
 * 员工后台回合 / 定时任务 / 新会话默认都拿不到这 4 个工具。
 * `CLAWDAO_COMPUTER_USE=0` 是额外的进程级熔断（连注册都不做）。
 * 写操作另受 `approval-gate.ts` 管束（`needsHand` 即使「始终授权」也要人工点）。
 *
 * ## 截图为什么返回路径而不是 base64
 *
 * Pi 的工具结果只接受文本内容（`ToolResultMessage.content: string | TextContent[]`），
 * 把 base64 塞进去既撑爆上下文、模型也读不到图。⇒ 落盘 + 返回路径与尺寸，
 * 需要「看图」时由模型用既有读文件 / 视觉能力去看。
 * 坐标定位**优先走控件树**（opensky 的 `guard.point()`：能按控件名定位就不截图）。
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestDesktopCommand } from './desktop-command';
import { COMPUTER_USE_REQUEST_KIND } from '../../shared/desktop-command-kinds';
import {
  COMPUTER_USE_TOOL_NAMES,
  COMPUTER_USE_SCREENSHOT_MAX_EDGE,
  COMPUTER_USE_UI_TREE_MAX_NODES,
  COMPUTER_USE_VERIFY_RETRY_MS,
  changesScreen,
  parseLocalCommand,
  truncateIndexAfterChange,
  validateComputerUseSteps,
  type ComputerUseStep,
} from '../../shared/computer-use-contract';
import { decodeBase64, patchChanged } from './computer-use-verify';
import { getClawdaoAppDataDir } from '../paths';

/** 桌面命令的等待上限（截屏 / 控件树在冷启动时可能好几秒）。 */
const DESKTOP_TIMEOUT_MS = 60_000;

interface DesktopEnvelope<T> {
  ok: boolean;
  error?: string;
  data?: T;
}

/**
 * 请桌面执行一个 computer-use 操作。
 *
 * ⚠️ 失败**抛错**（工具要把「没做成」如实告诉模型，而不是假装成功）。
 */
export async function callComputerUse<T>(
  sessionKey: string,
  op: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const result = await requestDesktopCommand(
    sessionKey,
    COMPUTER_USE_REQUEST_KIND,
    { op, ...params },
    DESKTOP_TIMEOUT_MS,
    signal ? { signal } : undefined,
  );
  if (!result.ok) {
    throw new Error(result.error ?? `桌面端未完成 ${op}`);
  }
  if (!result.data) {
    throw new Error(`桌面端 ${op} 没有返回数据`);
  }
  let parsed: DesktopEnvelope<T> | T;
  try {
    parsed = JSON.parse(result.data) as DesktopEnvelope<T> | T;
  } catch {
    throw new Error(`桌面端 ${op} 返回的数据不是 JSON`);
  }
  // 桌面桥接统一包一层 `{ ok, data }`；老形态直接是数据本身 ⇒ 两种都认。
  if (parsed && typeof parsed === 'object' && 'ok' in (parsed as object)) {
    const env = parsed as DesktopEnvelope<T>;
    if (!env.ok) throw new Error(env.error ?? `桌面端 ${op} 失败`);
    if (env.data === undefined) throw new Error(`桌面端 ${op} 没有返回数据`);
    return env.data;
  }
  return parsed as T;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('回合已被中止'));
      },
      { once: true },
    );
  });
}

function errorContent(code: string, message: string) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ error: code, message }) }],
    details: { error: true, code },
  };
}

function okContent(payload: unknown, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    details: { error: false, ...details },
  };
}

/** 落盘目录：`<appData>/computer-use/`。 */
export function computerUseDir(): string {
  return join(getClawdaoAppDataDir(), 'computer-use');
}

/** 执行单步动作（指针 / 键盘 / 等待）。 */
async function executeStep(
  sessionKey: string,
  step: ComputerUseStep,
  signal?: AbortSignal,
): Promise<void> {
  switch (step.action) {
    case 'move':
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'scroll':
      await callComputerUse(
        sessionKey,
        'pointer',
        {
          action: step.action,
          x: step.x,
          y: step.y,
          ...(step.dy !== undefined ? { dy: step.dy } : {}),
        },
        signal,
      );
      return;
    case 'type':
      await callComputerUse(sessionKey, 'keyboard', { action: 'type', text: step.text }, signal);
      return;
    case 'press':
      await callComputerUse(sessionKey, 'keyboard', { action: 'press', combo: step.combo }, signal);
      return;
    case 'wait':
      await sleep((step.seconds ?? 1) * 1000, signal);
      return;
    default:
      throw new Error(`未实现的动作：${String((step as { action: string }).action)}`);
  }
}

interface SamplePayload {
  width: number;
  height: number;
  rgbaBase64: string;
}

async function sample(
  sessionKey: string,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<{ width: number; height: number; bytes: Uint8Array }> {
  const res = await callComputerUse<SamplePayload>(sessionKey, 'sample_region', { x, y }, signal);
  return { width: res.width, height: res.height, bytes: decodeBase64(res.rgbaBase64) };
}

export interface StepOutcome {
  index: number;
  action: string;
  executed: boolean;
  /** 动作后验证的结果（只对「会改变屏幕且有坐标」的动作做）。 */
  verified?: { changed: boolean; different: number; tolerance: number };
  note?: string;
}

/**
 * 跑一批动作。
 *
 * 流程（opensky 口径）：
 *   1. **整批校验** —— 任何一步不合法 ⇒ 一步都不执行；
 *   2. **截断** —— 「改变屏幕」之后紧跟另一个「改变屏幕」⇒ 后面那步不发
 *      （必须先看一眼再决定）；
 *   3. 逐个执行；
 *   4. **动作后验证** —— 有坐标的改变动作：前后采样比对；无变化 ⇒ 120ms 复采；
 *      仍无变化 ⇒ 判定「没生效」，**停在这里**，后续依赖步骤不再执行。
 *
 * ⚠️ 与 opensky 的一处**有意分歧**：它在「无变化」后会**重试同一个动作**（最多 3 次），
 *   我们**不重试** —— 对一个「点了没反应」的位置再点两次，最常见的后果是
 *   第一次其实生效了只是画面没变（例：后台任务已提交），再点就是重复提交。
 *   宁可停下来让模型看图，也不重复触发不可逆动作。
 */
export async function runSteps(
  sessionKey: string,
  steps: ComputerUseStep[],
  signal?: AbortSignal,
): Promise<{ outcomes: StepOutcome[]; stopped?: string }> {
  const outcomes: StepOutcome[] = [];
  const cut = truncateIndexAfterChange(steps);
  const limit = cut === null ? steps.length : cut;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (i >= limit) {
      outcomes.push({
        index: i + 1,
        action: step.action,
        executed: false,
        note: '上一步改变了屏幕但还没看结果 —— 先截图 / 读控件树确认，再决定这一步',
      });
      continue;
    }

    const verifiable = changesScreen(step) && step.x !== undefined && step.y !== undefined;
    let before: { width: number; height: number; bytes: Uint8Array } | null = null;
    if (verifiable) {
      try {
        before = await sample(sessionKey, step.x!, step.y!, signal);
      } catch {
        // 采样失败不该阻断动作本身（截屏权限可能没给）⇒ 记一笔、照常执行。
        before = null;
      }
    }

    await executeStep(sessionKey, step, signal);

    if (!verifiable || !before) {
      outcomes.push({ index: i + 1, action: step.action, executed: true });
      continue;
    }

    let after = await sample(sessionKey, step.x!, step.y!, signal);
    let verdict = patchChanged(before.bytes, after.bytes, before.width, before.height);
    if (!verdict.changed) {
      // 无变化 ⇒ 隔 120ms 复采（页面可能还在渲染）。
      await sleep(COMPUTER_USE_VERIFY_RETRY_MS, signal);
      after = await sample(sessionKey, step.x!, step.y!, signal);
      verdict = patchChanged(before.bytes, after.bytes, before.width, before.height);
    }

    outcomes.push({
      index: i + 1,
      action: step.action,
      executed: true,
      verified: verdict,
    });

    if (!verdict.changed) {
      return {
        outcomes,
        stopped:
          `第 ${i + 1} 步（${step.action}）执行后画面没有变化 ` +
          `（不同像素 ${verdict.different} / 容忍上限 ${verdict.tolerance}）。` +
          '不要重复这个动作，也不要假设它生效了 —— 请先截图或读控件树确认当前状态。',
      };
    }
  }

  return { outcomes };
}

const STEP_SCHEMA = Type.Object({
  action: Type.String({
    description: 'move / click / double_click / right_click / scroll / press / type / wait',
  }),
  effect: Type.Optional(
    Type.String({ description: 'none / pay / delete / run / send / move / agree（只用于展示）' }),
  ),
  x: Type.Optional(Type.Number({ description: '网格坐标 0..1000' })),
  y: Type.Optional(Type.Number({ description: '网格坐标 0..1000' })),
  dy: Type.Optional(Type.Number({ description: 'scroll 的滚动量，正 = 向下，±3000' })),
  text: Type.Optional(Type.String({ description: 'type 的文本（≤5000 字符）' })),
  combo: Type.Optional(Type.String({ description: 'press 的组合键，例 enter / primary+a' })),
  seconds: Type.Optional(Type.Number({ description: 'wait 的秒数 1..15' })),
});

/**
 * 注册 computer-use 工具。
 *
 * ⚠️ 按轮门控（见文件头）：这里注册工具，`tool-gating.ts` 依据
 * `allowComputerUse` 决定是否放行；`CLAWDAO_COMPUTER_USE=0` 全局熔断。
 */
export function computerUseExtension(pi: ExtensionAPI, sessionKey: string): void {
  if (process.env.CLAWDAO_COMPUTER_USE === '0') return;

  pi.registerTool({
    name: COMPUTER_USE_TOOL_NAMES.screenCapture,
    label: 'Computer Use · 截屏',
    description:
      '截取整块屏幕（长边压到 1440，JPEG）并保存为文件，返回路径与尺寸。' +
      '坐标用 0..1000 网格表示。定位控件请优先用 computer_use_ui_tree（更快、不需要看图）。',
    promptSnippet: 'computer_use_screen_capture · 截屏并返回文件路径（0..1000 网格坐标）',
    parameters: Type.Object({
      maxEdge: Type.Optional(Type.Number({ description: '长边上限（像素），默认 1440' })),
    }),
    async execute(_id, params, signal) {
      const p = (params ?? {}) as { maxEdge?: unknown };
      const maxEdge =
        typeof p.maxEdge === 'number' && p.maxEdge > 0
          ? Math.min(p.maxEdge, COMPUTER_USE_SCREENSHOT_MAX_EDGE)
          : COMPUTER_USE_SCREENSHOT_MAX_EDGE;
      try {
        const res = await callComputerUse<{
          base64: string;
          mime: string;
          width: number;
          height: number;
          screenWidth: number;
          screenHeight: number;
        }>(sessionKey, 'screen_capture', { maxEdge }, signal);

        const dir = computerUseDir();
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `shot-${Date.now()}.jpg`);
        writeFileSync(file, Buffer.from(res.base64, 'base64'));
        return okContent(
          {
            path: file,
            width: res.width,
            height: res.height,
            screenWidth: res.screenWidth,
            screenHeight: res.screenHeight,
            note: '坐标一律用 0..1000 网格：x = 像素 / 图片宽 × 1000',
          },
          { path: file },
        );
      } catch (err) {
        return errorContent('SCREEN_CAPTURE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  });

  pi.registerTool({
    name: COMPUTER_USE_TOOL_NAMES.uiTree,
    label: 'Computer Use · 控件树',
    description:
      '读取当前窗口的可访问性控件树，返回带编号的控件（角色 / 名称 / 0..1000 网格坐标）。' +
      '这是定位控件的**首选**手段：能按名称找到就不需要截图，也不需要视觉模型。',
    promptSnippet: 'computer_use_ui_tree · 读当前窗口的可访问性控件树（带编号与网格坐标）',
    parameters: Type.Object({
      maxNodes: Type.Optional(Type.Number({ description: '最多返回多少个控件，默认 48' })),
    }),
    async execute(_id, params, signal) {
      const p = (params ?? {}) as { maxNodes?: unknown };
      const maxNodes =
        typeof p.maxNodes === 'number' && p.maxNodes > 0
          ? Math.min(p.maxNodes, 256)
          : COMPUTER_USE_UI_TREE_MAX_NODES;
      try {
        const res = await callComputerUse<{
          app: string;
          window: string;
          nodes: Array<{ index: number; role: string; name: string; x: number; y: number; w: number; h: number }>;
          truncated: boolean;
        }>(sessionKey, 'ui_tree', { maxNodes }, signal);
        return okContent(res, { count: res.nodes.length, truncated: res.truncated });
      } catch (err) {
        return errorContent('UI_TREE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  });

  pi.registerTool({
    name: COMPUTER_USE_TOOL_NAMES.act,
    label: 'Computer Use · 执行动作',
    description:
      '在桌面上执行一批动作（最多 8 步）。整批先校验，任何一步不合法则一步都不执行；' +
      '会改变屏幕的动作执行后会自动采样验证，画面没变就停下来并如实报告。' +
      '坐标用 0..1000 网格。所有写操作都需要用户审批。',
    promptSnippet: 'computer_use_act · 执行一批桌面动作（≤8 步，带动作后验证）',
    parameters: Type.Object({
      steps: Type.Array(STEP_SCHEMA, { description: '1..8 步动作' }),
      reason: Type.Optional(Type.String({ description: '这批动作用于做什么（会显示在审批弹窗里）' })),
    }),
    async execute(_id, params, signal) {
      const p = (params ?? {}) as { steps?: unknown; reason?: unknown };
      const validated = validateComputerUseSteps(p.steps);
      if (!validated.ok) {
        return errorContent('INVALID_STEPS', `${validated.error}${validated.hint ? `（${validated.hint}）` : ''}`);
      }
      try {
        const result = await runSteps(sessionKey, validated.steps, signal);
        return okContent(
          {
            reason: typeof p.reason === 'string' ? p.reason : undefined,
            outcomes: result.outcomes,
            ...(result.stopped ? { stopped: result.stopped } : {}),
          },
          { steps: validated.steps.length, stopped: Boolean(result.stopped) },
        );
      } catch (err) {
        return errorContent('ACT_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  });

  pi.registerTool({
    name: COMPUTER_USE_TOOL_NAMES.localCommand,
    label: 'Computer Use · 本地命令',
    description:
      '本地短路命令：整句命中闭集（向下滚动 / 向上滚动 / 回车 / 翻页）时直接执行，' +
      '**不截图、不调用任何模型**。认不出来就返回 null，请改用 computer_use_act。',
    promptSnippet: 'computer_use_local_command · 命中闭集时零截图零模型直接执行',
    parameters: Type.Object({
      instruction: Type.String({ description: '原始指令，例「向下滚动」「回车」' }),
    }),
    async execute(_id, params, signal) {
      const p = (params ?? {}) as { instruction?: unknown };
      const local = parseLocalCommand(p.instruction);
      if (!local) {
        return okContent(
          {
            matched: false,
            note: '不是本地短路命令 —— 需要看屏幕的指令请用 computer_use_ui_tree / computer_use_act',
          },
          { matched: false },
        );
      }
      try {
        const result = await runSteps(sessionKey, [local.step], signal);
        return okContent({ matched: true, rule: local.rule, ...result }, { matched: true, rule: local.rule });
      } catch (err) {
        return errorContent('LOCAL_COMMAND_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  });
}
