/**
 * src/pi-runtime.ts — Sub-Plan F-3 U1
 *
 * In-process Pi runtime wrapper for the Bun sidecar. This module
 * owns the CEO + Employee Pi sessions and exposes typed methods for
 * the Hono routes to call.
 *
 * Session state is persisted to `~/ClawDao/sessions/` (see
 * `getSessionDir()` below — `CLAWDAO_HOME` env or `$HOME/ClawDao`).
 * The pre-2026-07-24 layout `~/.clawdao/sessions/` is migrated
 * one-shot by `migrateLegacySessionsDir()` at startup.
 */
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { extractTokenUsage } from './usage-extract';
// ⭐ v1.0.33 / fix-43 —— token 用量节流（降 bus_events 事件量）。
import { createTokenUsageThrottle } from './token-usage-throttle';
// ⭐ v1.0.33 / fix-43 —— 回合结算账本（「请求必须结算」的显式机制）。
import { raceWithSettlement, settleSession } from './prompt-settlement';
// v1.0.32 / plan 070 —— 会话身份的唯一来源（解析 / 构造 / 文件映射）。
import {
  // ⭐⭐ CL-3 —— `getSessionFile` 不再直接用 `legacySessionFileFor`：
  //   它要先在「便携名 / 老名字」之间按存在性挑一个（老文件兼容读取）。
  legacySessionKeyOf,
  legacyEmployeeIdOf,
  resolveOwnerIdOf,
  normalizeSessionRef,
  buildSessionKey,
  // ⭐ v1.0.33 / fix-53 —— 任务级会话 key 的唯一构造入口（派工一单一会话）。
  employeeSessionKeyOf,
  taskSessionIdOf,
  // ⭐⭐ CL-3 —— 会话文件名的便携化与反解（Windows 禁用字符）。
  legacySessionFileCandidates,
  legacySessionKeyFromFileName,
  pickExistingSessionFile,
} from './session-identity';
// v1.0.32 / plan 070 W1/W2 —— 会话目录的权威索引（身份 / 归属 / 文件位置）。
import { readSessionIndex, writeSessionIndex, upsertSession, type SessionIndex } from './session-index';
// v1.0.32 / plan 070 W2 —— 会话文件头管理（**会话 id 由我们创建** ⇒ 与 SDK 同源）。
import { ensureSessionFileWithId, readSessionFileHeader, writeSessionJsonlFile } from './session-file';
// ⭐ plan 196 / P2-8 —— 会话文件的**唯一**打开入口（sessionDir 语义见该文件头注）。
import { openSessionFile } from './session-open';
// ⭐ v1.0.33 / fix-53 —— 会话 → 应用绑定的**纯规则**（可单测；本文件不能进单测）。
import {
  applyProjectBindings,
  findProjectBindingByPath,
  type SessionProjectBinding,
} from './session-project-binding';
// v1.0.33 / fix-30 —— ⭐ SDK 的**压缩事件** ⇒ 前端可见的「正在压缩 / 已压缩」提示。
import { createCompactionEventBridge } from './compaction-events';
// ⭐ v1.0.35 / plan 129 —— 项目上下文注入的**会话级去重**判据（纯函数）。
import {
  decideProjectContextInjection,
  type ProjectContextState,
} from './project-context-injection';
// ⭐ v1.0.34 / plan 080 —— 「空正文 text 事件」的唯一判据（纯函数，见该文件头注的事故记录）。
import { isNoiseEvent, isNoValueLifecycleFrame, type NoiseCheckableEvent } from './event-noise';
// ⭐ v1.0.34 / plan 083 —— sidecar 侧崩溃信号的**唯一**写入口（E6 / E7）。
import { appendCrashSignal } from './crash-signals';
import {
  beginTurn,
  buildTurnEndEvents,
  endTurn,
  onMessageEnd,
  onMessageStart,
  type TurnOutcome,
  type TurnRecord,
} from './turn-lifecycle';
import { createAgentSessionServices } from '@earendil-works/pi-coding-agent';
// ⭐ v1.0.32 / plan 071 W2 —— SDK 的 Skill / ResourceDiagnostic 类型（skillsOverride 用）。
import type { Skill } from '@earendil-works/pi-coding-agent';
import type { ResourceDiagnostic } from '@earendil-works/pi-coding-agent';
import { createAgentSessionFromServices } from '@earendil-works/pi-coding-agent';
// v1.0.33 / fix-09：Windows 上没有 Git ⇒ 没有 bash ⇒ 换成 Pi 自带的 powershell 工具。
// 详见 shell-tool.ts 的头注（Pi 的 getShellConfig 只认 Git Bash）。
import { createPowerShellTool } from '@earendil-works/pi-coding-agent';
// v1.0.33 / fix-12：shell 工具的默认超时上限。
// Pi 自带的 bash/powershell 工具**没有默认超时**（schema 明写 "no default timeout"），
// 而我们的停滞看门狗按铁律「只告警、绝不 abort」⇒ 一条挂死的命令会让回合
// **永远**停在「思考中」。这里用 customTools 覆盖同名内置工具，给 exec 补上限。
// 详见 shell-timeout.ts 头注（含实测证据）。
import {
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
} from '@earendil-works/pi-coding-agent';
import {
  withDefaultShellTimeout,
  readShellTimeoutSeconds,
  readShellTimeoutPolicy,
  buildShellTimeoutNote,
  getShellTimeoutPolicy,
} from './shell-timeout.js';
// ⭐ v1.0.32 / plan 071 W2 —— **侧写侧权威**的角色提示词拼装（角色 + 花名册 + 调度策略）。
//   修「CEO 的系统提示词在 sidecar 被丢弃 ⇒ 它不知道组织里有哪些人」这条根因。
import {
  buildCeoRoleSection,
  buildEmployeeRoleSection,
  mergeWithRoleSection,
} from './prompt/system-prompt';
// ⭐ v1.0.38 / plan 166 W1-8 —— 空间段（两个装配点共用 `resolveSpaceSection`）
import { resolveSpaceSection } from './prompt/space-section.js';
// ⭐ v1.0.32 / plan 071 —— 技能分层（恒定层只留名 + 每轮按需层）。
// ⭐⭐ v1.0.33 / fix-41 —— 按需层预筛器**收敛到这一份实现**
//   （FE 侧那份镜像 `skillRelevance.ts` 已删除；实测召回 60.7% → 96.4%）。
import {
  selectRelevantSkills,
  partitionSkills,
  tagsForSkillId,
  categoryForSkillId,
  pickAuthoritativeSkillCatalog,
  type SkillLike,
} from './skills/skill-layers';
// ⭐ v1.0.33 / fix-41 —— 按需层**正文的唯一格式与标记**（web 读侧剥离器共用同一常量）。
import { buildSkillDetailBlock, SELECTED_SKILLS_BLOCK_TITLE } from '../shared/skill-detail-block';
// ⭐ 2026-12（批注 #2）—— 「模型能力标签」≠「技能」；需外部脚本+密钥的视觉
// 技能只当兜底（注入时追加注记），不删用户的技能目录。
import { shouldInjectSkill, withFallbackOnlyNote } from './skills/fallback-only';
// ⭐ v1.0.39 / plan 172 W2-5 —— 「原生 MCP 开关」的**唯一判定** + 工具目录剔除。
import { isNativeMcpEnabled, stripMcpToolCatalog } from '../shared/mcp-native-toggle';
// ⭐ v1.0.32 / plan 071 —— 「先派工闸」+ 本回合派工状态（A7 的机制级解法）。
import { createDispatchFirstGateExtension } from './extensions/dispatch-first-gate';
import { resetDispatchState } from './extensions/dispatch-state';
// ⭐ A7 判据的度量（用户 2026-10-25 23:04 拍板的新口径）。
import {
  resetTurnMetrics,
  getTurnMetrics,
  verdictA7,
  // ⭐⭐⭐ fix-43 —— A7 的「暂缓」判据（异步派工时回报未到）。
  verdictA7DeferReason,
} from './extensions/dispatch-metrics';
// ⭐ v1.0.32 / plan 071 W1 —— sidecar 原生派工工具（053 C-7 规格）。
import {
  createDispatchToEmployeeExtension,
  cancelQueuedDispatch,
  type DispatchDeps,
  type DispatchSessionContext,
} from './extensions/dispatch-to-employee';
// ⭐⭐⭐ v1.0.37 / plan 156 —— 派工控制工具（CEO 能查在途、能终止一单）。
import { createDispatchControlExtension } from './extensions/dispatch-control';
// ⭐ plan 076 W2：容器沙箱（bash 工具的执行位置）
import { createSandboxBashOperations } from './sandbox/bash-operations.js';
import { withSanitizedShellEnv } from './shell-env.js';
import { readSandboxConfig } from './sandbox/config.js';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type {
  ToolDefinition,
  AgentSession,
  AgentSessionEvent,
} from '@earendil-works/pi-coding-agent';
import { resolve, relative, dirname } from 'path';
// v1.0.32 / plan 070 W2 —— 会话 id 由**我们**生成（写进 JSONL header ⇒ 与 SDK 同源）
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync, chmodSync, statSync, readdirSync, renameSync, copyFileSync, unlinkSync, rmdirSync } from 'fs';
import { logger } from './logger';
// ⭐ v1.0.34 / fix-56 —— 把「/tmp 脚本 + bun auto-install」「超时后不要原样重试」
//   写进模型可见的 system prompt（模型看不到源码注释，这个坑已踩过一轮）。
import { SHELL_COMMAND_HYGIENE_NOTE } from './shell-guidance';
import { getClawdaoHome, getClawdaoConfigHome, getClawdaoArchiveRoot } from './paths';
// ⭐ v1.0.38 / plan 168 —— 配置出空间（启动迁移）+ 运行结束产物卫生（回合结束触发点）。
import { migrateConfigOutOfSpace } from './config-out-of-space';
import {
  runWorkspaceHygiene,
  formatHygieneSummary,
  toPortableRelative,
  forcePosixSeparators,
} from './workspace-hygiene';
// ⭐ v1.0.39 / plan 184 —— 空间根一次性迁移（旧默认 `~/ClawDao` ⇒ `<home>/workspace`）。
import { migrateSpaceRootToWorkspace } from './commands/space';
// ⭐⭐ v1.0.38 —— 整理轮的只读标记与回合结束收口（用户 2026-12-08 拍板）。
//   静态 import 是安全的：space-tidy-session 及其依赖都不静态依赖 pi-runtime
//   （它要读「在飞回合」时对 pi-runtime 用**延迟 require**，派工侧同理），所以不会成环。
import {
  isTidySessionPrepared,
  settleTidyRunsOnTurnEnd,
} from './commands/space-tidy-session';
// ⭐ v1.0.33 / fix-52 —— provider 引用归一（entry id / 显示名 → wire id）
import { resolveProviderRef } from './model-ref';
// v1.0.33 / plan 074 W2 —— 技能目录发现路径解析（独立模块，可单测）
import { resolveSkillPaths } from './skill-paths';
// v1.0.33 / plan 074 W3 —— 会话文件轮转（切前缀 + 归档副本）
import { rotateSessionFile, sweepSessionFiles, DEFAULT_MAX_SESSION_BYTES } from './session-rotation';
// v1.0.33 / plan 074 W4 —— 停滞看门狗（只告警，绝不 abort）
import { StallWatchdog, readStallThresholdFromEnv } from './stall-watchdog';
// ⭐ v1.0.34 / plan 101 —— 上下文占用读取的唯一安全入口（SDK getContextUsage 会抛）。
import { readContextUsageSafe } from './context-usage';
// ⭐ v1.0.34 / plan 101 —— 前端回写 assistant 的合法形状 + 副本去重。
import { isDuplicateAssistantAppend, toAppendableSessionMessage } from './append-message-shape';
// ⭐⭐⭐ v1.0.35 —— 项目上下文文件（AGENTS.md 等）的注入闸门。
// 真机：全新会话首轮 input 就 114,893 tokens（占 128k 窗口 89.8%），
// 成因是 SDK 把 AGENTS.md **全文**注入 system prompt 且**无上限** ⇒
// 压缩也压不动它（system 消息被压缩排除 + 原样复制 + protectedPrefix 永不裁）。
// 详见 context-file-gate.ts 文件头。
import { gateContextFiles } from './context-file-gate';
// ⭐⭐⭐ v1.0.35 —— 已知模型的上下文窗口真值表。
// 真机：`MiniMax-M3.1-Flash` 真实窗口 1M，但 pi-ai 内置目录里没有它
// ⇒ `catalog.lookup` miss ⇒ 落 128k 兜底（低估 8 倍）⇒ 药丸分母失真。
// 详见 known-model-windows.ts 文件头。
import { lookupBuiltinCatalogTruth, lookupKnownModelWindow } from './known-model-windows';
// ⭐ v1.0.39 / plan 171 D1② —— 窗口解析的**唯一实现**（§10 单一机制）。
import { resolveContextWindow, type ProviderKind } from './context-window';

// U5: Tool error handler — user-friendly messages for unconfigured / MCP tools.
// Mirrored from apps/desktop/src/services/skills/errorHandler.ts into the
// sidecar's source tree so the sidecar stays self-contained after being
// mirrored to resources/pi-gateway/src/ for the production bundle (the
// cross-tree `../../../src/...` import would not resolve from the bundle
// layout). Keep in sync with the renderer's copy — both are documented
// as fully self-contained.
import { createToolErrorHandler } from './services/skills/errorHandler';
// Plan 037-B — shared model synthesizer + non-chat baseUrl guard.
import {
  apiProtocolFamily,
  baseUrlProtocolFamily,
  isEndpointCompatibleWithApi,
  isNonChatBaseUrl,
  patchModelInputCapability,
  // ⭐ 同步落盘时的输入模态（视觉能力）解析 —— 见 resolveSyncedModelInput。
  resolveSyncedModelInput,
  // v1.0.33 / fix-13 — 端点↔协议成对的**修正**（入口处用一次，三条路径共用）。
  reconcileProtocolWithEndpoint,
  synthesizeModel,
} from './pi-chat-utils';

// v1.0.10 — Pi extensions own server-side execute() now. Tool definitions
// received over HTTP are still schema-rehydrated (TypeBox metadata doesn't
// survive JSON), but execute() restoration is no longer needed because each
// tool is registered via `pi.registerTool()` inside its extension.
// v1.0.25-pi Stage 5c — `tool-registry.ts` deleted (zero callers after
// the customTools execute() restoration was removed in v1.0.10). The
// MCP bridge's converter is the only JSON-Schema→TypeBox path left.

// ── home dir resolution ────────────────────────────────────────────────
//
// v1.0.31-pi — ClawDao user data root is `CLAWDAO_HOME` (env) or
// `$HOME/ClawDao` (default). The legacy `~/.clawdao/` layout is
// reserved for system config (auth.json, runtimes/, logs/) — see
// `core/paths::clawdao_config_home()` in the Tauri backend. Three
// runtimes (Rust, renderer, sidecar) all read the same env and fall
// back to the same default via `./paths.ts`.

/**
 * Canonical ClawDao user data root for the sidecar.
 *
 * Mirrors `core/paths::clawdao_home()` in the Tauri backend.
 * `CLAWDAO_HOME` env wins; default is `$HOME/ClawDao` (was
 * `~/workspace/` pre-2026-07-22). The legacy `~/.clawdao/` layout
 * is reserved for system config — see
 * `core/paths::clawdao_config_home()` for the system side.
 */

// Re-export the sidecar's canonical helper so existing
// `from './pi-runtime'` callers keep working. Implementation lives in
// `paths.ts` — single source of truth across the sidecar.
export { getClawdaoHome, getClawdaoConfigHome } from './paths';

export function getSessionDir(): string {
  return resolve(getClawdaoHome(), 'sessions');
}

function ensureSessionDir(): string {
  const dir = getSessionDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * ⭐ v1.0.33 / fix-30 —— 压缩事件桥接器（模块级 ⇒ 跨会话共用同一张 pending 配对表）。
 *
 * `publish` 用**惰性 require**（与本文件既有的 ws-bus 加载方式一致）。
 */
const compactionBridge = createCompactionEventBridge({
  publish: (sessionKey, event) => {
    try {
      const { busPublish } = require('./ws-bus') as typeof import('./ws-bus');
      busPublish(sessionKey, event as unknown as never);
    } catch (err) {
      console.warn('[pi-runtime] compaction event publish failed:', err);
    }
  },
  estimateTokensAfter: (sessionKey) => {
    try {
      const file = getSessionFile(sessionKey);
      if (!existsSync(file)) return null;
      const { estimateEffectiveContext } = require('./auto-compact') as typeof import('./auto-compact');
      return estimateEffectiveContext(readFileSync(file, 'utf-8')).tokens;
    } catch {
      return null;
    }
  },
});

export function getSessionFile(key: string): string {
  // ⭐ v1.0.32 / plan 070 W0 —— 映射的**唯一来源**在 `session-identity.ts`。
  //
  // 此前这里与 `token-count.resolveSessionFile` 各维护一份**手抄**映射，
  // 注释里写着「If the runtime's mapping changes, update here」⇒ 改一处忘一处就 404。
  // ⇒ 现在两份都委托 `legacySessionFileFor`（**行为一字不变**；W1 迁移完成后才切新布局）。
  //
  // Legacy 布局（现状，勿改）：
  //   "clawdao:ceo:<id>" → "<sessionDir>/ceo/<id>.jsonl"
  //   "clawdao:<x>"      → "<sessionDir>/<x>.jsonl"
  //   裸 "<x>"            → "<sessionDir>/<x>.jsonl"
  //
  // ⭐⭐ CL-3 —— 但 `<x>` **不再原样当文件名**：`:` 等 Windows 禁用字符会被
  //   转义（`employee:<owner>:<sid>.jsonl` ⇒ `employee%3A<owner>%3A<sid>.jsonl`）。
  //   ⇒ 这里必须先查「便携名」是否存在，否则回落「老名字」（macOS/Linux 上
  //   已存在大量含冒号的历史文件 —— **升级不能把它们变成孤儿**）。
  //   ⚠️ 这是**唯一**的读取入口（全仓 20+ 处都调它）⇒ 老文件兼容在这里一次办好。
  return pickExistingSessionFile(legacySessionFileCandidates(key, getSessionDir()));
}

/**
 * v1.0.33 / plan 074 W3 —— 会话文件超阈值时轮转（切前缀 + 归档）。
 *
 * 阈值可用 `CLAWDAO_SESSION_MAX_BYTES` 覆盖（字节）；设成 `0` ⇒ 关闭轮转。
 */
function sessionMaxBytes(): number {
  const raw = process.env.CLAWDAO_SESSION_MAX_BYTES;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return DEFAULT_MAX_SESSION_BYTES;
}

/**
 * 定点轮转一个会话文件（**必须在 `SessionManager.open` 之前**调用）。
 *
 * 失败**绝不影响会话可用性** ⇒ 任何异常都只记日志、照常打开。
 */
function rotateSessionIfOversized(file: string): void {
  const maxBytes = sessionMaxBytes();
  if (maxBytes <= 0) return;
  try {
    if (!existsSync(file)) return;
    if (statSync(file).size <= maxBytes) return;
    const res = rotateSessionFile(file, { maxBytes });
    if (res.action === 'rotate') {
      console.log(
        `[pi-runtime] session rotated: ${file} ${(res.totalBytes / 1e6).toFixed(1)}MB → ` +
          `${((res.totalBytes - res.cutBytes) / 1e6).toFixed(1)}MB ` +
          `(cut ${res.cutCount} entries, archive: ${res.archivePath})`,
      );
    }
  } catch (err) {
    console.warn(`[pi-runtime] session rotation failed for ${file}:`, err);
  }
}

/**
 * Map an FE `employeeId` to its canonical Pi sessionKey. The convention
 * is `clawdao:employee:<id>` for normal employees and `clawdao:ceo:<id>`
 * for per-session CEO (v1.0.30+: each CEO FE session gets its own .jsonl
 * under `sessions/ceo/` instead of all CEO turns sharing one file).
 *
 * Keep in lock-step with {@link getSessionFile} and
 * `token-count.ts:resolveSessionFile`.
 *
 * ⭐ v1.0.32 / plan 070 W0 —— 实现**下沉**到 `session-identity.ts`
 *   （`legacySessionKeyOf`），保证「CEO 前缀的判断只有一处」。
 *   ⚠️ **行为一字不变**；W2 之后本函数退役
 *   （改用 `buildSessionKey(sessionId)` + 索引反查 owner）。
 */
export function employeeIdToSessionKey(employeeId: string): string {
  return legacySessionKeyOf(employeeId);
}

/**
 * v1.0.33 — `employeeIdToSessionKey` 的逆映射。
 *
 * 为什么需要：`_employeeEntries` 这张运行时表**按 employeeId 存**
 * （`ceo:ceo-1792458656569-15`），而路由层拿到的**全是 sessionKey**
 * （`clawdao:ceo:ceo-1792458656569-15`）。压缩、模型窗口查询这些
 * 需要「拿到活着的 SDK session」的能力，都得先做这次转换。
 *
 * 与 `employeeIdToSessionKey` 严格互逆（见 __tests__/sessionKeyRoundTrip）。
 *
 * ⭐ v1.0.32 / plan 070 W0 —— 实现**下沉**到 `session-identity.ts`
 *   （`legacyEmployeeIdOf`）。
 *   ⚠️ 注意它与 `normalizeSessionRef` **故意不同**：本函数只「整体剥前缀」，
 *   不会把 `clawdao:employee:alex:sub-1` 拆成 owner/session ⇒ 迁移期不可互换。
 */
export function sessionKeyToEmployeeId(sessionKey: string): string {
  return legacyEmployeeIdOf(sessionKey);
}

/**
 * v1.0.33 — 按 sessionKey 找运行中的会话条目。
 *
 * 找不到返回 `undefined`（会话未加载 / 冷启动），调用方要能优雅降级。
 */
export function getEntryBySessionKey(sessionKey: string): SessionEntry | undefined {
  const direct = _employeeEntries.get(sessionKey);
  if (direct) return direct;
  return _employeeEntries.get(sessionKeyToEmployeeId(sessionKey));
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-46 —— **技能清单热加载**（装完即用）。
 *
 * ## 为什么需要它
 *
 * 技能的**权威清单是 SDK 的 `resourceLoader.getSkills()`**（coding-standards §10），
 * 而它在**会话创建时**扫一次盘 ⇒ 之后新装的技能**不在清单里**：
 * · `load_skill` 取不到 ⇒ LLM 喊「这个技能怎么用」都拿不到正文；
 * · 每轮按需层也匹配不到 ⇒ 新技能等于没装。
 *
 * ## 为什么用 `extendResources` 而不是 `reload()`
 *
 * · `resourceLoader.reload()` 会**重载扩展运行时** ⇒ SDK 明写
 *   「reload 之后不要再用旧的扩展 ctx」（`extensions/loader.js`）⇒
 *   **在工具执行过程中调它会把当前这一轮打坏**。
 * · `extendResources({ skillPaths })` 只做一件事：
 *   `updateSkillsFromPaths(...)` ⇒ **只重扫技能目录** ⇒
 *   `skillsOverride`（= `trimSkillDescriptions`）跟着重跑 ⇒
 *   `skillCatalogRef.skills` 立刻变成最新清单 ⇒ **不动扩展、不动 ctx**。
 *
 * ## 为什么「当前会话」就够用（不用重建会话）
 *
 * SDK 的 `session.systemPrompt` 是**创建时钉死、没有 setter** ⇒
 * 新装的用户技能进不了**当前会话**的恒定层。
 * 但：`load_skill`（现读）与**每轮按需层**（也是现读 `skillCatalogRef`）
 * 都能**立刻**看到它 ⇒ 当前会话**够用**；
 * 下一个会话建起来时，它自然进恒定层。
 */
export async function refreshSkillCatalog(sessionKey: string): Promise<{
  ok: boolean;
  total: number;
  added: string[];
  reason?: string;
}> {
  const before = new Set(skillCatalogRef.skills.map((s) => s.name));
  const entry = getEntryBySessionKey(sessionKey);
  if (!entry?.resourceLoader) {
    return {
      ok: false,
      total: skillCatalogRef.skills.length,
      added: [],
      reason: `会话 ${sessionKey} 未加载（没有 resourceLoader）`,
    };
  }
  try {
    // ⭐ 只重扫技能目录 —— 不 reload 扩展（reload 会让当前回合的扩展 ctx 失效）。
    (entry.resourceLoader as unknown as {
      extendResources: (paths: { skillPaths: string[] }) => void;
    }).extendResources({ skillPaths: loadAdditionalSkillPaths() });
  } catch (err) {
    return {
      ok: false,
      total: skillCatalogRef.skills.length,
      added: [],
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  const added = skillCatalogRef.skills
    .filter((s) => !before.has(s.name))
    .map((s) => s.name);
  console.log(
    `[pi-runtime] skill catalog refreshed for ${sessionKey}: ` +
      `${skillCatalogRef.skills.length} skill(s), +${added.length}` +
      (added.length ? ` (${added.join(', ')})` : ''),
  );
  return { ok: true, total: skillCatalogRef.skills.length, added };
}

// ── cwd boundary validation (v1.0.25-pi Stage 2) ──────────────────────
//
// Pi's native tools (read/write/edit/bash) operate against `cwd` with
// no sandboxing — a malicious or buggy LLM can `bash rm -rf` anything
// on the host. The plan §3.2 said: "复用 `buildCwdRule` 已声明的边界
// 语义，落到代码而非仅提示词". So the prompt-only rule becomes a
// runtime guard. See validateCwd() in `./cwd.ts` for the current rules.

/**
 * v1.0.25-pi Stage 2 — cwd boundary validation.
 *
 * The previous implementation was POSIX-only (`p.startsWith('/')`),
 * which silently misclassified valid Windows paths like `C:\Users\…`
 * as relative and rejected every CEO/Employee prompt on Windows
 * hosts. We now delegate to Node/Bun's platform-aware
 * `path.isAbsolute()`, which handles:
 *   - POSIX: `/foo`, `/`
 *   - Windows: `C:\foo`, `C:/foo`, `\\server\share\foo` (UNC)
 *   - drive-relative `C:foo` is correctly NOT absolute
 *
 * Behavior:
 *   1. Empty/undefined → undefined (session uses SDK default cwd).
 *   2. CLAWDAO_CWD_ALLOW_ANY=1 → skip all checks (escape hatch).
 *   3. Must be absolute (per platform rules above).
 *   4. Must resolve to an existing directory. If the path does not
 *      exist BUT its parent does, we auto-create it (`mkdirSync`
 *      recursive) — covers the common case where the user data root
 *      (`~/ClawDao`) hasn't been touched yet this session. We never
 *      auto-create a deeply-nested path the caller clearly didn't
 *      intend; if the parent also doesn't exist we fail loudly with
 *      a useful error so the renderer can prompt the user.
 *   5. Must be a real directory (not a file / dangling symlink).
 *   6. Optional allow-list via `CLAWDAO_CWD_ALLOW_ROOTS` (colon-
 *      separated). Empty list = any absolute path accepted.
 */
// v1.0.31-pi: validateCwd moved to `./cwd.ts` so it can be unit-tested
// without pulling in the full Pi runtime (and its `@earendil-works/
// pi-coding-agent` import chain). Re-exported here for callers that
// already import from this module.
import { validateCwd } from './cwd';
// plan 065 Δ282 — 官方网关的每轮凭证下发（复用 SDK 自带的 non-persistent
// overlay，见该文件头「为什么这一刀是复用而不是实现」）。
import {
  applyGatewayCredential,
  asCredentialSink,
} from './official-gateway-credential';
export { validateCwd };


// ── auth storage ───────────────────────────────────────────────────────

async function createModelRuntime(): Promise<ModelRuntime> {
  // v1.0.27-pi — both auth.json AND models.json live under
  // `~/.clawdao/` (system config root), the same folder that already
  // holds the 0600-credential file. Previous design (v1.0.25-pi Stage 3)
  // split them: `~/.clawdao/auth.json` for keys (0600) and
  // `~/ClawDao/models.json` for the model registry. The split was
  // conceptually tidy but caused two operational headaches:
  //
  //   1. **Two files in two places** — a user looking at the dot-folder
  //      would only see auth.json and assume the model config was lost.
  //      Most debug screenshots in the v1.0.26 ship cycle were
  //      "auth.json is empty" reports from users who'd added their
  //      model in the wrong place.
  //   2. **Migration drift** — the `models-store.json` legacy file
  //      (mtime 8/20 in the user's install) and the canonical
  //      `~/ClawDao/models.json` the sidecar actually reads are
  //      two different paths. Three files (`auth.json`,
  //      `models-store.json`, `models.json`) across two folders
  //      (`~/.clawdao/`, `~/ClawDao/`) was the worst of both worlds.
  //
  // Plan 36 — single source of truth under `~/.clawdao/`:
  //   - `auth.json`   — API keys (0600, written by /api/auth/set)
  //   - `models.json` — per-provider model registry (the pi-ai
  //                     ModelRegistry file, written by the
  //                     renderer's /api/auth/set + /api/auth/reload
  //                     flow when the user pins a model)
  //
  // migrateModelsJson() below moves any pre-existing
  // `~/ClawDao/models.json` (or the legacy `models-store.json` form)
  // into the new path on first boot. Safe to call repeatedly.
  const authPath = resolve(getClawdaoConfigHome(), 'auth.json');
  const modelsPath = resolve(getClawdaoConfigHome(), 'models.json');
  await migrateModelsJson();
  return ModelRuntime.create({ authPath, modelsPath });
}

/** Migrate `~/ClawDao/models.json` (or the legacy `models-store.json`)
 *  to `~/.clawdao/models.json`. Runs once at sidecar startup; no-op
 *  if the new file already exists or the old one doesn't. */
async function migrateModelsJson(): Promise<void> {
  const newFile = resolve(getClawdaoConfigHome(), 'models.json');
  if (existsSync(newFile)) return;

  // Try the canonical user-data path first, then the legacy filename.
  const candidates = [
    resolve(getClawdaoHome(), 'models.json'),
    resolve(getClawdaoHome(), 'models-store.json'),
    resolve(getClawdaoConfigHome(), 'models-store.json'),
  ];

  for (const oldFile of candidates) {
    if (!existsSync(oldFile)) continue;
    try {
      const payload = readFileSync(oldFile, 'utf-8');
      writeFileSync(newFile, payload, 'utf-8');
      try { chmodSync(newFile, 0o600); } catch { /* best-effort */ }
      console.log(
        `[pi-runtime] Migrated ${oldFile} → ${newFile} (${payload.length} bytes)`,
      );
      return;
    } catch (err) {
      console.warn(
        `[pi-runtime] models.json migration skipped: ${oldFile} → ${newFile} failed:`,
        err,
      );
    }
  }
}

/** Plan 038 P2.4 — one-shot migration of legacy session JSONL files.
 *  Pre-2026-07-24 sessions were written to `~/.clawdao/sessions/`
 *  (system config root); they now live in `~/ClawDao/sessions/`
 *  (`getSessionDir()`). The Rust-side 2026-07-24 home migration only
 *  moved sessions when the user accepted the prompt, so users who
 *  skipped it still have a stale legacy dir on disk that misleads
 *  employees/tools reading their own session files. Runs once at
 *  sidecar startup; idempotent. Never overwrites an existing target
 *  file — same-name files are skipped with a warn. */
export function migrateLegacySessionsDir(): void {
  const legacyDir = resolve(getClawdaoConfigHome(), 'sessions');
  if (!existsSync(legacyDir)) return;

  const targetDir = ensureSessionDir();
  let moved = 0;
  let remaining = 0;
  for (const name of readdirSync(legacyDir)) {
    const src = resolve(legacyDir, name);
    if (!statSync(src).isFile()) { remaining++; continue; }
    const dst = resolve(targetDir, name);
    if (existsSync(dst)) {
      console.warn(`[pi-runtime] legacy session migration: skip ${src} — target already exists (${dst})`);
      remaining++;
      continue;
    }
    try {
      try {
        renameSync(src, dst);
      } catch {
        // Cross-device (EXDEV) fallback: copy then unlink.
        copyFileSync(src, dst);
        unlinkSync(src);
      }
      moved++;
    } catch (err) {
      console.warn(`[pi-runtime] legacy session migration: move failed ${src} → ${dst}:`, err);
      remaining++;
    }
  }

  // Remove the legacy dir only when fully drained; skipped files keep
  // it alive so nothing is silently lost.
  if (readdirSync(legacyDir).length === 0) {
    rmdirSync(legacyDir);
    console.log(`[pi-runtime] legacy sessions migrated (${moved} file(s)) and ${legacyDir} removed`);
  } else if (moved > 0 || remaining > 0) {
    console.warn(`[pi-runtime] legacy sessions dir kept at ${legacyDir}: ${remaining} entr${remaining === 1 ? 'y' : 'ies'} not migrated (see warnings above)`);
  }
}

// ── ensure ClawDao user data root exists ─────────────────────────────

/** Ensure `~/ClawDao` (or `$CLAWDAO_HOME`) user data root exists. */
function ensureClawdaoDir(): void {
  const dir = getClawdaoHome();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  // NOTE: auth.json creation moved to ensureClawdaoConfigDir() (v1.0.25 bug 007).
  // Credentials belong in system config root (~/.clawdao/), not user data root.
}

/** Ensure `~/.clawdao/` system config root exists with valid auth.json.
 *  Credentials (auth.json) go here because this directory holds 0600-
 *  permission files — see `core/paths::clawdao_config_home()` in Rust. */
function ensureClawdaoConfigDir(): void {
  const dir = getClawdaoConfigHome();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const authFile = resolve(dir, 'auth.json');
  if (!existsSync(authFile)) {
    writeFileSync(authFile, JSON.stringify({}, null, 2), 'utf-8');
    try { chmodSync(authFile, 0o600); } catch { /* best-effort */ }
    console.log('[pi-runtime] Initialized empty auth.json at', authFile);
  }
}

// ── types ───────────────────────────────────────────────────────────────

interface SessionEntry {
  key: string;
  /**
   * ⭐ v1.0.32 / plan 070 W2 —— **会话的唯一身份**。
   *
   * ## 它是什么
   *
   * 全局唯一的会话 id，**由 ClawDao 创建**（`ensureSessionFileWithId` 写进
   * JSONL header 的 `id`）⇒ 与 SDK 的 `manager.getSessionId()` **物理同源**
   * （同一个字符串，不是「碰巧相等」）。
   *
   * ## 为什么单独存一个 key
   *
   * `key`（sessionKey，如 `clawdao:ceo:ceo-1792840261794-1`）是 **ClawDao 自己的**，
   * 而 Pi 扩展里的 `ctx.sessionManager.getSessionId()` 是 **SDK 的**（真机取证：
   * `~/ClawDao/sessions/ceo/ceo-1792840261794-1.jsonl` 第一行的 `id` =
   * `01a16d9c-2fc1-735d-b676-1bdb943ebf82`，是 UUID，**不等于**文件名）。
   *
   * ⇒ 凡是「侧写 ↔ 扩展」共享的状态（回合预算 / 硬收尾原因）**必须**用这个
   *   key，否则两侧操作的是 Map 里**不同的条目** ⇒ 侧写的重置对扩展无效。
   *
   * ⭐ fix-27 实测：2026-10-24 之前侧写用 `entry.key` 重置预算、扩展用 sessionId
   *   计数 ⇒ 重置**完全无效** ⇒ 回合级预算退化成「**会话级永久配额**」
   *   ⇒ 同一进程内跑满 200 步后，该会话的每一次工具调用都被拦、**永久锁死**
   *   （只有重启 sidecar 才解锁）。
   */
  sessionId: string;
  /**
   * ⭐ v1.0.32 / plan 070 W2 —— **会话归属的角色**（`'ceo'` | employeeId）。
   *
   * ⭐ **不可变**：owner 变了（改名 / 转岗）session id 与 key 都不能变。
   * 兼容期从 sessionKey 推导；新形态下从 `sessions/index.json` 反查
   * ⇒ 推不出时为 `null`（**不许猜**）。
   */
  ownerId: string | null;
  session: AgentSession;
  /**
   * ⭐⭐ v1.0.33 / fix-46 —— SDK 的**资源加载器**（只保留 `reload` 能力）。
   *
   * 为什么留着它：`reload()` 会**重扫技能目录**并重跑 `skillsOverride`
   * ⇒ `skillCatalogRef.skills` 立刻变成最新清单 ⇒ **当前会话热加载**的实现基础。
   * （SDK 的 `session.systemPrompt` 是创建时钉死的、没有 setter ⇒ 恒定层
   *   进不了当前会话；但 `load_skill` 与每轮按需层都是现读 ⇒ 够用。）
   */
  resourceLoader?: { reload: (options?: unknown) => Promise<void> };
  /**
   * ⭐ v1.0.32 / plan 071 W1 —— 会话当前的工作目录（= 用户选的应用）。
   *
   * 派工**必须**带上它：否则被派的员工会在自己的默认/上一次目录里干活
   * ⇒ 写错项目、污染别的应用（最危险的一类错）。
   */
  cwd: string | undefined;
  /**
   * ⭐ v1.0.35 / plan 129 —— **项目上下文注入状态**（会话级去重）。
   *
   * 同一会话里同一份 8 KB 项目文档被每轮重发（实测占 user 文本 57.9%）
   * ⇒ 首轮全量注入，之后只带指针；cwd 变了 / 压缩过了 ⇒ 全量重灌。
   */
  projectContext?: ProjectContextState;
  subscribers: Set<(event: AgentEvent) => void>;
  /**
   * plan 039 (v1.0.29) — last-known active tool set. Snapped
   * every time `setActiveToolsByName` is called in
   * `promptEmployee`. The renderer reads this via
   * `GET /api/employee/:id/tools` to render the
   * "extension tools" badge on the CEO 老板页 without
   * re-deriving the active set from the capabilityId
   * allowlist. `null` means "never set" — endpoint surfaces
   * all tools as `active: true` in that case (matches the
   * pre-v1.0.29 "no gating applied" UX).
   */
  activeToolNames: string[] | null;
}

export interface AgentEvent {
  type: string;
  timestamp: string;
  payload: unknown;
}

// ponytail: removed CEO_SYSTEM_PROMPT — plan 18 stage 2 deleted the
// `/api/ceo/prompt` endpoint + `promptCeo` wrapper. The CEO now routes
// through the employee channel (employeeId='ceo'), and the CEO role
// prompt is set by the renderer in the request body — no longer baked
// into the sidecar.

// v1.0.25-pi Stage 1.4 — DSML grayscale switch (plan §6 risk mitigation).
// Set `CLAWDAO_DSML_FALLBACK=1` to restore the pre-Stage-1 behavior:
//   - system prompt NOT passed via resourceLoaderOptions (so the SDK
//     returns its default and we keep the per-turn `[系统指令]` prepend)
//   - DSML detection in mapEvent is re-enabled so `<|DSML|invoke...>`
//     text emitted by the model still gets parsed as tool events
//   - splitDsml() helper is restored
// Default (unset) is the root-cause-fix path. This switch is intended
// for one release cycle as a safety net during Stage 1 rollout, then
// the fallback code is removed.
const DSML_FALLBACK = process.env.CLAWDAO_DSML_FALLBACK === '1';

// ── runtime state ───────────────────────────────────────────────────────

// v1.0.25-pi Stage 3 — 0.80.x collapsed AuthStorage + ModelRegistry into
// a single ModelRuntime; the `_authStorage` / `_modelRegistry` pair is
// replaced by one `_modelRuntime` (lazily initialized on first use).
let _modelRuntime: ModelRuntime | null = null;

/**
 * ⭐ 测试注入点：替换 / 重置模块级 `ModelRuntime`。
 *
 * ## 为什么需要（不是为测试而测试，是为了**隔离**）
 *
 * `_modelRuntime` 是**进程级单例**，绑定到**第一次**调用时的
 * `getClawdaoConfigHome()`。而 `bun test` 在**同一进程**里跑完所有文件 ⇒
 * 先跑的文件已经把它钉在自己那个临时目录 ⇒ 后跑的文件往自己 temp 里写的
 * `models.json` 对单例**不可见** ⇒ 同一个测试单跑绿、全量跑红。
 *
 * 这与 `SyncModelsOptions.runtime` 是**同一个手法**（注入一个绑定到指定
 * 配置目录的 runtime），不是第二套机制。
 *
 * ⚠️ 生产代码不调用（仅 `__tests__/vision-capability-e2e.test.ts` 用）。
 */
export function setModelRuntimeForTests(runtime: ModelRuntime | null): void {
  _modelRuntime = runtime;
}
// ponytail: removed `_ceoEntry` / `_ceoEntryFingerprint` — plan 18 stage 2.
// CEO reuses the employee channel (`employeeId='ceo'`), so the employee
// Map is the single cache for both. Two parallel caches invited drift
// where the same logical session could land in two different JSONLs.
const _employeeEntries = new Map<string, SessionEntry>();

/**
 * ⭐ v1.0.32 / plan 071 W2 —— **收窄注入 system prompt 的技能目录**。
 *
 * 真机取证（2026-10-25）：CEO 会话的 system sections =
 * `preamble 741 + project_context 17,149 + **skills 133,484** + cwd 73`
 * ≈ **151,447 字符** ⇒ SDK 注入的技能目录**占 88%**。
 * （074/075 的瘦身量的是 `body.systemPrompt?.length` —— 那个对象被丢弃了，
 *   所以「≤9,000 字符」的闸门量的是空气。）
 *
 * ⚠️ 这里**只截断 description，不删技能** ⇒
 *   - system prompt 里的 `<available_skills>` 大幅变短；
 *   - `load_skill` 仍然能按 `filePath` 取到**全文**（清单没少一条）。
 */
/**
 * ⭐ v1.0.32 / plan 071 W2 —— `load_skill` 工具的技能清单（**完整**版）。
 *
 * ⚠️ 提到模块级的原因：`skillsOverride` 回调在 createSession **之外**被调用
 *   （它是 SDK 传给资源加载器的钩子）⇒ 那里拿不到函数内的局部变量。
 */
const skillCatalogRef: {
  skills: Array<{
    name: string;
    description: string;
    filePath: string;
    baseDir: string;
    /** ⭐ v1.0.33 / fix-41 —— 构建期推断的**中文标签**（中文召回的主力信号）。 */
    tags?: string[];
    /** ⭐ v1.0.33 / fix-41 —— 构建期分类（整类意图路由用）。 */
    category?: string;
  }>;
} = { skills: [] };

/**
 * ⭐ v1.0.32 / plan 071 W2 —— 收窄注入 system prompt 的技能目录。
 *
 * ⚠️⭐ **两个清单必须分开**（这是本函数最要紧的一点）：
 * - `base.skills` = **SDK 未收窄**的完整清单 ⇒ 这里**先把它捕获下来**给
 *   `load_skill` 用 ⇒ `load_skill` 仍能取到**完整描述与路径**；
 * - 返回给 SDK 的 = **描述被截断**的副本 ⇒ 只影响注入 prompt 的那一块。
 *
 *   （不这样做的话：`getSkills()` 返回的是收窄后的副本 ⇒ `load_skill`
 *     拿到的 description 也是截断的 ⇒ 模型按需取技能时信息变少 ⇒ **召回下降**。）
 */
function trimSkillDescriptions(base: {
  skills: Skill[];
  diagnostics: ResourceDiagnostic[];
}): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
  // ① 捕获**完整**清单（`load_skill` 的唯一真值 —— 描述与路径都在）
  try {
    skillCatalogRef.skills = (base.skills ?? []).map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
      // ⭐⭐ v1.0.33 / fix-41 —— **补上中文标签与分类**。
      //   SDK 发现出来的技能只有 {name, description, filePath, baseDir}
      //   ⇒ 没有中文语义层 ⇒ 中文意图召回整体失效
      //   （这正是「sidecar 按需层真机命中 0 次」的原因之二）。
      //   来源：构建期生成目录（与前端同一份生成器 ⇒ 不会漂移）。
      tags: tagsForSkillId(s.name) as string[] | undefined,
      category: categoryForSkillId(s.name) || undefined,
    }));
  } catch (err) {
    console.warn('[pi-runtime] skill catalog capture failed:', err);
  }
  // ② **恒定层只留核心技能**（用户自建/安装的），其余靠**每轮按需层**发现。
  //
  //    实测（258 条）：全量注入 = 122,292 字符；只留名字 = 30,966；
  //    **只留核心（通常几条）= 几百字符** ⇒ 注入 prompt 的技能块几乎归零。
  //
  //    ⭐ 代价（已知且被补偿）：模型在恒定层看不到内置大库的技能**做什么**
  //    ⇒ 由**每轮按需层**（`buildOnDemandSkillsBlock`，意图命中即补全
  //       描述 + 路径）补上 ⇒ 召回率由 plan 071 §6 ④ 的判据链兜底
  //       （实测 13/13 真实意图命中，见 fix-71 守卫）。
  //
  //    ⭐ `load_skill` 仍能按名字取**任意**技能全文（清单是完整的那份）。
  const { core } = partitionSkills(
    (base.skills ?? []).map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
    })),
    userSkillRoots(),
  );
  console.log(
    `[pi-runtime] skill layers: constant=${core.length} (user-installed), ` +
      `on-demand=${(base.skills ?? []).length - core.length} (matched per turn)`,
  );
  return {
    ...base,
    skills: core.map((s) => ({
      ...s,
      description: s.description ?? '',
      filePath: s.filePath ?? '',
    })) as Skill[],
  };
}

/** 用户技能根（`~/.clawdao/skills` 与 `~/.clawdao/config/skills`）—— 恒定层的判定依据。 */
function userSkillRoots(): string[] {
  try {
    const { getClawdaoConfigHome } = require('./paths') as typeof import('./paths');
    const base = getClawdaoConfigHome();
    return [`${base}/skills`, `${base}/config/skills`];
  } catch {
    return [];
  }
}

/**
 * ⭐ v1.0.32 / plan 071 W1 —— **sidecar 原生派工扩展**（进程内直调 promptEmployee）。
 *
 * ⚠️ 依赖**注入**而不是直接 import ⇒ 避免 extensions ↔ pi-runtime 的循环依赖。
 *
 * ⭐⭐ v1.0.34 / plan 093 —— **改成 per-session 工厂**。
 *
 * 旧形态是**模块级单例**（所有会话共用同一份扩展实例）⇒ 扩展无法知道
 * 「我是哪个会话的」⇒ 只能运行时反查「最近活跃会话」⇒ 并发时**认错**
 * （真机 2026-11-06：CEO 的派工被算成了 Jobs 的 ⇒ `CANNOT_DELEGATE`）。
 *
 * ⇒ 现在 deps 拆成「与会话无关的底座」+「每个会话注入自己的 sessionKey」，
 *   扩展实例在 `extensionFactories` 里**按会话创建**。
 */
const dispatchDepsBase: Omit<DispatchDeps, 'sessionKey'> = {
  getSessionContext: (sessionKey: string): DispatchSessionContext | null => {
    for (const entry of _employeeEntries.values()) {
      if (entry.key === sessionKey) {
        // ⭐ fix-52 —— 把**发起会话当前实际模型**带出去：员工设「跟随 CEO」
        //   时，dispatch 用它兜底（CEO 记录不可解析时不至于不 pin）。
        const model = entry.session.model as { provider?: string; id?: string } | undefined;
        return {
          sessionKey: entry.key,
          ownerId: entry.ownerId,
          cwd: entry.cwd,
          model:
            model?.provider && model?.id
              ? { provider: model.provider, id: model.id }
              : undefined,
          // ⭐ v1.0.33 / fix-53 —— 发起会话绑定的**应用**：派工的新任务会话
          //   继承它 ⇒ 侧栏按应用分组（用户 2026-10-31 截图）。
          project: getSessionProjectBinding(entry.key),
        };
      }
    }
    return null;
  },
  promptEmployee: (employeeId: string, req) =>
    promptEmployee(employeeId, req as unknown as EmployeePromptRequest),
  // ⭐ v1.0.33 / fix-53 —— 按任务目录反查应用（绑定表的逆查）。
  resolveProjectByPath: (path) => findSessionProjectByPath(path),
  // ⭐ v1.0.33 / fix-53 —— 新任务会话的应用绑定（写入 `session-projects.json`）。
  bindSessionProject: (sessionKey, project) =>
    setSessionProject(sessionKey, {
      ...(project.projectId ? { projectId: project.projectId } : {}),
      ...(project.projectPath ? { projectPath: project.projectPath } : {}),
    }),
  // ⭐⭐ v1.0.34 / plan 093 —— 重派时**终止上一单**（用户 2026-11-06 诉求①）。
  // ⭐ v1.0.36 / plan 145 —— `reason` 透传（派工取代 ⇒ 如实说「被新的派工取代」，
  //   不再谎称「用户点了停止」）。
  cancelActivePrompt: (sessionKey: string, reason?: string) =>
    cancelActivePrompt(sessionKey, reason),
  listActiveDispatches: () => listActiveDispatches(),
  supersedeDispatch: (dispatchId: string, supersededBy: string) =>
    supersedeDispatchSnapshot(dispatchId, supersededBy),
  // ⭐⭐⭐ v1.0.37 / plan 147 —— 这个会话**此刻有没有在跑的回合**。
  //
  // ⚠️ 为什么必须有它：派工快照的 `status` 绑定的是 `promptEmployee()` 的
  //   **那一回合**；员工会话**可以在回报之后被继续驱动**（答案回流 /
  //   用户追问）⇒ 「快照 done」≠「员工不跑了」。
  //   真机 2026-11-24：两个员工会话同时发布同一个版本（87 秒重叠），
  //   notes 被两个写入者互相覆盖 —— 取代判据只看 status ⇒ 没停掉。
  //
  // ⇒ 取代判据改成「快照 running **或** 会话仍在跑」（见 dispatch-supersede）。
  isSessionBusy: (sessionKey: string) => hasActivePrompt(sessionKey),
  // ⭐⭐⭐ v1.0.39 / plan 177 —— 排队中的单（没有活跃回合）只能从队列里摘掉。
  cancelQueued: (dispatchId: string) => cancelQueuedDispatch(dispatchId),
};

/** ⭐ v1.0.34 / plan 093 —— **按会话**造一份派工扩展（闭包持有 sessionKey）。 */
function createDispatchExtensionFor(sessionKey: string) {
  return createDispatchToEmployeeExtension({ ...dispatchDepsBase, sessionKey });
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 156 —— **派工控制工具**的依赖（查在途 / 停掉一单）。
 *
 * ⚠️ 与 `dispatchDepsBase` **共用同一批原语**（不造第二份真相源）：
 *   `listActiveDispatches` / `supersedeDispatchSnapshot` / `cancelActivePrompt`。
 */
const dispatchControlDeps = {
  listActiveDispatches: () => listActiveDispatches(),
  supersedeDispatch: (
    dispatchId: string,
    supersededBy: string,
    opts?: { error?: string; reason?: string },
  ) => supersedeDispatchSnapshot(dispatchId, supersededBy, opts),
  cancelActivePrompt: (sessionKey: string, reason?: string) =>
    cancelActivePrompt(sessionKey, reason),
  // ⭐⭐⭐ v1.0.39 / plan 177 —— CEO 也能取消**排队中**的单。
  cancelQueued: (dispatchId: string) => cancelQueuedDispatch(dispatchId),
};
/** Track fingerprint (tools + cwd) per employee session so we recreate when either changes. */
const _employeeToolVersion = new Map<string, string>();

// ── event mapping ───────────────────────────────────────────────────────

/**
 * Extract concatenated text from an AgentMessage.content array.
 * The Pi SDK uses arrays of content blocks ({ type: "text", text: "..." }).
 */
function extractMessageText(msg: unknown): string {
  if (!msg || typeof msg !== 'object') return '';
  const m = msg as Record<string, unknown>;
  const content = m.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c: unknown) => c && typeof c === 'object' && (c as Record<string, unknown>).type === 'text')
    .map((c: unknown) => String((c as Record<string, unknown>).text ?? ''))
    .join('');
}

/**
 * v1.0.25-pi Stage 1.4 — read the assistant reply straight from the
 * session's persisted message list. The Pi SDK keeps a complete message
 * log in `session.messages` (verified in agent-session.d.ts:285), so the
 * authoritative reply text is `messages.at(-1)` when it's an assistant
 * message. Replaces the old "collect events + setTimeout(100) + 三层兜底"
 * path, which only existed to recover text that the SDK had delivered
 * but the renderer couldn't see.
 */
function extractLastAssistantText(messages: ReadonlyArray<unknown> | undefined): string {
  if (!messages || messages.length === 0) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Record<string, unknown> | undefined;
    if (m?.role === 'assistant') {
      return extractMessageText(m);
    }
  }
  return '';
}

/**
 * v1.0.32 (plan 066) + v1.0.33 — provider 失败 / 输出截断的识别。
 *
 * 实现在 `assistant-failure.ts`（独立模块，好让 Bun 的隔离单测能直接覆盖
 * —— `pi-runtime.ts` 会拉进 `db.ts → node:sqlite`）。
 */
export {
  extractAssistantFailure,
  extractAssistantFailureFromEvents,
  type AssistantFailure,
  type AssistantFailureKind,
  type AssistantTruncationCause,
} from './assistant-failure.js';

// plan 039 (v1.0.29) — `mapEvent` is now exported (was module-private
// pre-v1.0.29) so the new `__tests__/mapEvent.test.ts` regression
// suite can exercise the G1/G2/G3/G4 invariants without spinning
// up a real Pi SDK session. The mapping is still invoked by the
// `session.subscribe` path inside `getEntry(...).subscribers` for
// normal in-process subscribers, plus the ws-bus SSE path — those
// callers are unchanged.
export function mapEvent(event: AgentSessionEvent): AgentEvent {
  const timestamp = new Date().toISOString();
  const e = event as { type?: string; [k: string]: unknown };
  const t = e.type ?? 'unknown';
  const extractText = () => {
    if (typeof e.text === 'string') return e.text;
    if (typeof e.content === 'string') return e.content;
    if (typeof e.message === 'string') return e.message;
    try { return JSON.stringify(event); } catch { return String(event); }
  };

  // Pi SDK Agent event types (from @earendil-works/pi-agent-core):
  //   message_start, message_update, message_end
  //   tool_execution_start, tool_execution_end
  //   turn_start, turn_end, agent_start, agent_end

  // ── Text content events ──────────────────────────────────────────────
  // message_end carries the final complete message with content array.
  //
  // plan 039 (v1.0.29) — STOP emitting `task_output { text: 完整文本 }`
  // for `message_end`. Pre-v1.0.29 this duplicated the streaming
  // `text` deltas: the renderer saw "💬 ...partial..." rows from
  // message_update AND a final "💬 完整文本" row from message_end,
  // which appeared as a duplicate entry in the execSteps timeline.
  // The complete text already reaches the renderer via the
  // `/api/employee/:id/prompt` response body (`result.reply`, set by
  // `extractLastAssistantText` after the SDK session settles), so
  // re-emitting it as an event is pure waste. We KEEP the DSML
  // detection path because DSML invocations still need to be split
  // out of the assistant text into individual tool events.
  if (t === 'message_end') {
    const role = (e.message as Record<string, unknown> | undefined)?.role;
    if (role !== 'assistant') {
      return { type: 'unknown', timestamp, payload: { event: e } };
    }
    const text = extractMessageText(e.message);
    // DSML_FALLBACK — re-enabled path for safety-net release: when the
    // SDK default system prompt is in effect (because Stage 1.1 wiring
    // is bypassed), the LLM may emit `<|DSML|invoke...>` text instead of
    // structured tool_calls. Re-split it so tool events still surface.
    if (DSML_FALLBACK && text.includes('<|DSML|')) {
      const slices = splitDsml(text);
      if (slices.length > 1 || (slices.length === 1 && slices[0].kind !== 'text')) {
        const first = slices[0];
        if (first.kind === 'text') {
          // plan 039 — only emit task_output for the text-prefix
          // portion of a DSML response, NOT the whole message_end
          // (we'd still double-print the text the streaming deltas
          // already covered). The DSML invocations become their own
          // tool_event rows below.
          return { type: 'task_output', timestamp, payload: { text: first.text } };
        }
        return { type: 'tool_event', timestamp, payload: { kind: 'dsml', data: { dsml: first.raw, invoke: first.invoke, parameter: first.parameter, toolName: first.toolName } } };
      }
    }
    // plan 039 — silent drop. Renderer picks up the full text from
    // `result.reply` in the prompt response. Returning `null` here
    // would mean the type signature grows an `AgentEvent | null`
    // union; we instead return a no-op `unknown` event so the
    // downstream subscription pipeline still sees exactly one
    // event per `message_end` (used by `session-end` counters in
    // the subscription layer).
    return { type: 'unknown', timestamp, payload: { event: e, __plan039_silent_drop: true } };
  }

  // message_update carries streaming deltas. Emit as 'text' so the
  // downstream SSE consumer (pi-gateway.ts) can render incrementally.
  //
  // v1.0.25-pi Stage 1.2 — the SDK's AssistantMessageEvent union has
  // `text_delta` / `thinking_delta` / `toolcall_delta`. The previous code
  // expected a `content` block shape that doesn't exist in the union, so
  // EVERY streaming delta silently fell through to `{ type: 'text', text: '' }`
  // — explaining why SSE "streamed" in name only (UI got nothing until
  // message_end delivered the whole turn).
  //
  // ⚠️ Δ141 更正两处**会腐化的注释**：
  //  ① 原文引用的 `types.d.ts:257/271` **已经指错了** —— 那两行现在是
  //     `Usage` / `StopReason`，不是这个联合类型。行号引用必腐化，
  //     改成只写名字；「名字对不对」交给守卫测试
  //     `assistantMessageEventContract.test.ts`（直接读 vendor 的 `.d.ts`
  //     比对**集合**，vendor 改成员名会先红）。
  //  ② 原文说「toolcall_* 让下游看到，SessionPanel 能在到达时渲染 chip」——
  //     但这一分支返回的是 `{ type: 'text', text: '' }`，**一个工具字段都
  //     没带过去**，chip 不可能"随到达渲染"。那是**假的**。
  //     现状照实登记：`toolcall_*` 仍走兜底空 text，**流式 tool chip 未实现**；
  //     要做需要先定 Pi 的 toolcall 事件载荷形状，属于独立一刀，不在这里顺手加。
  if (t === 'message_update') {
    const asstEvent = e.assistantMessageEvent as Record<string, unknown> | undefined;
    const delta = asstEvent?.delta;
    if (asstEvent?.type === 'text_delta' && typeof delta === 'string') {
      return { type: 'text', timestamp, payload: { text: delta } };
    }
    if (asstEvent?.type === 'thinking_delta' && typeof delta === 'string') {
      return { type: 'thinking', timestamp, payload: { text: delta } };
    }
    // ⭐ Δ141：`error` 成员原本掉进下面的兜底，被变成一个**空 text 事件** ——
    //   那是一次「失败」被说成「这一轮还没说话」，而客户端**无法区分**两者
    //   （都在同一通道、同一个 `text: ''` 形状上）。
    //   协议本来就有 `error` 事件（本函数下方 `t === 'error'` 分支在用），
    //   所以这里只需要**别把它吞掉**，不新造任何事件类型。
    if (asstEvent?.type === 'error') {
      // ⭐⭐ Δ149：按 vendor 契约从 `errorMessage` 取**原因**。
      //   原来那句 `typeof … === 'string'` 恒为假 ⇒ 每次都掉进
      //   `extractText()`，而它兜底是 `JSON.stringify(event)` ——
      //   界面上是一坨 JSON，错误事件里还夹带了消息内容。详见 helper 注释。
      return {
        type: 'error',
        timestamp,
        payload: { error: extractAssistantStreamError(asstEvent.error) },
      };
    }
    // ⭐⭐ v1.0.34 / plan 081 —— **正名**：生命周期标记**不再**说「正文是空串」。
    //
    // ⚠️ 081 §0.2 的取证：这一行兜底会把 `toolcall_delta`（真机峰值
    //   **300~420 帧/秒**）变成一帧「正文为空串的 `text`」⇒
    //   ① 协议里 `text:''` 的语义是「模型说了一个空字符串」⇒ **假信息**；
    //   ② 换个消费者（CLI / 未来的 telemetry Sink）就又会看到它；
    //   ③ 判据一改（有人把纯空白也算噪声）⇒ 洪水立刻回来。
    //
    // ⇒ 现在分两路：
    //   · `toolcall_*` ⇒ **显式的生命周期帧**（`kind: 'tool_lifecycle'`）
    //     —— 它是「工具流进展」这件事的**真实存在**，不是正文；
    //   · 其余成员（text_start/end、thinking_start/end、done、start）
    //     ⇒ **静默桩**（`unknown` + `__plan081_lifecycle_marker`），
    //       与 plan 039 给 `message_end` 的桩同构（一条事件一条记录，
    //       语义为「无内容」）。
    //
    // ⚠️ 两路都**不是** `text` ⇒ 「text 帧只由 `text_delta` 产生」成立。
    //
    // ⚠️ 为什么**不**复用 `kind: 'tool_progress'`（plan 081 §2 W1 方案甲的写法）：
    //   `tool_progress` 在本仓**已经有语义**（plan 039 的
    //   `tool_execution_update` ⇒ 真材实料的**流式工具结果**），
    //   前端 `ceo-chat-service.ts` 见到它就 `onStep('🔧 <name> …')`
    //   ⇒ 把生命周期标记冒充成它 = ① 语义冲突 ② 每次工具调用多刷一行
    //   execSteps（**正是 080 想消除的那种噪声**）⇒ 另起一个 kind。
    const asstKind = String(asstEvent?.type ?? '');
    if (asstKind.startsWith('toolcall_')) {
      // ⚠️ vendor 的 `toolcall_start` / `toolcall_delta` **不带** id / name；
      //   `toolcall_end` 带 `toolCall: { id, name }`；
      //   另外三者的 `partial.content[contentIndex]` 里是同一个 toolCall 块。
      const toolCallBlock =
        (asstEvent?.toolCall as { id?: string; name?: string } | undefined) ??
        ((asstEvent?.partial as { content?: Array<{ type?: string; id?: string; name?: string }> } | undefined)
          ?.content?.[Number(asstEvent?.contentIndex ?? -1)] as
          | { type?: string; id?: string; name?: string }
          | undefined);
      return {
        type: 'tool_event', timestamp,
        payload: {
          kind: 'tool_lifecycle',
          data: {
            phase: asstKind,
            toolCallId: toolCallBlock?.id ?? null,
            toolName: toolCallBlock?.name ?? null,
            // ⚠️ 刻意**不带** delta 正文：那是模型生成中的工具参数碎片，
            //   对渲染毫无意义（真实 args 走 `tool_execution_start`）。
          },
        },
      };
    }
    return { type: 'unknown', timestamp, payload: { event: e, __plan081_lifecycle_marker: true } };
  }

  // ── Tool events ──────────────────────────────────────────────────────
  // plan 039 (v1.0.29) — pass through `toolCallId` so the renderer can
  // pair `tool_execution_start` ↔ `tool_execution_end` deterministically
  // (pre-v1.0.29 the renderer had to fall back on `toolName + argsPreview`
  // heuristic, which serialised wrongly under `executeToolCallsParallel`
  // when the same tool fires twice in one turn).
  if (t === 'tool_execution_start') {
    return {
      type: 'tool_event', timestamp,
      payload: {
        kind: 'tool_call',
        data: {
          toolName: e.toolName,
          args: e.args,
          toolCallId: e.toolCallId,
          turnId: e.turnId,
        },
      },
    };
  }
  if (t === 'tool_execution_end') {
    return {
      type: 'tool_event', timestamp,
      payload: {
        kind: 'tool_result',
        data: {
          toolName: e.toolName,
          result: e.result,
          isError: e.isError,
          toolCallId: e.toolCallId,
          turnId: e.turnId,
        },
      },
    };
  }
  // plan 039 — Pi SDK's `executeToolCallsParallel` emits
  // `tool_execution_update` for streaming tool progress (e.g. a `read`
  // tool that returns incrementally). Pre-v1.0.29 this event was
  // unknown and got dumped into the `unknown` fallback, so the
  // renderer's execSteps never saw a single partial result. Surface
  // it as a dedicated `kind: 'tool_progress'` so the renderer can
  // paint "running … 30% done" rows on long-running tools.
  if (t === 'tool_execution_update') {
    return {
      type: 'tool_event', timestamp,
      payload: {
        kind: 'tool_progress',
        data: {
          toolName: e.toolName,
          toolCallId: e.toolCallId,
          partialResult: e.partialResult,
          isError: Boolean(e.isError),
        },
      },
    };
  }
  // plan 039 — defensive default for `tool_event` kinds the SDK might
  // add in the future. Pre-v1.0.29 the outer `tool_event` case fell
  // through to the generic `{ type: 'unknown' }` fallback, so the
  // renderer's execSteps never saw the event at all. We now emit a
  // dedicated `kind: 'tool_unknown'` so the renderer can at least
  // render "🔧 <toolName> (unknown event)" rows and the event isn't
  // silently lost.
  if (t === 'tool_event') {
    const p = e.payload as { kind?: string; data?: Record<string, unknown> } | undefined;
    const knownKinds = new Set(['tool_call', 'tool_result', 'tool_progress']);
    if (p && p.kind && !knownKinds.has(p.kind)) {
      return {
        type: 'tool_event', timestamp,
        payload: {
          kind: 'tool_unknown',
          data: {
            rawKind: p.kind,
            rawData: p.data ?? null,
            rawEvent: e,
          },
        },
      };
    }
    // Pre-v1.0.29 passthrough for kinds we already know about but
    // didn't handle in this branch. Pass through unchanged so
    // existing consumers keep working.
    return { type: 'tool_event', timestamp, payload: p ?? e };
  }

  // ── Status events ────────────────────────────────────────────────────
  if (t === 'turn_end' || t === 'agent_end') {
    return { type: 'status_change', timestamp, payload: { status: t === 'agent_end' ? 'idle' : 'working' } };
  }
  if (t === 'error') {
    return { type: 'error', timestamp, payload: { error: extractText() || 'pi error' } };
  }

  // Legacy event types (for backward compatibility — some SDK paths may still emit these)
  if (t === 'message' || t === 'text' || t === 'block_reply' || t === 'block') {
    const rawText = extractText();
    // DSML_FALLBACK — see message_end branch above.
    if (DSML_FALLBACK && typeof rawText === 'string' && rawText.includes('<|DSML|')) {
      const slices = splitDsml(rawText);
      if (slices.length > 1 || (slices.length === 1 && slices[0].kind !== 'text')) {
        const first = slices[0];
        if (first.kind === 'text') {
          return { type: 'task_output', timestamp, payload: { text: first.text } };
        }
        return { type: 'tool_event', timestamp, payload: { kind: 'dsml', data: { dsml: first.raw, invoke: first.invoke, parameter: first.parameter, toolName: first.toolName } } };
      }
    }
    return { type: 'task_output', timestamp, payload: { text: rawText } };
  }
  if (t === 'tool_call' || t === 'tool_result' || t === 'tool_update') {
    return { type: 'tool_event', timestamp, payload: { kind: t, data: e } };
  }

  // Everything else (agent_start, turn_start, message_start, etc.) — silently drop
  return { type: 'unknown', timestamp, payload: { event: e } };
}

// ── DSML splitter (v2.16 — self-evolution) ─────────────────────────────
//
// v1.0.25-pi Stage 1.4 — body removed; only the helper signature is
// kept (gated by `DSML_FALLBACK`) for the one-release-cycle safety net
// described in plan §6. Stage 1.4 said "delete `splitDsml` outright";
// the user's follow-up "直接执行" the grayscale switch brought it back
// as fallback-only. Remove both this block and the mapEvent branches
// after the next stable release.
interface DsmlSlice {
  kind: 'text' | 'dsml';
  text?: string;
  raw?: string;
  invoke?: string;
  parameter?: string;
  toolName?: string;
}

function splitDsml(input: string): DsmlSlice[] {
  const out: DsmlSlice[] = [];
  const re = /<\|DSML\|([\s\S]*?)<\|\/([^|]+)\|>/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  let foundAny = false;
  while ((m = re.exec(input)) !== null) {
    foundAny = true;
    if (m.index > lastIndex) {
      const text = input.slice(lastIndex, m.index);
      if (text) out.push({ kind: 'text', text });
    }
    const inner = m[1];
    const closeTag = m[2];
    const raw = m[0];
    const invokeMatch = inner.match(/^\s*invoke\s+name="([^"]+)"\s*>/);
    if (closeTag === 'invoke' || invokeMatch) {
      const name = invokeMatch ? invokeMatch[1] : undefined;
      const paramRe = /<\|DSML\|parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\|\/parameter\|>/g;
      const params: Record<string, string> = {};
      let pm: RegExpExecArray | null;
      while ((pm = paramRe.exec(inner)) !== null) {
        params[pm[1]] = pm[2].trim();
      }
      out.push({
        kind: 'dsml',
        raw,
        invoke: inner,
        toolName: name,
        parameter: Object.keys(params).length > 0 ? JSON.stringify(params) : undefined,
      });
    } else {
      out.push({ kind: 'dsml', raw, invoke: inner });
    }
    lastIndex = m.index + m[0].length;
  }
  if (!foundAny) {
    return [{ kind: 'text', text: input }];
  }
  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex);
    if (tail) out.push({ kind: 'text', text: tail });
  }
  return out;
}

/**
 * 从 SDK 的 `error` 成员里取出**人话**。
 *
 * ⭐⭐ Δ149：vendor 自己的类型声明把这个契约写死了
 * （`pi-ai/dist/types.d.ts:340-343`）：
 *
 *   Streams should emit `start` before partial updates, then terminate with
 *   either: … **`error` carrying the final AssistantMessage with
 *   `stopReason` "error" or "aborted" and `errorMessage`.**
 *
 * 而 `AssistantMessage` 里 `errorMessage?: string`（`:290`）、`stopReason`（`:289`）——
 * **`error` 字段装的是整个消息对象，不是字符串**。
 * ⇒ 我在 Δ141 写的 `typeof asstEvent.error === 'string'` **永远为假**。
 *
 * ⇒ 后果：失败原因没有被人话取出来，而是落进兜底的 `extractText()`。
 * ⚠️ 查 `extractText()` 本身（`:447-452`）才知道它兜底走的是
 *   `JSON.stringify(event)` —— 即**整个事件**。而 SDK 的 `error` 成员是
 *   `AssistantMessage`，**里面带着 `content`** ⇒ 真实形态是：
 *     ① 界面上显示的是**一坨 JSON**，不是原因；
 *     ② 错误事件里夹带了**消息内容**（模型已输出的正文）——
 *        这与「跨面只传枚举与原因、不透传载荷」的纪律相抵；
 *     ③ 分类只是**碰巧**成立：JSON 里恰好含 `upstream_error` 这个字符串，
 *        客户端的码表按子串匹配上了。**碰巧对不是对** ——
 *        SDK 若不填 `errorMessage`，分类立刻失效。
 *
 * ⚠️ **绝不用 `extractText()` 兜底**：它装的是**内容**，不是**原因**。
 *
 * 取值顺序：对象 `errorMessage` → 字符串形态（防御性：别的 SDK 路径可能给字符串）
 * → `stopReason` → 固定文案（与服务端 `_mapError()` 的文案对齐）。
 */
function extractAssistantStreamError(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    const message = (raw as { errorMessage?: unknown }).errorMessage;
    if (typeof message === 'string' && message.trim()) return message.trim();
    const stopReason = (raw as { stopReason?: unknown }).stopReason;
    if (typeof stopReason === 'string' && stopReason.trim()) return stopReason.trim();
  }
  return 'AI 对话失败';
}

/**
 * U5: Intercept tool execution errors and rewrite them with user-friendly
 * messages containing installation / configuration suggestions.
 *
 * The `AgentSession` emits raw `AgentEvent` objects.  When a tool's
 * `execute()` throws (rather than returning an encoded error), the
 * framework sets `isError: true` on the `tool_execution_end` event.
 * We catch those here and replace the event payload with a Chinese-
 * language hint from `createToolErrorHandler`.
 *
 * Non-error tool events and non-tool events pass through unchanged.
 */
function interceptToolError(
  originalEvent: AgentSessionEvent,
  mappedEvent: AgentEvent,
): AgentEvent {
  const raw = originalEvent as Record<string, unknown>;
  if (raw.type === 'tool_execution_end' && raw.isError === true) {
    const toolName = String(raw.toolName ?? 'unknown');
    const errorResult = raw.result;
    const friendly = createToolErrorHandler(toolName, errorResult);
    return {
      type: 'error',
      timestamp: new Date().toISOString(),
      payload: {
        error: friendly,
        toolName,
        isToolError: true,
      },
    };
  }
  return mappedEvent;
}

// ── session factory ─────────────────────────────────────────────────────

/**
 * Plan 037-B — per-request fallback for the renderer-pinned model.
 * Carries the entry's protocol (`api`) and endpoint (`baseUrl`) so a
 * catalog miss can still be resolved by synthesis while the models.json
 * config bridge (`syncModelsJson`) hasn't landed yet (save→prompt race).
 */
export interface PinnedModelFallback {
  api?: string;
  baseUrl?: string;
}

/**
 * Resolve a renderer-pinned model against the model runtime.
 *
 * The renderer's pin is AUTHORITATIVE — when a pin is explicitly
 * provided but cannot be resolved (unknown provider / model id not in
 * the sidecar's catalog) AND no fallback baseUrl was supplied, we throw
 * instead of silently falling through to the SDK's `createAgentSession`
 * restore chain. That chain re-reads the historical `model_change`
 * entry from the on-disk session JSONL and — if that provider happens
 * to still have auth — resurrects a model the user already deleted
 * (observed 2026-08-20: a stale deepseek/deepseek-v4-pro session model
 * kept answering after the user switched everything to minimax).
 *
 * Plan 037-B — 3 resolution paths:
 *   1. Catalog hit (builtin or synced via models.json). When
 *      `fallback.api` / `fallback.baseUrl` differ from the catalog
 *      values, apply them as overrides with the same semantics as
 *      pi-chat.ts resolveModel (:160-173) — including the non-chat
 *      endpoint guard.
 *   2. Catalog miss + `fallback.baseUrl` → synthesize an
 *      OpenAI-compatible model (or `fallback.api` when given). Covers
 *      the save→sync race window.
 *   3. Neither → throw an actionable error (Settings → Models hint).
 */
export async function resolvePinnedModel(
  modelProvider: string,
  modelName: string,
  fallback?: PinnedModelFallback,
): Promise<any> {
  if (!_modelRuntime) _modelRuntime = await createModelRuntime();
  // ponytail: 2026-08-20 — normalize mangled renderer provider ids.
  // The renderer's `context.provider.name.toLowerCase().replace(/\s+/g, '')`
  // (apps/desktop/src/stage/services/ceo-chat-service.ts) produces e.g.
  // `minimax(cn)` for the builtin "MiniMax (CN)" — but pi-ai's catalog
  // uses `minimax-cn` (dash, not parens). Without this map, every
  // re-select of any builtin with a `(...)` suffix in its displayName
  // (`MiniMax (CN)`, `xAI (Grok)`, `Moonshot AI (CN)`, `Z.AI (智谱 GLM)`)
  // fails with "Pinned model not found: minimax(cn)/...".
  // Keep this in sync with `piBuiltinProviders.ts` (renderer side) and
  // `normalizeProvider` in pi-chat.ts.
  const aliasMap: Record<string, string> = {
    'minimax(cn)': 'minimax-cn',
    'minimax-cn': 'minimax-cn',
    'minimax': 'minimax',
    'xai(grok)': 'xai',
    'moonshotai(kimi)': 'moonshotai',
    'moonshotai(cn)': 'moonshotai-cn',
    'moonshotai-cn': 'moonshotai-cn',
    'z.ai(智谱glm)': 'zai',
    'ollama(local)': 'ollama',
    'lmstudio(local)': 'lmstudio',
    'lm-studio': 'lmstudio',
    'vllm(local)': 'vllm',
  };
  // ⭐ fix-52 —— 先把别名历史形态（条目 id / 显示名）归一成 wire id。
  //   `resolveProviderRef` 读的是 `/api/providers/sync` 落下的
  //   `models.aliases.json`（与目录同源）；解析不出来原样返回，交给下面报错。
  const normalizedProvider = resolveProviderRef(
    aliasMap[modelProvider.toLowerCase()] ?? modelProvider,
  );
  // ── ⭐ v1.0.33 / fix-13：端点↔协议成对，在**所有**路径生效 ──────────
  //
  // fix-11 只在「目录命中」路径加了族校验，**漏掉了「目录 miss → 合成兜底」**
  // 那条（path 2）。而那条路径恰恰是冷启动**必然**进入的：渲染层冷启动推
  // 空集 ⇒ sidecar 抹掉 models.json 里已同步的 provider ⇒ 目录 miss。
  //
  // 这里的修法是**在入口就把这一对修正成成对的**（端点是地面真相），
  // 于是下面三条路径拿到的都是「不会再拼出 404 路径」的一对。
  const reconciled = reconcileProtocolWithEndpoint(fallback?.api, fallback?.baseUrl);
  if (reconciled.changed) {
    console.warn(
      `[pi-runtime] ${normalizedProvider}/${modelName}：${reconciled.reason}`,
    );
  }
  const effectiveFallback: PinnedModelFallback | undefined = fallback?.baseUrl
    ? { api: reconciled.api, baseUrl: fallback.baseUrl }
    : fallback;
  // ponytail: cast to `any` because `getModel()`'s return type leaks
  // `unknown` through the SDK's missing Model export. The runtime
  // accepts whatever shape pi-ai's `prepareRequest()` needs.
  let pinnedModel: any;
  try {
    pinnedModel = _modelRuntime.getModel(normalizedProvider, modelName);
  } catch (err) {
    // Plan 037-B — a lookup failure is treated as a catalog miss when a
    // fallback baseUrl is available (path 2 below); otherwise keep the
    // historical hard error.
    if (!effectiveFallback?.baseUrl) {
      throw new Error(
        `Pinned model lookup failed for ${normalizedProvider}/${modelName}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    pinnedModel = undefined;
  }
  if (pinnedModel) {
    // Path 1 — catalog hit. Mirror pi-chat.ts resolveModel's override
    // semantics so the session-pin path honors the renderer's
    // protocol/baseUrl overrides exactly like /api/llm/chat does.
    let resolved = pinnedModel;
    // ── ⭐ v1.0.33 / 2026-10-21 用户实测：端点与协议必须**成对** ──────
    //
    // 过去这两步是**独立**的：只带 baseUrl 的 fallback 会把目录模型
    // 自带的端点换掉、**不动 api** ⇒ 混搭 ⇒ 上游 404 page not found。
    //
    // 实测链路（minimax-cn / MiniMax-M3）：
    //   目录真值   anthropic-messages @ https://api.minimaxi.com/anthropic
    //   渲染层下发 baseUrl=https://api.minimax.cn/v1、api=undefined
    //             （用户没显式选协议 ⇒ entry.api 是 undefined）
    //   旧行为     换成 OpenAI 端点但保留 anthropic wire
    //             ⇒ SDK 拼出 https://api.minimax.cn/v1/messages ⇒ 404
    //   新行为     验族不配套 ⇒ 保留目录端点（真 key 实测 200 OK）
    //
    // 只换一半时先验族；两侧都换（fallback 同时带 api+baseUrl）时
    // 那是用户的显式搭配 —— 但**成对性**已在入口校验过（见上），
    // 所以「显式搭配」不可能再是混搭。
    if (
      effectiveFallback?.baseUrl &&
      effectiveFallback.baseUrl !== resolved.baseUrl &&
      !isNonChatBaseUrl(effectiveFallback.baseUrl)
    ) {
      if (effectiveFallback.api || isEndpointCompatibleWithApi(resolved.api, effectiveFallback.baseUrl)) {
        resolved = { ...resolved, baseUrl: effectiveFallback.baseUrl };
      } else {
        console.warn(
          `[pi-runtime] 忽略不配套的 baseUrl 覆盖：${normalizedProvider}/${modelName} 的协议是 ` +
          `${resolved.api}（需 ${apiProtocolFamily(resolved.api)} 族端点），而渲染层给的 ` +
          `${effectiveFallback.baseUrl} 是 ${baseUrlProtocolFamily(effectiveFallback.baseUrl)} 族 ⇒ 混搭会让 SDK ` +
          `拼出 404 路径。保留目录端点 ${resolved.baseUrl}。`,
        );
      }
    }
    if (effectiveFallback?.api && effectiveFallback.api !== resolved.api) {
      if (effectiveFallback.baseUrl || isEndpointCompatibleWithApi(effectiveFallback.api, resolved.baseUrl)) {
        resolved = { ...resolved, api: effectiveFallback.api };
      } else {
        console.warn(
          `[pi-runtime] 忽略不配套的 api 覆盖：${normalizedProvider}/${modelName} 的端点 ` +
          `${resolved.baseUrl} 是 ${baseUrlProtocolFamily(resolved.baseUrl)} 族，而渲染层给的协议是 ` +
          `${effectiveFallback.api}（需 ${apiProtocolFamily(effectiveFallback.api)} 族端点）⇒ 混搭会让 SDK 拼出 404 路径。` +
          `保留目录协议 ${resolved.api}。`,
        );
      }
    }
    // v1.0.30 — catalog drift patch (see pi-chat-utils.patchModelInputCapability).
    // pi-ai ships `MiniMax-M2.x` with `input: ['text']` only; force-add
    // 'image' so vision blocks survive to the LLM. No-op for models
    // already correctly advertised (e.g. MiniMax-M3).
    return patchModelInputCapability(resolved);
  }
  // Path 2 — catalog miss, but the renderer supplied an endpoint:
  // synthesize (sync race fallback).
  //
  // ⚠️ v1.0.33 / fix-13：**这条路径原先完全没有族校验** ⇒ 渲染层给的
  // (api, baseUrl) 若本身不成对，就在这里原样拼出一条注定 404 的路径
  // （anthropic wire + `/v1` 端点 ⇒ `…/v1/v1/messages`）。
  // 而冷启动必然走这条路径（渲染层推空集 ⇒ 目录被抹掉 ⇒ 目录 miss）。
  // ⇒ 现在用**入口已修正过**的那一对（`effectiveFallback`）。
  if (effectiveFallback?.baseUrl) {
    return synthesizeModel(normalizedProvider, modelName, {
      api: effectiveFallback.api,
      baseUrl: effectiveFallback.baseUrl,
    });
  }
  // Path 3 — nothing to resolve against.
  //
  // ⭐ v1.0.39 / plan 186 W3 —— 报错文案**指对地方**。
  //
  //   真机事故（2026-12-11）：用户的三个员工被首启向导模板钉死在
  //   `anthropic/claude-3-opus` 上 ⇒ 每次派工都撞这一句 ⇒ 而原文只说
  //   「去 Settings → Models 重新选」—— **那里根本改不了**：
  //   这个 pin 存在**员工自己的设置**里（`employees.model_provider/model_name`），
  //   用户照着原文去「设置 → 模型」只会发现「我配得好好的」。
  //
  //   ⇒ 现在**两个落点都写出来**（保留原文那句 ⇒ 既有守卫 / 测试不破）。
  throw new Error(
    `Pinned model not found: ${normalizedProvider}/${modelName}. ` +
      `The model is not in the sidecar's catalog — re-select the model in Settings → Models. ` +
      `（若这是某个员工单独指定的模型：请到「员工设置 → 该员工 → 个性 → 运行配置」改选模型，或选「跟随 CEO」）`,
  );
}

/**
 * Should a cached session be re-pinned to the given model?
 * Exported for unit tests.
 *
 * N-5 (Plan 037-B) — `expected` optionally carries the renderer's
 * endpoint/protocol; when provided, a drift in the session model's
 * baseUrl/api also forces a re-pin. Non-chat baseUrls (video/image/
 * audio generation) never trigger a re-pin, mirroring the override
 * guard in pi-chat.resolveModel.
 */
export function needsModelRepin(
  currentModel: { provider?: string; id?: string; baseUrl?: string; api?: string } | null | undefined,
  modelProvider: string | undefined,
  modelName: string | undefined,
  expected?: { baseUrl?: string; api?: string },
): boolean {
  if (!modelProvider || !modelName) return false;
  if (!currentModel) return true;
  if (currentModel.provider !== modelProvider || currentModel.id !== modelName) return true;
  // ⚠️ v1.0.33 / 2026-10-21：判据必须与 `resolvePinnedModel` 的覆盖规则
  // **完全一致**。否则「不配套的 baseUrl 被忽略」⇒ 这里永远判成需要重钉
  // ⇒ 每轮都重建 session（徒增开销 + 丢上下文）。
  //
  // 不配套时（协议族与端点族不同）**不视为需要重钉** —— 反正那次覆盖
  // 也不会生效，保持现状即可。
  if (
    expected?.baseUrl !== undefined &&
    !isNonChatBaseUrl(expected.baseUrl) &&
    currentModel.baseUrl !== expected.baseUrl &&
    (expected.api !== undefined || isEndpointCompatibleWithApi(currentModel.api, expected.baseUrl))
  ) {
    return true;
  }
  if (
    expected?.api !== undefined &&
    currentModel.api !== expected.api &&
    (expected.baseUrl !== undefined || isEndpointCompatibleWithApi(expected.api, currentModel.baseUrl))
  ) {
    return true;
  }
  return false;
}

/**
 * ⭐⭐ v1.0.39（用户批注 #1）—— **能力漂移**也要重钉。
 *
 * `needsModelRepin` 只看 provider / id / baseUrl / api ⇒ 它回答的是「用户是
 * 不是换了模型」。可「**同一个模型对象**的能力声明变了」它看不见：
 *
 * ```
 * 会话缓存里的 model.input = ['text']        ← 修好之前建的会话（旧口径）
 * 目录/配置现在已是 input = ['text','image']  ← 修好之后
 * ⇒ needsModelRepin(...) === false ⇒ 永不 setModel ⇒
 *   整个进程生命周期内这个会话都读不了图
 * ⇒ 用户看到的：“明明改好了，还是说我看不到图”
 * ```
 *
 * ⇒ 判据：当前会话模型**读不了图**、而钉定模型的声明**能读图** ⇒ 重钉。
 * 反向（当前能读、钉定变纯文本）**不**重钉：那是用户主动换成了纯文本模型，
 * 由 `needsModelRepin` 的 provider/id 比较负责，不是这里该干的事。
 *
 * 纯函数，便于单测。
 */
export function needsCapabilityRepin(
  currentInput: readonly string[] | undefined,
  pinnedInput: readonly string[] | undefined,
): boolean {
  if (modelReadsImages(currentInput)) return false;
  return modelReadsImages(pinnedInput);
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-43 —— **token 用量事件的节流发布**。
 *
 * 真机取证（Lisa 员工会话 20 分钟）：`session.token_usage` 发了 **7602 条**
 * （占该 topic 全部事件的 50%）⇒ 原始 SDK 事件每一条都带累计 usage
 * ⇒ 一个 topic 20 分钟写掉 30000 行 ⇒ 把 `bus_events` 的全局预算吃光
 * ⇒ 别的会话（**含当前会话**）被整段挤掉。
 *
 * ⭐ 节流不丢信息：前端与 CLI 消费的都是**绝对值** ⇒ 窗口内的重复累计值
 * 没有信息量 ⇒ 只保留最后一条（trailing edge）⇒ 展示值完全一致。
 */
const _tokenUsageThrottle = createTokenUsageThrottle({
  send: (sessionKey, snapshot) => {
    try {
      // ⛔ 延迟 require：ws-bus 在本模块加载期会形成环。
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { busPublish } = require('./ws-bus') as typeof import('./ws-bus');
      busPublish(sessionKey, {
        type: 'session.token_usage',
        sessionKey,
        promptTokens: snapshot.input,
        completionTokens: snapshot.output,
        totalTokens: snapshot.total,
        at: new Date().toISOString(),
      } as never);
    } catch (err) {
      console.warn('[pi-runtime] token usage publish failed:', err);
    }
  },
});

/** 提交一条用量快照（自动节流）。 */
export function publishTokenUsageThrottled(
  sessionKey: string,
  usage: { input: number; output: number; total: number },
): void {
  _tokenUsageThrottle.publish(sessionKey, usage);
}

async function createSession(
  sessionKey: string,
  systemPrompt: string,
  _customTools: ToolDefinition[], // NOT passed to SDK — Pi native tools (read/write/edit/bash) replace ClawDao custom tools
  cwd?: string,
  modelProvider?: string,
  modelName?: string,
  modelFallback?: PinnedModelFallback,
): Promise<SessionEntry> {
  ensureSessionDir();
  const file = getSessionFile(sessionKey);
  // v1.0.33 / plan 074 W3 —— ⭐ **轮转必须在 SessionManager.open 之前**。
  //
  // 理由：SDK 的 SessionManager 打开时会把文件**全量读进内存**
  // （`fileEntries` / `byId` / `leafId`）。如果在它打开之后再改磁盘上的文件，
  // 内存与磁盘就**分叉**了：
  //   · 内存里还是被裁掉的旧条目（`getEntries()` 仍返回它们），
  //   · 而磁盘上已经没有 ⇒ 下次重开就会「凭空少一段历史」；
  //   · 更糟：SDK 之后任何一次 `_rewriteFile()`（branch 等）会拿内存里的
  //     旧 `fileEntries` **把被裁掉的条目又写回去** ⇒ 轮转被静默撤销。
  //
  // ⇒ 在 open 之前裁：SDK 读到的就是裁完后的文件，内存与磁盘自洽。
  // 此刻这个会话**一定不是活跃的**（`createSession` 只在缓存未命中时走到这里）。
  rotateSessionIfOversized(file);
  // ⭐⭐ v1.0.32 / plan 070 W2 —— **会话 id 由 ClawDao 创建**（不是 SDK 顺手生成的）。
  //
  // 为什么要接管：SDK 的 `SessionManager.open(file)` 在文件不存在时会
  // `newSession()` ⇒ **自己**生成一个 UUID 写进 header.id ⇒ 于是
  // 「ClawDao 侧的会话 id」与「SDK 的 sessionId」是**两个独立产生的值** ——
  // 这正是 fix-27 事故的结构性前提（两把钥匙开一把锁）。
  //
  // ⇒ 现在由**我们**生成 sessionId 并**先写好 header** ⇒ SDK 打开时读到的
  //   就是我们的 id ⇒ 两侧**物理同源**（同一个字符串，不是「碰巧相等」）。
  // ⭐ v1.0.33 / fix-53 —— 任务级会话（`clawdao:employee:<owner>:<sid>`）：
  //   **header.id 就用 key 里的 sid** ⇒ 与 ClawDao 侧的会话 id 物理同源
  //   （plan 070 W2 的初衷），应用绑定表按 sessionId 查也就不会 miss。
  //   历史形态（1:1 / CEO）保持原样 ⇒ 老文件的 header.id 一个字都不改。
  ensureSessionFileWithId(file, taskSessionIdOf(sessionKey) ?? undefined);
  const manager = openSessionFile(file);

  // v1.0.33 / fix-09 —— shell 工具决策**只探一次**（探测会 spawn `where bash`）。
  //   Pi 默认只给 [read, bash, edit, write]，而 Windows 上的 bash **依赖 Git**
  //   （Git for Windows 才带 bash.exe）⇒ 用户没装 Git 时，员工的工具箱里
  //   唯一能执行命令的工具直接是死的（用户实测：「bash 工具不可用 —— 找不到 shell」）。
  //   ⇒ 这时换成 Pi 自带的 `powershell` 工具（用 powershell.exe，Windows 必然有），
  //   并把注定失败的 bash 摘掉，别让模型先撞一次墙再放弃。
  const shellPlan = getShellToolPlan();

  // ⭐⭐ v1.0.39 / plan 190 —— **命令时间预算**（硬顶 + 按命令分类上限）。
  //
  //   为什么必须进提示词：真机上模型把 `timeout` 开到 2400 / 1800 / 1700，
  //   单条命令于是跑了 35 / 30 / 28 分钟（会话 JSONL 的 `durationMs` 取证）。
  //   ⇒ 硬顶生效后模型再传更大的值也会被压回 ⇒ **必须告诉模型**，
  //   否则它会以为是自己算错了 ⇒ 换个命令再试一轮（真机已出现过同一条命令重复 14 次）。
  const shellTimeoutPolicy = getShellTimeoutPolicy();
  const shellTimeoutNote = buildShellTimeoutNote(shellTimeoutPolicy);

  // v1.0.10 — execute() restoration moved into Pi extensions
  // (extensions/*.ts register every server-side tool via pi.registerTool()).
  // Only TypeBox `parameters` schemas still need re-hydration because the
  // SDK's Compile() barfs on plain JSON Schema after the HTTP round-trip.
  // customTools execute() closures are lost during JSON serialization; Pi native tools replace them.

  // Bug 004-006: pin the model from the renderer so the SDK's
  // findInitialModel() chain doesn't return undefined when auth.json
  // is empty. An unresolvable pin is a hard error (see
  // resolvePinnedModel) — never silently fall back to the session
  // file's historical model.
  let pinnedModel: any;
  if (modelProvider && modelName) {
    pinnedModel = await resolvePinnedModel(modelProvider, modelName, modelFallback);
  }
  console.log(`[pi-runtime] createSession ${sessionKey}: modelPin=${modelProvider ?? '-'} / ${modelName ?? '-'} → resolved=${pinnedModel ? 'yes' : 'no'}`);
  // v1.0.23+ bug 003 -- exec block visualization fallback.
  // Plan 044 (W2) semantics: `update_plan` is the MAIN progress contract
  // for multi-step tasks; the exec block is only a display supplement for
  // renderers without a live tool-call channel. When the tool-call bus
  // channel is absent (non-Pi-adapter paths), the LLM's own summary text
  // is the only source of execution steps, so we still inject the
  // instruction into the session's system prompt.
  //
  // ⚠️ DUAL-COPY SYNC: this text must stay byte-identical with
  // `EXEC_BLOCK_INSTRUCTION` in apps/desktop/src/services/agentRouter/toolCallBus.ts.
  const EXEC_BLOCK_INSTRUCTION =
    '## 多步骤任务契约（主契约：update_plan）\n' +
    '\n' +
    '任务预计包含 3 个或以上工具调用时，先调用一次 `update_plan` 建立任务清单；' +
    '每完成一步立即再次调用 `update_plan` 把该步标记为 completed 并推进下一步。' +
    '桌面端以 update_plan 快照为准显示「计划进度 N/M + 当前步」。\n' +
    '\n' +
    '## 执行摘要块（仅展示补充）\n' +
    '\n' +
    '下面的 JSON 执行摘要块只用于渲染端展示可折叠的「执行步骤」时间线，是展示补充，不能替代 `update_plan`。' +
    '如果工具调用事件已实时到达桌面（tool-call bus / SSE），本块可以省略；需要输出时，' +
    '在你的最后一条回复前插入一段与真实工具调用一一对应的摘要：\n' +
    '\n' +
    '```exec\n' +
    '{"steps":[\n' +
    '  {"kind":"bash","command":"实际命令","status":"done","duration":"0.3s"},\n' +
    '  {"kind":"write","command":"文件路径","status":"done","duration":"0.1s"},\n' +
    '  {"kind":"read","command":"文件名","status":"done","duration":"0.2s"}\n' +
    ']}\n' +
    '```\n' +
    '\n' +
    '这个块不会被用户看到（渲染端会自动提取并显示为可折叠的执行步骤列表）。务必与真实工具调用一一对应。每个 step 必须包含 kind / command / status 字段，status 可选 done / running / failed。duration 为秒数。';

  // v1.0.33 / fix-09：把「本机用哪个 shell」写进 system prompt ——
  //   否则模型不知道该用 powershell 语法，还是会照着 bash 的习惯写命令。
  // v1.0.34 / fix-56：再补一段「shell 命令卫生」—— 临时脚本不要放 /tmp
  //   （bun auto-install 会挂死）、超时后不要原样重试、可能挂的命令显式传
  //   timeout（模型看不到 shell-timeout.ts 的源码注释，必须进提示词）。
  // ⭐ v1.0.39 / plan 172 W2-5 —— **关掉原生 MCP 时，提示词里不许再列 MCP 工具目录**。
  //
  //   假能力（M10）：渲染侧（`features/mcp/buildToolCatalog.ts`）会把「MCP 工具目录」
  //   拼进 systemPrompt 发过来；而 `CLAWDAO_PI_NATIVE_MCP=0` 时 sidecar **不注册**
  //   MCP 桥接 ⇒ 会话里一个 `mcp__*` 工具都没有 ⇒ 提示词却还在列 ⇒
  //   模型以为「有这些工具」→ 真去调 → 没有 ⇒ **假能力**。
  //
  //   ⭐ 判定与注册处**共用同一个函数**（`shared/mcp-native-toggle.ts`）
  //     ⇒ 不许在这里再写一次 `=== '0'`（§10 单一机制）。
  const systemPromptWithoutMcpCatalog = isNativeMcpEnabled(process.env)
    ? systemPrompt
    : stripMcpToolCatalog(systemPrompt ?? '');
  // ⭐⭐ v1.0.39 / plan 190 ⑤ —— **网络盘当场提示**。
  //
  // ⚠️ 为什么进 system prompt（而不是只在派工时提示）：真机事故里，
  //   `git status` 在网络盘上要 60~63s、`grep -rn` 撞 300s 超时被砍
  //   ⇒ 模型必须**在做之前**就知道「这里慢、该怎么做」。
  const networkPathHint = networkPathNotice(cwd);
  const effSystemPrompt = systemPromptWithoutMcpCatalog
    ? `${systemPromptWithoutMcpCatalog}\n\n${EXEC_BLOCK_INSTRUCTION}${shellPlan.note}${shellTimeoutNote}${SHELL_COMMAND_HYGIENE_NOTE}${networkPathHint ? `\n\n${networkPathHint}` : ''}`
    : `${EXEC_BLOCK_INSTRUCTION}${shellPlan.note}${shellTimeoutNote}${SHELL_COMMAND_HYGIENE_NOTE}${networkPathHint ? `\n\n${networkPathHint}` : ''}`;



  // v1.0.10 — wire Pi's native resource loader with:
  //   * additionalSkillPaths  → discover ClawDao's 100+ bundled SKILL.md files
  //   * extensionFactories   → clawdao-mcp-bridge + web-search spawn stdio
  //                            MCP servers and register tools via
  //                            pi.registerTool(). All tool execute()
  //                            closures live inside the sidecar now.
  // Set CLAWDAO_PI_NATIVE_MCP=0 to fall back to legacy execution paths.
  //
  // v1.0.25-pi — pass the system prompt through `resourceLoaderOptions.systemPrompt`
  // so the Pi SDK actually sees it (the SDK's session.systemPrompt is read-only;
  // without this it returns the SDK default, not our role instructions). Previously
  // every prompt() call prepended the system prompt to the user message, which
  // a) wasted prompt-cache slots, b) tricked the LLM into emitting DSML text
  // (`<|DSML|invoke...>`) instead of structured tool_calls.
  //
  // DSML_FALLBACK — when set, do NOT pass systemPrompt to the SDK so the
  // per-turn `[系统指令]` prepend (in promptEmployee) is what actually
  // drives role instructions, matching pre-Stage-1 behavior.
  // v1.0.33 / plan 074 W2 —— `load_skill` 工具的技能清单。
  //
  // ⭐ 扩展工厂是在 **resourceLoader 建好之前**被调用的 ⇒ 工厂里拿不到
  // `resourceLoader.getSkills()`。用一个**可变 holder**：工厂捕获引用，
  // 会话建好后立刻回填（工具真正被调用是 prompt 时，holder 早已填好）。
  //
  // 技能清单的**唯一真值**是 SDK 自己的发现结果（`resourceLoader.getSkills()`，
  // 已包含 `additionalSkillPaths` 指向的全部技能目录）⇒ 不在 sidecar 里
  // 重建第二份索引（coding-standards §10）。


  const services = await createAgentSessionServices({
    modelRuntime: _modelRuntime ?? undefined,
    cwd: cwd ?? process.cwd(),
    resourceLoaderOptions: {
      additionalSkillPaths: loadAdditionalSkillPaths(),
      // ⭐ v1.0.32 / plan 071 W2 —— 收窄注入 prompt 的技能目录（详见 trimSkillDescriptions）。
      skillsOverride: trimSkillDescriptions,
      // ⭐⭐⭐ v1.0.35 —— **项目上下文文件（AGENTS.md 等）的注入闸门**。
      //
      // 2026-11-17 真机取证（用户报「我这是开启的新会话，怎么出现上下文达到上限？」）：
      // 全新员工会话（**只有 1 条 user 消息**）的**第一轮** `usage.input = 114,893`
      // tokens ⇒ **一次性占掉 128k 窗口的 89.8%**。
      //
      // 成因 = **SDK 自己**把 `AGENTS.md` **全文**（366KB / 232,993 字符）注入
      // `system.sections.project_context` —— `resource-loader.js` 的
      // `loadContextFileFromDir()` 是 `readFileSync` 全文，**没有任何长度上限**。
      //
      // ⚠️ 仓库里 `readProjectDocFile()` 的 `MAX_FILE_CHARS = 8000` **只管 user
      // 消息里那一份**（路径 B）⇒ **SDK 这条路径（A）一直是漏网的**。
      //
      // ⚠️ 为什么压缩救不了（机制性，三处互相印证）：
      //   ① `compaction.js:51` 压缩时**排除 system 消息**；
      //   ② `session-manager.js:895` `appendCompaction()` 把 `systemMessage`
      //      **原样复制**回压缩条目 ⇒ 11 万 token 一字不减；
      //   ③ `sdk-context-budget.ts:383` `protectedPrefix` **永不裁剪**。
      // ⇒ 「新建会话」只是重新灌一遍同样的前缀 ⇒ 必然重现。
      //
      // ⇒ 这里用 **`agentsFilesOverride`（逐文件改写）** 而不是
      //   `noContextFiles: true`（全有全无 ⇒ 会把项目规范整段删掉，
      //   模型连「有这个文件」都不知道 ⇒ 另一处更糟）。
      agentsFilesOverride: gateContextFiles,
      ...(DSML_FALLBACK ? {} : { systemPrompt: effSystemPrompt }),
      extensionFactories: [
        // Plan 044 (W1) — `update_plan` is a pure UI-contract tool: register
        // unconditionally (independent of CLAWDAO_PI_NATIVE_MCP) so the
        // fallback legacy path still gets plan-first discipline.
        planExtension,
        // Plan 047 (W8) — `ask_user_question` Modal decision-point tool;
        // mirrors plan's "register unconditionally" rationale so legacy
        // fallback paths can still ask the user via the Modal bus.
        //
        // ⭐⭐ v1.0.34 / plan 093 —— **per-session 工厂**（与审批闸同一形态）：
        //   弹窗要发到**这个会话**的 topic 才能被桌面端收到。旧形态是
        //   「裸扩展 + 运行时反查最近活跃会话」⇒ 并发时发错 topic
        //   ⇒ **用户根本没看到弹窗**（真机 2026-11-06）。
        createAskUserQuestionExtension(sessionKey),
        createSelectTenantExtension(sessionKey),
        // plan 099 Phase 3 — issue_* tools. Registered unconditionally but
        // only active when computeActiveToolNames sees issueMode=true.
        createIssueToolsExtension(sessionKey),
        // The approval gate is independent of the MCP bridge — keep it
        // registered even when CLAWDAO_PI_NATIVE_MCP=0 rolls the MCP/
        // web-search extensions back. It self-disables via
        // CLAWDAO_APPROVAL_GATE=0.
        //
        // ⭐ v1.0.33 — **per-session 工厂**（不是裸扩展）：
        //   Pi 的 `ToolCallEvent` 不带 session 标识 ⇒ gate 必须自己知道
        //   它属于哪个 session ⇒ 在工厂闭包里捕获 sessionKey。
        //   （以前是模块级单槽 ⇒ 并发回合互相覆盖 ⇒ 用户实测「授权开着
        //     CEO 却仍被拦」。详见 extensions/approval-gate.ts 文件头。）
        createApprovalGateExtension(sessionKey),
        // ⭐ plan 197 §19 B 线 / §24 —— 桌面操作工具（截屏 / 控件树 / 动作 / 本地命令）。
        //   工具**常注册**，但由 `tool-gating.ts` 按轮剥离：只有用户在
        //   「＋更多 › 电脑操控」显式打开（allowComputerUse=true）才进入活跃工具集。
        //   `CLAWDAO_COMPUTER_USE=0` 仍是全局熔断（不注册）。
        (pi) => computerUseExtension(pi, sessionKey),
        // v1.0.33 — 轮内上下文护栏。与 approval gate 一样是无条件注册的
        // session 核心契约：它决定长回合会不会在撞到窗口时被 provider
        // 静默截断成空回复（用户实测「29 步后莫名停止」）。
        contextGuardExtension,
        // v1.0.33 / fix-25 — 回合级预算 + 强制结论。
        //
        // ⭐ 为什么必须注册（2026-10-24 用户实测）：一个「重构 + 修画布 bug」
        // 任务跑了 3h35m / 356 次 assistant 调用 / 369 次工具调用 /
        // 累计 32,557,612 tokens，而**自然语言输出合计只有 1,139 字符**
        // ⇒ 全程没有一句结论 ⇒ 只能靠用户反复打「继续」。
        //
        // 它做三件事：① 步数/时长超预算 ⇒ **拦截工具调用**并把「请收尾」写进
        // toolResult（模型还有一次机会写结论）；② 模型无视拦截继续调工具 ⇒
        // `turn_end` 收尾（别再白烧 token）；③ 距上次 `update_plan` 太远 ⇒
        // 轻推一次（恢复计划面板的可信度）。
        turnBudgetExtension,
        // v1.0.33 / plan 075 W6 —— `memory_add`：记忆写入走 bus 往返。
        //
        // ⚠️ 为什么必须补：system prompt 里「强制使用 memory_add」的指令
        // 一直在（1,755 字符），但 sidecar 会话里**从来没有**这个工具
        // （FE 的 customTools 被丢弃 ⇒ JSON 序列化丢 execute()）
        // ⇒ 实测真实 CEO 会话里 memory_add **0 次调用** ⇒ 指令从未生效，
        // 用户说「记住这个」存不进去。
        // ⭐⭐ v1.0.34 / plan 093 —— **per-session**：记忆写入请求要发到
        //   **这个会话**的 topic，桌面端才收得到。
        (pi) => memoryAddExtension(pi, sessionKey),
        // ⭐ 2026-11-30 记忆/梦境审计修复 —— `memory_search`：记忆**读取**走
        //   同一条 bus 往返（写有 memory_add、读一直缺位 ⇒ 员工/CEO 无法
        //   主动查记忆库，prompt 承诺的工具在会话里不存在）。
        (pi) => memorySearchExtension(pi, sessionKey),
        // v1.0.33 / plan 074 W2 —— `load_skill`：技能目录改成「恒定层 + 按需
        // 加载」后，LLM 取技能全文的入口。清单来自 SDK 自己的发现结果。
        //
        // ⭐⭐ v1.0.33 / fix-46 —— 传**取值函数**而不是数组快照 ⇒
        //   「刚装好的技能」能被当前会话**立刻**取到（装完即用）。
        (pi) => loadSkillExtension(pi, () => skillCatalogRef.skills),
        // v1.0.33 plan 052 D-5/D-9：CEO 可以在对话里直接建员工。
        // 内部强制两段式（提案 → 用户确认 → 落库），不可绕过确认。
        // ⭐⭐ v1.0.34 / plan 093 —— **per-session**（同族事故的根治）。
        (pi) => createEmployeeExtension(pi, sessionKey),
        // ⭐ v1.0.32 / plan 071 W1 —— **CEO 派工**（053 C-7 三层兜底规格）。
        //
        //   为什么在这里注册（而不是前端）：Pi 的工具 execute() 闭包过不了
        //   JSON 序列化 ⇒ 前端定义的工具到服务端只剩 schema ⇒ 生产零调用点
        //   （真机 110 个 CEO 会话 9259 次工具调用，派工 = 0）。
        //
        // ⭐⭐ v1.0.34 / plan 093 —— **per-session**：每个会话一份扩展实例，
        //   闭包持有自己的 sessionKey ⇒ 派工永远认得自己是谁派出去的。
        createDispatchExtensionFor(sessionKey),
        // ⭐⭐⭐ v1.0.37 / plan 156 —— **派工控制工具**
        //   （`list_running_tasks` 看在途 ／ `cancel_running_task` 停一单）。
        //
        // ⭐ 为什么必须注册（用户 2026-11-27）：
        //   「CEO 应该先去查找之前的派工，或者终止前面的会话」——
        //   而**这两个工具此前根本不存在** ⇒ CEO 就算想判断重复也**无从下手**
        //   ⇒ 「重复派工不被终止」只能是机制兜底（plan 155），没有主动路径。
        //
        // ⚠️ 不用 per-session 工厂：这两个工具**与会话身份无关**
        //   （查的是全局在途、停的是别处的单）⇒ 一份实例即可。
        createDispatchControlExtension(dispatchControlDeps),
        // ⭐ v1.0.32 / plan 071 —— **先派工闸**（A7 的机制级解法）：
        //   CEO 本回合还没派工就自己动手（bash/read/…）⇒ 拦一次并告知先派工。
        //   同一回合最多拦 2 次（MAX_BLOCKS_PER_TURN）⇒ 不会把 CEO 卡死。
        createDispatchFirstGateExtension(
          sessionKey,
          () => resolveOwnerIdOf(sessionKey) === 'ceo',
        ),
        // v1.0.33 / fix-09：install_app 无条件注册 ——
        // 它是「装应用」这件事能否成功的关键路径，不能被 MCP 开关关掉。
        //
        // ⭐ v1.0.33 / fix-46：注入「装完热加载技能清单」的钩子
        //   （依赖注入而不是反向 import ⇒ 避免 extensions ↔ pi-runtime 成环）。
        // ⭐⭐ v1.0.34 / plan 093 —— **per-session**（同族事故的根治）。
        (pi) => installAppExtension(pi, {
          refreshSkillCatalog: (key: string) => refreshSkillCatalog(key),
        }, sessionKey),
        // ⭐⭐ v1.0.38 / plan 166 W1-9 —— **空间工具面**（`space_list/read/search/write/trash`）。
        //
        //   为什么必须**无条件**注册（与 plan / approval-gate 同形态，不受
        //   `CLAWDAO_PI_NATIVE_MCP` 影响）：空间段（W1-8）在系统提示词里承诺了这 5 个工具
        //   ⇒ 工具面缺席 = 模型知道位置却只能「违规用 bash 绕过」或直接拒绝
        //   = plan §1.8 说的**假能力**。
        //
        //   ⚠️ 还要在 `tool-gating.ts` 的 always-on 集里 —— 否则用户选了 tool-bearing
        //   能力时它们会被静默摘掉（同一个假能力的另一种形态）。
        spaceToolsExtension,
        // ⭐ §4.29 —— 整理派工的收口工具（同 spaceTools：无条件注册，缺了 = 假能力）
        spaceTidySubmitExtension,
        // ⭐ v1.0.39 / plan 172 W2-5 —— 判定走**唯一实现点**
        //   （`shared/mcp-native-toggle.ts`）⇒ 与上面「剔除提示词里的工具目录」
        //   用的是**同一个**判据，不会一处开一处关。
        ...(isNativeMcpEnabled(process.env)
          ? []
          : [clawdaoMcpBridgeExtension, webSearchExtension]),
      ],
    },
  });

  // ⭐⭐ v1.0.33 / fix-41 —— **不再用收窄副本覆盖完整清单**（这是个真 bug）。
  //
  // ⚠️ 原来这里把 `services.resourceLoader.getSkills()` 的结果**写回**
  //   `skillCatalogRef.skills`。但 SDK 的 `getSkills()` 返回的是
  //   **skillsOverride 收窄之后**的副本（`resource-loader.js`：
  //   `this.skills = resolvedSkills.skills`）⇒ 那份副本**只剩「用户自建技能」**
  //   （实测真机 0~3 条）⇒ 完整清单被覆盖成空壳。
  //
  //   后果（真机实测）：
  //   ① 按需层对着近乎空的目录打分 ⇒ **命中 0 次**（`[本轮相关技能]` 一次没出现过）；
  //   ② `load_skill` 也只能取到那几条 ⇒ 内置技能库（185 条）形同虚设
  //      （真机 13025 次工具调用里 `load_skill` 只被调 5 次）。
  //
  // ⇒ 完整清单由 `trimSkillDescriptions` 捕获（它拿的是**收窄前**的原始清单）；
  //   这里只在**它为空**时兜底（万一收窄钩子没跑到）。
  try {
    const loaded = services.resourceLoader.getSkills();
    const fallback = (loaded.skills ?? []).map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
      tags: tagsForSkillId(s.name) as string[] | undefined,
      category: categoryForSkillId(s.name) || undefined,
    }));
    // ⭐⭐ **完整清单优先**（收窄副本永远不能盖掉它 —— 那是 fix-41 的根因）。
    skillCatalogRef.skills = pickAuthoritativeSkillCatalog(skillCatalogRef.skills, fallback);
    if (skillCatalogRef.skills.length !== fallback.length) {
      console.log(
        `[pi-runtime] skill catalog for "${sessionKey}": ${skillCatalogRef.skills.length} skill(s) ` +
          `（完整清单，非收窄副本）`,
      );
    }
  } catch (err) {
    console.warn(`[pi-runtime] load_skill catalog unavailable for ${sessionKey}:`, err);
  }

  if (shellPlan.usePowerShell) {
    console.log(
      `[pi-runtime] shell plan for ${sessionKey}: powershell（未检测到 Git/bash）`,
    );
  }

  // ── v1.0.33 / fix-12：shell 工具的默认超时上限 ──────────────────────
  //
  // ⭐ 为什么必须在这里覆盖内置工具：
  //   Pi 的 bash/powershell 工具 `timeout` 参数是**可选**的
  //   （schema: "Timeout in seconds (optional, no default timeout)"），
  //   `resolveTimeoutMs(undefined)` ⇒ 没有上限。
  //   ⇒ 模型不传 timeout 时，一条卡住的命令（实测：bun 对 /tmp 下的脚本
  //     auto-install 拉 sharp 时挂死）会让工具调用**永不返回** ⇒ 回合永远
  //     停在「思考中」⇒ 而看门狗只告警不 abort ⇒ 用户只能手动再发一条消息。
  //
  // ⭐ 为什么用 customTools 而不是改 Pi：customTools 按**名字**覆盖内置工具
  //   （AgentSession._refreshToolRegistry：先铺内置、再 set 同名项）⇒
  //   工具名仍是 'bash'/'powershell'，能力面板 / 工具集徽标不受影响。
  //
  // ⚠️ 模型**显式传**的 timeout 一律尊重（长构建要能放行）—— 默认值只是兜底。
  //
  // ⭐⭐ v1.0.39 / plan 190 —— 但**不再是无条件尊重**：
  //   真机上模型把 timeout 开到 2400 / 1800 / 1700，单条命令跑了 35 / 30 / 28 分钟。
  //   ⇒ 现在是**三层取最小**：模型给的 ?? 默认 → 分类上限 → 硬顶（600s）。
  //   旧的 2 参调用（不传 policy）行为**逐字不变** ⇒ 既有单测与既有调用点不受影响。
  const shellTimeoutSeconds = readShellTimeoutSeconds();
  const shellTimeoutPolicyForTools = readShellTimeoutPolicy(process.env, shellTimeoutSeconds);
  // ⭐ plan 076 W2.3：沙箱模式下，bash 工具**在容器里跑**。
  //   沙箱关掉时 `createSandboxBashOperations` 直接返回 Pi 原本的本地执行器
  //   ⇒ **沙箱是加固，不是功能开关**（关掉它功能不变，只是少了隔离）。
  //
  //   ⚠️ Windows 的 powershell 分支**不进容器**（容器里没有 pwsh，
  //   且 W2 是 POSIX 语义）⇒ 那一路保持本地执行。
  const sandboxConfig = readSandboxConfig();
  // ⭐⭐ P0-4 —— **交给 shell 子进程的 env 必须收窄**（唯一的注入点就在这一行）。
  //
  //   Pi 的 `getShellEnv()` 是 `{ ...process.env }` 全量复制 ⇒ 子进程能读到
  //   sidecar 手里的全部 provider key 与 `PI_GATEWAY_TOKEN`（agent 一条 `env` 就搬走）。
  //   ⇒ 三条执行路径（本地 bash / docker 沙箱 / Windows powershell）**统一**包在
  //     `withSanitizedShellEnv` 里，收窄逻辑只有一份（`shell-env.ts`）。
  //   ⇒ 顺序：先收窄（内层，决定「看到什么 env」），再套超时（外层，只改 timeout）。
  const sandboxedBashOperations =
    sandboxConfig.mode === 'docker'
      ? createSandboxBashOperations(sandboxConfig)
      : createLocalBashOperations();
  const bashOperations = withSanitizedShellEnv(sandboxedBashOperations);
  const shellToolOverrides = shellPlan.usePowerShell
    ? [
        createPowerShellTool(cwd ?? process.cwd(), {
          operations: withDefaultShellTimeout(
            withSanitizedShellEnv(createLocalPowerShellOperations()),
            shellTimeoutSeconds,
            shellTimeoutPolicyForTools,
          ),
        }),
      ]
    : [
        createBashToolDefinition(cwd ?? process.cwd(), {
          operations: withDefaultShellTimeout(
            bashOperations,
            shellTimeoutSeconds,
            shellTimeoutPolicyForTools,
          ),
        }),
      ];
  console.log(
    `[pi-runtime] shell tool for "${sessionKey}": ${shellPlan.usePowerShell ? 'powershell' : 'bash'}` +
      `, default timeout = ${shellTimeoutSeconds === null ? 'none' : `${shellTimeoutSeconds}s`}` +
      `, sandbox = ${sandboxConfig.mode}`,
  );

  const result = await createAgentSessionFromServices({
    services,
    // customTools intentionally omitted: JSON-serialized tools lose execute().
    // Pi SDK default tools (read/write/edit/bash) + extensions (MCP/web-search) handle all file ops.
    // ⚠️ 例外 1：Windows 无 Git 时补 Pi 自带的 powershell 工具（见上）。
    //    这条路径是**进程内**调用（不是 HTTP 序列化），execute() 闭包不会丢。
    // ⚠️ 例外 2（fix-12）：同名覆盖 bash/powershell，给 shell 执行补**默认超时**。
    // ⭐ 类型：bash / powershell 两个工具的泛型不同（AgentTool vs ToolDefinition）
    //   ⇒ 数组的联合类型推不出 SDK 期望的 `ToolDefinition<TSchema, unknown, any>[]`。
    //   这里显式收口（运行时形状不变：仍是那两个工具对象）。
    customTools: shellToolOverrides as unknown as ToolDefinition[],
    ...(shellPlan.excludeBash ? { excludeTools: ['bash'] } : {}),
    sessionManager: manager,
    ...(pinnedModel ? { model: pinnedModel } : {}),
  });
  console.log(`[pi-runtime] createAgentSession succeeded for "${sessionKey}", model: ${result.session.model?.id ?? 'unknown'}, has systemPrompt in session: ${!!result.session.systemPrompt}, sessionFile: ${manager.getSessionFile()}`);

  // v1.0.27 037-B follow-up — make the session JSONL tell the truth after
  // a (re)create with a model pin. The SDK treats `options.model` as the
  // session's *initial* model: it wins over the JSONL restore chain
  // (createAgentSession only restores when `!options.model`), but unlike
  // setModel() it does NOT append a `model_change` entry. So after every
  // recreate (sidecar restart, tools/cwd fingerprint change, LRU eviction)
  // the session file kept showing the *previous* model as the last
  // model_change — observed 2026-08-21: the CEO session actually answered
  // on minimax-cn/MiniMax-M3 while its JSONL's last model_change still
  // said deepseek/deepseek-v4-pro, and the CEO (reading the file via its
  // own tools) mis-reported the stale entry as its identity. Whenever the
  // restored history disagrees with the pin, force an explicit setModel()
  // so the drift is recorded as a real model_change entry.
  if (pinnedModel) {
    const restored = manager.buildSessionContext().model as
      | { provider?: string; modelId?: string }
      | undefined;
    const restoredForCompare = restored
      ? { provider: restored.provider, id: restored.modelId }
      : undefined;
    if (needsModelRepin(restoredForCompare, pinnedModel.provider, pinnedModel.id)) {
      try {
        await result.session.setModel(pinnedModel);
        console.log(
          `[pi-runtime] createSession ${sessionKey}: recorded model_change ` +
            `${restored ? `${restored.provider}/${restored.modelId}` : 'none'} → ${pinnedModel.provider}/${pinnedModel.id}`,
        );
      } catch (err) {
        // setModel() throws when no credential is configured for the
        // provider. The pin still stands for this session (the SDK applied
        // options.model), so log and continue instead of failing creation.
        console.warn(`[pi-runtime] createSession ${sessionKey}: model_change pin-back failed:`, err);
      }
    }
  }

  const entry: SessionEntry = {
    key: sessionKey,
    // ⭐ v1.0.32 / plan 070 W2 —— 身份与归属分离：
    // · sessionId = 唯一身份（= header.id = SDK getSessionId()，**物理同源**）
    // · ownerId   = 角色归属（不可变）
    sessionId: manager.getSessionId(),
    ownerId: resolveOwnerIdOf(sessionKey),
    session: result.session,
    // ⭐⭐ v1.0.33 / fix-46 —— 留住 resourceLoader ⇒ 装完技能能**热加载**。
    resourceLoader: services.resourceLoader as unknown as {
      reload: (options?: unknown) => Promise<void>;
    },
    // ⭐ v1.0.32 / plan 071 W1 —— 记下 cwd ⇒ 派工工具知道「用户选的应用」。
    cwd: cwd ?? process.cwd(),
    subscribers: new Set(),
    // plan 039 — `null` means "no prompt has been issued yet" →
    // `/api/employee/:id/tools` surfaces all tools as
    // `active: true` (matches the "no gating" default). The
    // first `promptEmployee` call below will populate this
    // with the actual active set.
    activeToolNames: null,
  };

  // ── v1.0.32 / plan 070 W2 —— 登记进**权威索引** ──────────────
  //
  // ⭐ 索引是「有哪些会话、属于谁、文件在哪」的唯一权威
  //   （取代「扫目录 + 猜前缀 + 另一份 project 绑定表」）。
  //
  // ⚠️ **失败不许阻塞会话创建** —— 索引是辅助数据，写坏了只降级
  //   （W3 之后列表才会真正依赖它；那时再把失败升级为响亮报错）。
  try {
    if (!entry.ownerId) {
      // ⭐ 推不出归属 ⇒ 不登记（**不许猜**）；列表仍会从 legacy 扫到它。
      console.warn(
        `[pi-runtime] session ${sessionKey} 的 ownerId 推不出 ⇒ 未登记进索引` +
          `（新形态需从 sessions/index.json 反查 owner）`,
      );
    } else {
      const index = readSessionIndex(getSessionDir());
      writeSessionIndex(
        getSessionDir(),
        upsertSession(index, {
          sessionId: entry.sessionId,
          ownerId: entry.ownerId,
        role: entry.ownerId === 'ceo' ? 'ceo' : 'employee',
        // ⭐ v1.0.39 跨平台口径（§13）：`relative()` 在 Windows 上产出 `\`，
        // 而 `session-migrate` 的幂等判据用 POSIX `/` 比对 ⇒ 落盘统一成 `/`。
        file: toPortableRelative(relative(getSessionDir(), file)),
          legacyKey: sessionKey,
          updatedAt: new Date().toISOString(),
        }),
      );
    }
  } catch (err) {
    console.warn(
      `[pi-runtime] session index write failed for ${sessionKey}:`,
      err instanceof Error ? err.message : err,
    );
  }

  // Forward session events to all subscribers + BroadcastChannel (multi-tab sync)
  let wsBus: typeof import('./ws-bus') | null = null;
  result.session.subscribe((event: AgentSessionEvent) => {
    // v1.0.33 / plan 074 W4 —— ⭐ **有输出 ⇒ 重置停滞计时**。
    // 任何会话事件都说明 agent 还活着（文本增量 / 工具调用 / 用量…）⇒
    // 只有「长时间一个事件都没有」才是停滞。
    getStallWatchdog().noteOutput(sessionKey, Date.now());
    // ── ⭐ v1.0.33 / fix-30 —— SDK 的压缩事件 ⇒ 前端提示 ────────
    //
    // ⭐ 真机取证（2026-10-25）：JSONL 里有 6 个 compaction entry（压缩**确实**发生了），
    //   但日志里 `auto-compact` 一行都没有 ⇒ 真机上的压缩是 **SDK 自己贴窗时压的**
    //   ⇒ 侧写没监听 ⇒ 事件被丢弃 ⇒ 前端「已压缩」提示**永远不出现**。
    // ⇒ 现在直接接 SDK 的事件：无论谁触发，用户都能看到。
    // ⭐ SDK 的**会话层**事件（agent-session 发出）：`compaction_start` / `compaction_end`
    //   （扩展层的 `session_before_compact` 不在 agent-session 的事件流里 ⇒ 不在这里判）
    if (event.type === 'compaction_start' || event.type === 'compaction_end') {
      compactionBridge.handle(sessionKey, event as unknown as { type?: string });
      // ⭐ v1.0.35 / plan 129 —— 压缩会把上文那份项目上下文摘要掉
      //   ⇒ 下一轮必须**全量重灌**（否则指针会悬空 ⇒ 模型丢了项目文档）。
      if (event.type === 'compaction_end' && entry.projectContext) {
        entry.projectContext = { ...entry.projectContext, stale: true };
      }
    }
    // ── ⭐ v1.0.34 / plan 081 W2 —— 消息配对记账 ─────────────────────
    //
    // ⚠️ 判的是**顶层** SDK 事件类型（`message_start` / `message_end`），
    //   **不是** `assistantMessageEvent.type`（后者是消息**内部**的成员）。
    //
    // ⚠️ 为什么必须在这里（订阅回调的最前面）：配对是**回合级**账本，
    //   一旦某条 `message_start` 因为任何原因没被记上 ⇒ 回合结束时
    //   `unpaired > 0` ⇒ 守卫会红 ⇒ 我们能立刻知道「有一轮消息没闭合」。
    //
    // ⚠️ vendor 的 `AgentMessage` **没有 id 字段** ⇒ 配对按 **FIFO**
    //   （SDK 严格顺序发 start/end）⇒ 见 `turn-lifecycle.ts`。
    if (event.type === 'message_start') {
      onMessageStart(sessionKey);
    } else if (event.type === 'message_end') {
      onMessageEnd(sessionKey);
    }
    // U5: intercept tool execution errors before any downstream consumer
    const mapped = mapEvent(event);
    const finalEvent = interceptToolError(event, mapped);
    // ── ⭐ v1.0.34 / plan 080 —— 「空正文 text 事件」在这一层就整帧丢掉 ──
    //
    // 真机事故（2026-11-01）：Pi SDK 在工具密集的回合里，会为 `toolcall_delta`
    //   与各种生命周期标记**兜底产出一帧正文为空串的 `text` 事件**（300~420 帧/秒）
    //   ⇒ 前端每帧一次 store 更新 ⇒ 渲染嵌套超限（React #185）
    //   ⇒ 弹窗画不出 / 按钮点不动 ⇒ 问答与审批连续超时 ⇒ 界面永不收敛
    //   （**后端 20:28:48 就收尾了**，用户 21:06 强杀重启）。
    //
    // ⇒ 丢在这一层：**不通知订阅者 / 不进 bus / 不写 bus_events / 不进 SSE**。
    //   判据见 `event-noise.ts`（只有一条：正文长度严格为 0）。
    //   刻意**不**把纯空白算噪声（流式 markdown 里空白是内容），
    //   也刻意**不**碰 `type === 'unknown'`（plan 039 的 message_end 静默桩，
    //   动它会改变「一条 message_end 一条事件」的配对语义）。
    //
    // ⚠️ 为什么不改 `mapEvent` 的签名（返回 null 表示丢弃）：那会逼全链路
    //   （`interceptToolError` / 订阅者回调 / busPublish / 各处调用点）改成
    //   `AgentEvent | null`，一次判据变成全仓类型迁移 —— 收益为零、风险不小。
    //   在这一处 `return` 的效果与「源头不产出」完全等价。
    //
    // ⚠️ 必须在 `noteOutput` **之后**：空帧虽然不发给前端，但它仍然证明
    //   「agent 还活着」⇒ 不应该被停滞看门狗算成「没输出」。
    if (isNoiseEvent(finalEvent as unknown as NoiseCheckableEvent)) return;
    // ── ⭐ v1.0.34 / plan 081 —— 「高频且无值」的生命周期帧也整帧丢掉 ──
    //
    // ⚠️ 为什么 081 的**正名**还需要这一层：
    //   正名解决的是「不说假话」（磁盘上不再有空正文 text），
    //   **不解决**「行数太多」—— `toolcall_delta` 仍是 300~420 帧/秒
    //   ⇒ 一个 10 分钟回合能写 18 万行 ⇒ 几分钟撞 `BUS_LOG_MAX_ROWS`
    //   ⇒ 别的话题被整段挤掉。
    //
    // ⚠️ 只丢 `toolcall_delta`（`toolcall_start` / `toolcall_end` 是低频的
    //   **有意义的边界**，将来做「流式 tool chip」要靠它们）⇒ 判据见
    //   `event-noise.ts` 的 `isNoValueLifecycleFrame`。
    if (isNoValueLifecycleFrame(finalEvent as unknown as NoiseCheckableEvent)) return;
    // v2.16 debug: log unknown event types so we can fix mapEvent
    if (mapped.type === 'unknown') {
      const raw = event as { type?: string; text?: string; content?: unknown; message?: unknown };
      console.log(`[pi-runtime] UNKNOWN raw type="${raw.type ?? 'MISSING'}", hasText=${typeof raw.text === 'string'}, hasContent=${raw.content !== undefined}, contentType=${typeof raw.content}, contentPreview=${typeof raw.content === 'string' ? raw.content.slice(0,120) : typeof raw.content === 'object' ? JSON.stringify(raw.content).slice(0,120) : String(raw.content).slice(0,120)}`);
    }
    for (const cb of entry.subscribers) {
      try { cb(finalEvent); } catch (err) { console.error('[pi-runtime] subscriber threw:', err); }
    }
    // Lazy-load ws-bus to avoid circular dependency at module init
    if (!wsBus) wsBus = require('./ws-bus');
    if (wsBus) wsBus.busPublish(sessionKey, finalEvent);
    // ponytail: v1.0.30 — 实时 token 用量。把真实数字透传到 per-session topic，
    // FE 端 tokenUsageBridge.handleSessionTokenUsageEvent 直接 dispatch setUsage，
    // 跳过 5s 轮询 + chars/4 估算。totalTokens 缺失时降级为 input+output 之和。
    //
    // ⭐⭐⭐ **必须从「原始事件」取，不能从 `finalEvent` 取**（2026-10-22 实测修）：
    //   `finalEvent = interceptToolError(event, mapEvent(event))` ⇒ 它是**映射后**的
    //   事件（`{type:'text', timestamp, payload:{text}}`）⇒ **usage 在映射时丢了**
    //   ⇒ `finalEvent.message?.usage` **恒为 undefined**
    //   ⇒ `session.token_usage` **从来没被 publish 过** ⇒ 用量永远是「服务端未返回」
    //   ⇒ **验收 A18 实际不成立**。
    //
    //   真实位置：**原始** SDK 事件的 `message.usage`
    //   （vendor 的 `MessageEndEvent { type:'message_end'; message: AgentMessage }`，
    //    `AssistantMessage.usage: Usage = {input, output, totalTokens, ...}`）。
    //   ⇒ 所以这里读 `event.message?.usage`（原始），并**兼容** `finalEvent`
    //   （万一某个 vendor 版本把 usage 放进了映射结果）。
    const usage = extractTokenUsage(event, finalEvent);
    if (wsBus && usage) {
      // ⭐⭐⭐ v1.0.33 / fix-43 —— **节流**。
      //
      // 真机取证（Lisa 员工会话 20 分钟）：`session.token_usage` 发了 **7602 条**
      // （占该 topic 全部事件的 50%）⇒ 原始 SDK 事件**每一条**都带着累计 usage
      // ⇒ 一个 topic 20 分钟就能写掉 30000 行 ⇒ 把全局预算吃光
      // ⇒ 别的会话（包括当前会话）被整段挤掉。
      //
      // ⭐ 为什么节流**不丢信息**：前端（`tokenUsageBridge` → `setUsage`）
      // 和 CLI（`stats.usage = usage`）用的都是**绝对值**
      // ⇒ 窗口内重复的那些累计值没有信息量 ⇒ 只留最后一条即可。
      publishTokenUsageThrottled(sessionKey, usage);
    }
  });

  return entry;
}

// ── public API ─────────────────────────────────────────────────────────

// ponytail: removed `CeoPromptRequest` / `CeoPromptResponse` — plan 18
// stage 2. CEO chat reuses `EmployeePromptRequest` via
// `createCeoSessionViaGateway` (employeeId='ceo'); the separate CEO
// shapes were only consumed by the now-deleted `/api/ceo/prompt` route.

export interface EmployeePromptRequest {
  prompt: string;
  /**
   * ⭐ v1.0.33 / fix-41 —— **用户禁用的技能 id**（前端偏好状态，随请求下发）。
   *
   * ⚠️ **为什么走请求而不是 sidecar 自己读**：
   *   - 「启用/禁用」是**UI 偏好**，存在前端的 Tauri store（`store.bin`）里
   *     ⇒ sidecar（Bun 进程）读不到；
   *   - 「怎么召回」是**机制** ⇒ 归 sidecar（**唯一**预筛器，FE 那份镜像已删）。
   *   ⇒ 职责切分：**状态归前端下发，机制归后端唯一实现**。
   *
   * ⭐ 传的是**禁用**清单（通常为空）而不是启用清单（185 条）⇒ 每轮开销可忽略。
   */
  disabledSkillIds?: string[];
  /**
   * v1.0.29 fix — multimodal image content blocks forwarded from the renderer.
   * Passed through to `session.prompt(text, { images })` so the LLM receives
   * the actual image content part (not a text-only "saved to path" hint whose
   * success depends on the `read` tool and the model's `input` capabilities).
   */
  images?: Array<{ type: 'image'; data: string; mimeType: string }>;
  /** Custom tool definitions — execute() closures are NOT serialized. Pi native tools replace them. */
  tools?: ToolDefinition[];
  /** v2.16 — full system prompt with tool-use rules, built by the frontend's buildEmployeeSystemPrompt(). */
  systemPrompt?: string;
  /** Optional system prompt override — when set, replaces the default employee prompt. */
  systemPromptOverride?: string;
  /** Project workspace path — Pi native tools (read/write/edit/bash) operate in this directory */
  cwd?: string;
  // Bug 004-006 — pin a specific model so the SDK doesn't fall back to
  // findInitialModel() (which returns undefined when auth.json is empty
  // and no settings.json default exists). The renderer picks the model
  // from its modelRegistry; the sidecar just forwards the pin.
  /** Provider id (e.g. "deepseek"). Combined with `modelName` to pin the LLM. */
  modelProvider?: string;
  /** Model id within the provider (e.g. "deepseek-v4-flash"). */
  modelName?: string;
  /** Plan 037-B — protocol override for the pinned model (entry.api). */
  modelApi?: string;
  /** Plan 037-B — endpoint override; also enables fallback synthesis when
   *  the models.json sync hasn't landed yet (save→prompt race). */
  modelBaseUrl?: string;
  /**
   * plan 065 Δ282 — 官方网关的**本轮**会话令牌，**只在这一轮内存活**。
   *
   * ⚠️ 为什么它**必须每轮下发**、而不是启动时读一次：
   *   `_modelRuntime` 与员工 session 都是长期缓存，而令牌随登录变化
   *   ⇒ 启动时读一次会在用户重新登录后一直用**旧令牌**发请求，
   *   401 表现为「员工突然不干活」而不是「请重新登录」。
   *
   * ⚠️ 为什么不写进 auth.json：ADR-045 规定凭证只有一套保管方式
   *   （渲染侧 accountBridge），sidecar 只做中转；落盘 = 第二份保管方式。
   *   落到内存走 `ModelRuntime.setRuntimeApiKey`（SDK 自带的
   *   non-persistent overlay，`RuntimeCredentials.overrides`）。
   *
   * ⚠️ 闸门是 env `CLAWDAO_GATEWAY_EMPLOYEE_CREDENTIAL`，**默认关**。
   */
  apiKey?: string;
  /**
   * v1.0.27-pi bug 022 — the Pi SDK (0.80.10) throws
   *   "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp')..."
   * if `session.prompt()` is called while a previous turn is still streaming.
   * Forwarding the FE's choice (or our internal default) lets the SDK
   * either interrupt the current turn ('steer') or queue the message
   * for delivery after the current turn finishes ('followUp'). Without
   * this field the second prompt is rejected with 500 and the FE surfaces
   * a raw "Gateway error" toast.
   */
  streamingBehavior?: 'steer' | 'followUp';
  /**
   * v1.0.27-pi follow-up — per-turn runtime prefs from the chat input
   * (能力 / 思考 / 授权 / 浏览器操控). Forwarded verbatim from the
   * renderer; applied to the cached Pi session BEFORE the prompt:
   *   - capabilityIds → session.setActiveToolsByName() allowlist
   *     (Pi built-ins + selected web_search / MCP servers / browser
   *     MCP tools; see tool-gating.ts for the exact rules).
   *   - thinkingLevel → session.setThinkingLevel() (Pi-native).
   *   - allowBrowser=false → browser-class tools stripped server-side.
   *   - alwaysApprove → consumed by the approval gate (extensions/
   *     approval-gate.ts): true skips the pre-execution tool_call
   *     interception for this turn; false/absent gates bash/write/edit
   *     behind a renderer approval round-trip.
   */
  capabilityIds?: string[];
  thinkingLevel?: GatedThinkingLevel;
  /**
   * ⭐⭐⭐ v1.0.33 / fix-53 —— **任务级会话 id**（派工一单一会话）。
   *
   * 不传 ⇒ 历史 1:1 会话 `clawdao:employee:<employeeId>`（员工聊天，行为不变）；
   * 传了 ⇒ `clawdao:employee:<employeeId>:<sessionId>` ⇒ 独立 JSONL / 独立上下文。
   *
   * ⚠️ 三个消费端必须**同源**（否则前端订阅不到事件 / 停止打不中会话）：
   *   ① 建会话的文件路径与 bus topic（sidecar 的 `entry.key`）
   *   ② 前端 `agent-server.ts` 订阅的 topic
   *   ③ `POST /api/cancel` 的 `sessionKey`
   *   ⇒ 三处都走 `session-identity.employeeSessionKeyOf()`，禁止各处手拼。
   */
  sessionId?: string;
  /**
   * ⭐ v1.0.33 / fix-52 —— **模型 pin 失败必须让本回合失败**。
   *
   * 默认（聊天）为 `false`：pin 失败只记 `capabilityDrift`、用旧模型继续
   * （长会话不被打断）。派工把它设为 `true`：新任务用错模型 = 产出错 + 用户无感，
   * 必须显式失败并回报原因（见 `dispatch-to-employee`）。
   */
  strictModelPin?: boolean;
  allowBrowser?: boolean;
  /** ⭐ plan 197 §24 —— true = 本轮放行 computer_use_* 桌面工具（缺省关）。 */
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
  /**
   * ⭐⭐ v1.0.38 —— **只读整理轮**（空间 AI 整理；用户 2026-12-08 拍板）。
   *
   * `true` ⇒ 活跃工具集只留 `tool-gating.TIDY_TOOLS`（列 / 读 / 搜 / 提交）。
   * 手动路径（`space_ai_prepare`）不传它 —— 由会话级标记收口
   * （`commands/space-tidy-session.ts` 的 `isTidySessionPrepared`）。
   */
  tidyMode?: boolean;
  /**
   * ⭐⭐⭐ fix-42 —— **中断信号**（上游回合的中止信号）。
   *
   * ⚠️⚠️⚠️ **为什么必须透传**（真机 2026-10-29 10:02~10:22）：
   * 派工工具是**在 CEO 的回合里嵌套调用**员工回合的 ⇒ 它拿得到
   * CEO 回合的 `AbortSignal`，但**旧实现没有往下传** ⇒
   * 用户按「停止」只杀掉了 CEO 回合，**员工的回合继续跑满 20 分钟**
   * ⇒ 目标一直「忙」⇒ 后续每一次派工都撞「Agent is already processing」
   * ⇒ **死循环的物理原因**。
   *
   * ⇒ 现在：信号触发 ⇒ **员工回合一起中止** ⇒ 目标立刻变闲。
   */
  signal?: AbortSignal;
  /**
   * ⭐ plan 099 Phase 3 —— 公开 issue 会话：禁止弹 `ask_user_question`。
   * 由 issue runner 设置；执行期需要信息只能走 issue 工具。
   */
  issueMode?: boolean;
  /**
   * ⭐ plan 099 Phase 3 —— issue 工具上下文（client + lease）。
   * 只在 issue runner 的回合里出现；prompt 前 set、finally 清。
   */
  issueToolContext?: {
    client: import('./extensions/issue-tools.js').IssueToolClient;
    publicNo: string;
    leaseToken: string;
  };
}

export interface EmployeePromptResponse {
  success: boolean;
  sessionKey: string;
  employeeId: string;
  reply?: string;
  error?: string;
  /**
   * v1.0.33 — 失败分类（仅 `success === false` 时有值）。
   *   - `'error'`     provider 明确报错
   *   - `'truncated'` 输出被截断（上下文写满 / 单轮输出预算烧完）
   * 前端据此给出不同引导：截断 ⇒ 提示「发『继续』」或压缩会话。
   */
  failureKind?: 'error' | 'truncated';
  /** 仅 `failureKind === 'truncated'` 时有值。 */
  truncationCause?: 'context' | 'output';
  /**
   * ⭐⭐ v1.0.39 / plan 190 ④ —— **本回合的工具耗时归因**。
   *
   * ⚠️ 为什么要有：真机派工 `b66a95b4` 跑了 83 分钟、其中 powershell 占 4290 秒
   *   ⇒ 只报「用了 83 分钟」没用 ⇒ 必须让调用方知道「**时间花在哪个工具上**」。
   */
  timing?: ToolTimingSummary;
  /**
   * ⭐ fix-42 —— **这次请求是被排队了，不是立刻执行的**。
   *
   * ⭐ 判定口径：调用前后**会话消息条数没变** ⇒ 说明 SDK 走了
   * `followUp` 排队路径（Pi SDK 的 `session.prompt()` 在目标正在跑时，
   * 传 `streamingBehavior:'followUp'` 会**立即 resolve** 并把消息排进下一轮）。
   *
   * ⇒ 派工工具据此给 CEO 一句**明确**的回话（「已排队」），
   * 而不是让 CEO 以为派工失败了又去重派（真机死循环的一环）。
   */
  queued?: boolean;
  /**
   * ⭐⭐⭐ fix-43 —— **这次请求是被「结算」提前结束的**（中止 / 客户端断连）。
   *
   * ⭐ 为什么需要这个字段：真机取证（2026-10-29）发现
   * 「POST 进来 2 次、`promptEmployee returned` 只有 1 次」
   * ⇒ 第二个请求**永久 pending** ⇒ 前端 `await` 挂死。
   * ⇒ 现在请求**一定会结算**；结算原因是「被中止」时用这个字段如实标记
   * ⇒ 消费方（路由 / CLI / 前端）能区分「跑完了但失败」与「被叫停了」。
   */
  aborted?: boolean;
  /**
   * ⭐ v1.0.34 —— **失败原因码**（仅 `success === false` 且能归因时有值）。
   *
   * `'model_not_chat_capable'`：pinned 模型不支持对话（典型：把 Ollama 的
   * 图像生成模型 `x/flux2-klein:latest` 当聊天模型用 ⇒ provider 400
   * `does not support chat`）。路由据此**不返回 500**，改用 422 + 该 code，
   * 让客户端能识别「换模型就好」而不是「平台故障」。
   */
  failureCode?: 'model_not_chat_capable';
}

/** Initialize the Pi runtime. Call once at sidecar startup. */
export async function init(): Promise<void> {
  console.log('[pi-runtime] Initializing...');
  // Ensure ~/.clawdao directory and files exist BEFORE any other init
  ensureClawdaoDir();
  ensureClawdaoConfigDir();
  migrateAuthJson();
  ensureSessionDir();
  migrateLegacySessionsDir();
  // ⭐ v1.0.38 / plan 168 W1 —— **纯配置类文件搬出空间根**（幂等；源已不在 ⇒ 无动作）。
  //   必须在 `ensureProvidersFile()` **之前**：否则它可能又按老路径建一份。
  try {
    const moved = migrateConfigOutOfSpace();
    for (const a of moved) {
      console.log(`[pi-runtime] config-out-of-space: ${a.name} → ${a.action} ${a.target}`);
    }
  } catch (err) {
    console.warn('[pi-runtime] config-out-of-space migration failed (non-fatal):', err);
  }
  // ⭐ v1.0.39 / plan 184 D3 —— **空间根默认落点迁到 `<clawdaoHome>/workspace`**（幂等）。
  //   只迁「库里存着旧默认 `getClawdaoHome()`」的行；用户自定义过的根一律不动。
  //   ⚠️ 迁移后旧根下的内容不再属于空间 ⇒ 搬家必须**先于**这次启动完成
  //   （顺序见 plan 184 §执行顺序）。
  try {
    const m = migrateSpaceRootToWorkspace();
    if (m.changed) {
      console.log(`[pi-runtime] space-root: ${m.from} → ${m.to}（${m.reason}）`);
    }
  } catch (err) {
    console.warn('[pi-runtime] space-root migration failed (non-fatal):', err);
  }
  ensureProvidersFile();
  console.log('[pi-runtime] Session dir:', getSessionDir());
  // v1.0.33 / plan 074 W4 —— 启动停滞看门狗（只告警，绝不 abort）。
  startStallWatchdog();
  // v1.0.33 / plan 074 W3 —— 启动时扫一遍**超阈值**的会话文件并轮转。
  // 此刻没有任何会话是活跃的 ⇒ 全部可安全重写。
  // （只 stat 不解析 ⇒ 200MB 的目录也只是几十次 stat。）
  try {
    const maxBytes = sessionMaxBytes();
    if (maxBytes > 0) {
      const results = sweepSessionFiles(getSessionDir(), { maxBytes });
      for (const r of results) {
        if (r.action === 'rotate') {
          console.log(
            `[pi-runtime] startup sweep rotated a session: ${r.totalBytes} → ${r.totalBytes - r.cutBytes} bytes ` +
              `(cut ${r.cutCount} entries)`,
          );
        }
      }
      if (results.length > 0) {
        console.log(`[pi-runtime] startup sweep inspected ${results.length} oversized session file(s)`);
      }
    }
  } catch (err) {
    console.warn('[pi-runtime] startup session sweep failed (non-fatal):', err);
  }
  console.log('[pi-runtime] Init complete.');
}

/** Migrate auth.json from legacy `~/ClawDao/auth.json` (user data root)
 *  to `~/.clawdao/auth.json` (system config root). Safe to call
 *  repeatedly — no-op if the legacy file doesn't exist or the target
 *  already has keys. */
function migrateAuthJson(): void {
  const oldAuthFile = resolve(getClawdaoHome(), 'auth.json');
  const newAuthFile = resolve(getClawdaoConfigHome(), 'auth.json');
  if (!existsSync(oldAuthFile)) return;

  if (existsSync(newAuthFile)) {
    try {
      var nc = JSON.parse(readFileSync(newAuthFile, 'utf-8'));
      var nk = Object.keys(nc).filter(function(k) { return k !== 'providers'; });
      if (nk.length > 0) {
        console.log('[pi-runtime] auth.json migration skipped: target already has', nk.length, 'key(s)');
        return;
      }
    } catch (_e) { /* parse error — will overwrite */ }
  }

  try {
    var oc = JSON.parse(readFileSync(oldAuthFile, 'utf-8'));
    var ok = Object.keys(oc).filter(function(k) { return k !== 'providers'; });
    if (ok.length === 0) return;

    writeFileSync(newAuthFile, JSON.stringify(oc, null, 2), 'utf-8');
    try { chmodSync(newAuthFile, 0o600); } catch (_e) { /* best-effort */ }
    console.log('[pi-runtime] Migrated', ok.length, 'provider key(s) from', oldAuthFile, 'to', newAuthFile);
  } catch (err) {
    console.log('[pi-runtime] auth.json migration skipped: could not read', oldAuthFile, err);
  }
}

/** Make sure ~/.clawdao/providers.json exists with a valid empty
 *  payload. pi-coding-agent's AuthStorage auto-creates auth.json with
 *  the same pattern (see FileAuthStorageBackend.ensureFileExists);
 *  providers.json has no equivalent, so we mirror the behaviour here.
 *  Without this the renderer's modelRegistry silently boots empty and
 *  the first setApiKey call lands in a path the sidecar never observes.
 *
 *  ⭐ v1.0.38 / plan 168 W1 —— **修既有 bug**：本函数注释一直写 `~/.clawdao`，
 *  实现却是 `getClawdaoHome()`（= `~/ClawDao`）⇒ `providers.json` 被写进
 *  **人会参与的空间根**，与 `auth.json` 所在目录不一致。现在改回配置根。 */
function ensureProvidersFile(): void {
  const dir = getClawdaoConfigHome();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const file = resolve(dir, 'providers.json');
  if (!existsSync(file)) {
    writeFileSync(file, JSON.stringify({ providers: [] }, null, 2), 'utf-8');
    try {
      chmodSync(file, 0o600);
    } catch {
      // chmod is best-effort — Windows / sandboxed environments may reject.
    }
    console.log('[pi-runtime] Initialized empty providers.json at', file);
  }
}

/**
 * Compute a stable fingerprint for a session so we can detect when it
 * must be recreated (tools OR cwd OR MCP server set changed).
 *
 * The actual implementation lives in `session-fingerprint.ts` so it
 * can be unit-tested in isolation (see `__tests__/session-fingerprint.test.ts`).
 *
 * History:
 *   - v1.0.25-pi Stage 1.3 — cwd added so switching project roots
 *     re-binds Pi's native file-tool cwd.
 *   - v1.0.27-pi follow-up — added the `mcp=` segment sourced from
 *     `process.env.CLAWDAO_MCP_ENABLED_*`. Without it, a user who
 *     pinned a `browser-*` skill would still see a cached session
 *     with no `mcp__playwright__*` tools (`setActiveToolsByName` only
 *     narrows, doesn't add).
 */
import { sessionFingerprint } from './session-fingerprint.js';
// v1.0.33 / fix-09：shell 工具决策（Windows 无 Git ⇒ powershell 顶上）
import { getShellToolPlan } from './shell-tool.js';

/**
 * plan 039 — passive lookup for read-only endpoints (e.g. `/api/employee/:id/tools`).
 * Returns the cached entry without creating one, so a missing session surfaces
 * `undefined` instead of materialising an empty session on every poll.
 * ponytail: thin `Map.get` shim — promote to a richer accessor if any caller
 * needs to subscribe/snapshot more than the entry.
 */
export function getEmployeeEntry(employeeId: string): SessionEntry | undefined {
  return _employeeEntries.get(employeeId);
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-43 —— **往某个会话追加一条自定义消息**（回报落库用）。
 *
 * ## 为什么需要它
 *
 * 异步派工的回报有两个消费端：
 * - **实时**：bus 事件（用户正看着界面 ⇒ 立刻看到）；
 * - **重载后**：会话 JSONL（只走 bus 的话，重启应用回报就没了）。
 *
 * ⇒ 回报必须**落进 CEO 会话的 JSONL** ⇒ 前端重载时
 * `hydrateFromSidecar` 把它读成一条 assistant 消息 ⇒ 用户仍然看得到。
 *
 * ## 落什么形状
 *
 * 用 SDK 的 `sendCustomMessage(..., { triggerTurn: false })`：
 * - 会话**空闲** ⇒ 立刻追加（`_appendCustomMessage`）；
 * - 会话**正忙** ⇒ 进 `_pendingCustomMessages` ⇒ 回合结束后追加
 *   （避免把消息插在「assistant 工具调用」与「工具结果」中间 ——
 *    provider 校验消息顺序时会拒绝）。
 *
 * ⚠️ **不触发新回合**（`triggerTurn: false`）⇒ 追加一条消息不该让 CEO 再跑一轮。
 */
export async function appendSessionCustomMessage(
  sessionKey: string,
  customType: string,
  text: string,
): Promise<boolean> {
  let entry: SessionEntry | undefined;
  for (const candidate of _employeeEntries.values()) {
    if (candidate.key === sessionKey) {
      entry = candidate;
      break;
    }
  }
  if (entry) {
    try {
      await entry.session.sendCustomMessage(
        {
          customType,
          content: [{ type: 'text', text }],
          display: text,
        } as never,
        { triggerTurn: false } as never,
      );
      return true;
    } catch (err) {
      console.warn('[pi-runtime] appendSessionCustomMessage failed:', err);
      return false;
    }
  }

  // ⭐⭐ v1.0.34 / plan 109 —— **文件级兜底**。
  //
  // 为什么必须有：上面的内存路径有个硬前提 —— **会话得在 `_employeeEntries` 里**。
  // ⇒ 侧写重启过、或这个会话**从未在本进程被 prompt 过** ⇒ 找不到 ⇒ 通知落不了盘
  // ⇒ 前端刷新后看不见（「员工回报」消失）。
  //
  // ⚠️ 走这条路的唯一前提是「会话**不在**内存表里」⇒ **没有活回合持有这个文件**
  // ⇒ 不会出现两个写者打架（活会话时仍走上面的 `sendCustomMessage` 排队机制）。
  try {
    const { appendCustomMessageToFile } = require('./session-custom-message') as typeof import('./session-custom-message');
    return appendCustomMessageToFile(getSessionFile(sessionKey), customType, text);
  } catch (err) {
    console.warn('[pi-runtime] appendSessionCustomMessage (file fallback) failed:', err);
    return false;
  }
}

/**
 * Get or create an Employee session by ID (cached). Recreates on tools or cwd change.
 *
 * @param sessionId ⭐ v1.0.33 / fix-53 —— **任务级会话 id**（派工一单一会话）。
 *
 *   不传 ⇒ 历史 1:1 会话 `clawdao:employee:<employeeId>`（员工聊天路径，
 *   行为一字不变）；传了 ⇒ `clawdao:employee:<employeeId>:<sessionId>`
 *   ⇒ 独立 JSONL / 独立上下文 / 独立上下文预算。
 *
 *   ⚠️ 缓存键也跟着变：`_employeeEntries` 原先按 employeeId 存，
 *   现在按「会话键去掉前缀后的那段」（`<employeeId>` 或
 *   `<employeeId>:<sessionId>`）⇒ 同一个员工的多个任务会话互不覆盖，
 *   而**历史键仍是原来的字符串**（`sessionKeyToEmployeeId` 与它严格互逆）。
 */
export async function getOrCreateEmployeeSession(
  employeeId: string,
  customTools?: ToolDefinition[],
  cwd?: string,
  modelProvider?: string,
  modelName?: string,
  modelFallback?: PinnedModelFallback,
  // v1.0.30 — system prompt is part of the session fingerprint so a
  // prompt-content change auto-evicts the cached session (SDK pins
  // session.systemPrompt at creation, no setter). Optional for
  // backwards compat with callers that don't pass it.
  systemPrompt?: string,
  // ⭐ v1.0.33 / fix-53 — 任务级会话 id（派工每次新建；员工聊天不传）。
  sessionId?: string,
): Promise<SessionEntry> {
  const tools = customTools ?? [];
  const effectiveCwd = cwd ?? process.cwd();
  // v1.0.33 / fix-09：shell 段进指纹 —— 会话装配的 shell 变了要重建会话
  const shellKey = getShellToolPlan().usePowerShell ? 'powershell' : 'bash';

  // ⭐ v1.0.33 / fix-53 —— **两个键，各管一件事**：
  //   · `sessionKeyForRole` = 真正的会话 key（落盘 / bus topic / 预算归属）
  //   · `cacheKey`         = `_employeeEntries` / 指纹表的键（历史形态下**与
  //                          employeeId 逐字相同** ⇒ 老行为零变化）
  const sessionKeyForRole = employeeSessionKeyOf(employeeId, sessionId);
  const cacheKey = sessionKeyToEmployeeId(sessionKeyForRole);

  // ⭐⭐⭐ v1.0.32 / plan 071 W2 —— **角色提示词的真值搬到侧写**。
  //
  // 此前这里写死 `You are employee ${employeeId}.`，
  // FE 传来的 systemPrompt **只参与指纹** ⇒ 前端拼的「组织结构 / 调度策略 /
  // 员工角色」整段蒸发（真机 CEO 会话里没有花名册 ⇒ 它不知道有谁可派）。
  //
  // 现在：**角色段由侧写拼**（数据源 = employees 表 ⇒ 侧写唯一拿得到真值），
  // FE 的提示词**仍然保留**（记忆 / MCP 目录 / 模型 pin / 技能恒定层不能丢）。
  const roleOwnerId = resolveOwnerIdOf(sessionKeyForRole);
  const roleSection =
    roleOwnerId === 'ceo'
      ? buildCeoRoleSection()
      : buildEmployeeRoleSection(roleOwnerId ?? employeeId);

  // ⭐⭐ v1.0.38 / plan 166 W1-8 —— **空间段注入（装配点 ①：稳定层）**。
  //
  //   用户原话：「只要提到【空间】就知道是默认知识库的位置及相关规则，
  //   而不需要用户通过复制路径等方式与之沟通」。
  //
  //   ⚠️ 两个装配点**必须都接**（plan §1.8 ②）：这里只管正常形态；
  //   `CLAWDAO_DSML_FALLBACK=1` 时 SDK 拿不到 systemPrompt ⇒ 空间段会在
  //   `promptEmployee` 的每轮前置里补（见本文件 `DSML_FALLBACK` 分支）。
  //
  //   ⚠️ 拿不到空间根**不许让会话创建失败** ⇒ try/catch + 记日志 + 不注入。
  //
  //   ⚠️ **两步合成、不改 `mergeWithRoleSection` 的调用形态**（v1.0.38 踩坑）：
  //   fix-71 的接线级守卫钉的是「角色段走 `mergeWithRoleSection(systemPrompt, roleSection)`」
  //   这条根因（防止有人把占位符写回去）；空间段是**追加**，不该顺手改掉别人的接线。
  const baseSystemPrompt =
    mergeWithRoleSection(systemPrompt, roleSection) || `You are employee ${employeeId}.`;
  const spaceSection = resolveSpaceSection(effectiveCwd);
  const effectiveSystemPrompt = spaceSection
    ? `${baseSystemPrompt}\n\n${spaceSection}`
    : baseSystemPrompt;

  // 指纹用**合成后**的提示词 ⇒ 花名册变了 **或空间根变了** ⇒ 会话重建
  // （SDK 在创建时钉死 prompt；不重建的话模型会继续用旧根）。
  const fingerprint = sessionFingerprint(tools, effectiveCwd, effectiveSystemPrompt, shellKey);

  const existingFingerprint = _employeeToolVersion.get(cacheKey);
  if (_employeeEntries.has(cacheKey) && existingFingerprint !== fingerprint) {
    console.log(`[pi-runtime] Tools/cwd changed for ${sessionKeyForRole}, recreating session...`);
    const old = _employeeEntries.get(cacheKey)!;
    old.session.dispose();
    // ⭐ v1.0.33 / fix-27 —— 会话没了 ⇒ 它的回合预算状态也必须没。
    // （`states` 是模块级 Map；重开同一文件会沿用同一个 SDK sessionId
    //   ⇒ 不清就会「继承上一世的步数计数」⇒ 一开局就已耗尽。）
    clearTurnBudgetState(old.sessionId);
    _employeeEntries.delete(cacheKey);
    _employeeToolVersion.delete(cacheKey);
  }

  if (_employeeEntries.has(cacheKey)) {
    const cached = _employeeEntries.get(cacheKey)!;
    // Model pin is deliberately NOT part of the session fingerprint: a
    // session is the task's working context, and switching models
    // mid-task must not destroy its history. Instead of recreating the
    // session, re-pin in place via setModel() — the SDK appends a
    // `model_change` entry to the session JSONL, so history is kept and
    // subsequent turns use the new model. setModel() throws when the
    // target provider has no credentials, which is the explicit,
    // user-actionable error we want.
    const currentInput = (cached.session.model as { input?: readonly string[] } | undefined)?.input;
    if (needsModelRepin(cached.session.model, modelProvider, modelName, modelFallback)) {
      const pinned = await resolvePinnedModel(modelProvider!, modelName!, modelFallback);
      await cached.session.setModel(pinned);
      console.log(`[pi-runtime] Re-pinned session for ${sessionKeyForRole} to ${modelProvider}/${modelName}`);
    } else if (modelProvider && modelName && !modelReadsImages(currentInput)) {
      // ⭐⭐ v1.0.39（用户批注 #1）—— **能力漂移重钉**：会话缓存里的模型对象
      //   可能是「修好 input 之前」那一条（`input: ['text']`）⇒ provider/id 没变
      //   ⇒ `needsModelRepin` 为 false ⇒ 这个会话会一直读不了图，直到进程重启。
      //
      //   ⚠️ 只在「当前读不了图」时才去解析（已能读图就不花这次调用）。
      //   ⚠️ 解析失败（目录 miss + 无 fallback）**不许让回合失败** —— 这里只是
      //     优化，失败就继续用现有模型（下一轮还会试）。
      try {
        const pinned = await resolvePinnedModel(modelProvider, modelName, modelFallback);
        if (needsCapabilityRepin(currentInput, (pinned as { input?: readonly string[] } | undefined)?.input)) {
          await cached.session.setModel(pinned);
          console.log(
            `[pi-runtime] Re-pinned session for ${sessionKeyForRole} to ${modelProvider}/${modelName} ` +
              `（能力漂移：会话模型 input 缺 image，钉定模型已修复）`,
          );
        }
      } catch (err) {
        console.warn(
          `[pi-runtime] capability re-pin skipped for ${sessionKeyForRole} ` +
            `(${modelProvider}/${modelName}):`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    _employeeLastUsed.set(cacheKey, Date.now());
    return cached;
  }
  console.log(
    `[pi-runtime] Creating Employee session ${sessionKeyForRole} with ${tools.length} custom tools ` +
      `(role section: ${roleSection.length} chars, prompt: ${effectiveSystemPrompt.length} chars)...`,
  );
  const entry = await createSession(
    sessionKeyForRole,
    effectiveSystemPrompt,
    tools,
    effectiveCwd,
    modelProvider,
    modelName,
    modelFallback,
  );
  _employeeEntries.set(cacheKey, entry);
  _employeeToolVersion.set(cacheKey, fingerprint);
  _employeeLastUsed.set(cacheKey, Date.now());
  evictIdleEmployeeSessions();
  console.log('[pi-runtime] Employee session ready:', entry.key);
  return entry;
}

// ── v1.0.25-pi Stage 2 — employee session LRU ─────────────────────────────
//
// Unbounded `_employeeEntries` was a memory leak: every chat that
// touched a different employeeId would permanently add a session
// (each holds a session.jsonl file handle + SDK state). Two caps:
//   * `EMPLOYEE_SESSION_MAX` — hard limit on total cached employees.
//     When exceeded, evict the oldest (LRU by `lastUsedMs`).
//   * `EMPLOYEE_SESSION_IDLE_MS` — soft cap: any session idle longer
//     than this is evicted on every new session creation.
//
// Defaults: 32 employees max, 30 min idle. Override via env. Both
// can be set to 0 / -1 to disable the corresponding cap.
const EMPLOYEE_SESSION_MAX = Number.parseInt(process.env.EMPLOYEE_SESSION_MAX ?? '32', 10);
const EMPLOYEE_SESSION_IDLE_MS = Number.parseInt(process.env.EMPLOYEE_SESSION_IDLE_MS ?? String(30 * 60 * 1000), 10);

const _employeeLastUsed = new Map<string, number>();

function evictIdleEmployeeSessions(): void {
  const now = Date.now();
  // Idle eviction.
  if (EMPLOYEE_SESSION_IDLE_MS > 0) {
    for (const [id, lastUsed] of _employeeLastUsed) {
      if (now - lastUsed > EMPLOYEE_SESSION_IDLE_MS && _employeeEntries.has(id)) {
        const entry = _employeeEntries.get(id);
        // ⭐⭐ v1.0.33 / fix-26：**正在跑的会话不许被回收**。
        //
        // 2026-10-24 用户实测（桌面端 CEO 一个长任务）：
        // 回合一开于 13:51:20，**14:22:01 被中止**（30m41s），
        // 侧写日志写的是 `LLM 请求失败: The operation was aborted.`
        // ⇒ 前端只画一个「在此处停止」标记 ⇒ **用户完全不知道发生了什么**。
        //
        // ⭐ 根因就是这个 30 分钟的空闲回收：回合进行中 `lastUsed` **不刷新**
        // ⇒ 30 分钟后它被当成「空闲会话」⇒ `session.dispose()`
        // ⇒ **正在跑的回合连同 SDK 状态一起被销毁** ⇒ 在途请求被 abort。
        //
        // ⇒ 命中时间与实测逐字吻合（13:51:20 + 30m41s = 14:22:01）⇒ 钉死。
        //
        // 修法：回收前先看「这个会话有没有在跑的 prompt」
        // （`_activePrompts` 是 prompt 进行中的权威登记表）。
        if (entry && hasActivePrompt(entry.key)) {
          continue;
        }
        try { entry?.session.dispose(); } catch { /* best-effort */ }
        // ⭐ v1.0.33 / fix-27 —— 空闲回收 ⇒ 预算状态一起清（见 fix-27 说明）。
        if (entry) clearTurnBudgetState(entry.sessionId);
        _employeeEntries.delete(id);
        _employeeToolVersion.delete(id);
        _employeeLastUsed.delete(id);
        console.log(`[pi-runtime] evicted idle employee session: ${id}`);
      }
    }
  }
  // LRU cap.
  if (EMPLOYEE_SESSION_MAX > 0 && _employeeEntries.size > EMPLOYEE_SESSION_MAX) {
    const sorted = [..._employeeLastUsed.entries()].sort((a, b) => a[1] - b[1]);
    while (_employeeEntries.size > EMPLOYEE_SESSION_MAX && sorted.length > 0) {
      const [id] = sorted.shift()!;
      const entry = _employeeEntries.get(id);
      try { entry?.session.dispose(); } catch { /* best-effort */ }
      // ⭐ v1.0.33 / fix-27 —— LRU 驱逐 ⇒ 预算状态一起清（见 fix-27 说明）。
      if (entry) clearTurnBudgetState(entry.sessionId);
      _employeeEntries.delete(id);
      _employeeToolVersion.delete(id);
      _employeeLastUsed.delete(id);
      console.log(`[pi-runtime] LRU-evicted employee session: ${id}`);
    }
  }
}

// ponytail: evictIdleEmployeeSessions used to only fire from
// createSession — long idle stretches (e.g. overnight) accumulated
// sessions in `_employeeEntries` until the next prompt. A 60s
// interval catches them without sitting in the hot path; `.unref()`
// keeps it from blocking Bun's exit.
if (typeof globalThis.setInterval === 'function') {
  const handle = setInterval(() => {
    try { evictIdleEmployeeSessions(); } catch (err) {
      console.warn('[pi-runtime] periodic evict threw:', err);
    }
  }, 60_000);
  handle.unref?.();
}

// ponytail: removed `buildToolTrace` — plan 18 stage 2 deleted the only
// caller (`promptCeo`). `promptEmployee` never wired it in. Add back when
// a "show what happened" employee UI surfaces the trace.

// ── employee workspace (U8) ──────────────────────────────────────────────

/**
 * Read workspace files (MEMORY.md, SOUL.md, USER.md) for the given
 * employee and format their contents as a system-level context block.
 *
 * Files are stored at `~/.clawdao/employees/<employeeId>/`.  If none of
 * the three files exist the function returns `null` so callers can skip
 * the injection entirely.
 */
function loadEmployeeWorkspaceContext(employeeId: string): string | null {
  const workspaceDir = resolve(getClawdaoHome(), 'employees', employeeId);

  if (!existsSync(workspaceDir)) return null;

  const files = ['MEMORY.md', 'SOUL.md', 'USER.md'];
  const parts: string[] = [];

  for (const file of files) {
    const filePath = resolve(workspaceDir, file);
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf-8');
      // Strip YAML/HTML comments from the content for cleaner injection
      const cleaned = content.replace(/<!--[\s\S]*?-->/g, '').trim();
      if (cleaned) {
        parts.push(`<context from ${file}>\n${cleaned}\n</context>`);
      }
    } catch (err) {
      console.warn(`[pi-runtime] Failed to read workspace file ${file}:`, err);
    }
  }

  if (parts.length === 0) return null;

  // Chinese instruction so the LLM understands the purpose in its
  // primary language (the rest of the system prompt is English).
  const instruction =
    '你有 workspace 文件：MEMORY.md（持久化记忆）、SOUL.md（人格）、' +
    'USER.md（用户画像）。跨会话用它们维护上下文。';

  return `${instruction}\n\n${parts.join('\n\n')}`;
}

// ── project context (v1.0.24-pi + Sub-Plan U9 follow-up) ─────────────────
/**
 * Load the *project* context — files inside the user's selected project
 * cwd that the LLM needs to see when answering project-scoped questions
 * (e.g. "当前控制面板的内容是什么？"). Mirrors Codex's `ProjectDoc`
 * auto-load: AGENTS.md wins, README.md is fallback. We also enumerate
 * project-local skills (`.clawdao/skills/<name>/SKILL.md`) so the LLM
 * knows that custom per-project skills exist before reaching for a
 * global one. Returns `null` when cwd is empty/missing so callers can
 * skip injection entirely (no project attached = global Q&A mode).
 *
 * ponytail: size-bounded — each file capped at MAX_FILE_CHARS to keep
 * prompt growth predictable; subagent long-context task is the right
 * tool for projects that genuinely need full-file ingestion.
 */
const MAX_FILE_CHARS = 8000; // ~2k tokens — keep total prompt small
const PROJECT_DOC_CANDIDATES = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'README.zh-CN.md'];

function readProjectDocFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath, 'utf-8');
    const cleaned = content.replace(/<!--[\s\S]*?-->/g, '').trim();
    if (!cleaned) return null;
    const truncated = cleaned.length > MAX_FILE_CHARS
      ? cleaned.slice(0, MAX_FILE_CHARS) + '\n…(truncated)'
      : cleaned;
    return `<context from ${filePath}>\n${truncated}\n</context>`;
  } catch (err) {
    console.warn(`[pi-runtime] Failed to read project doc ${filePath}:`, err);
    return null;
  }
}

function listProjectSkills(cwd: string): string[] {
  const skillsRoot = resolve(cwd, '.clawdao', 'skills');
  if (!existsSync(skillsRoot)) return [];
  try {
    const { readdirSync, statSync } = require('fs') as typeof import('fs');
    return readdirSync(skillsRoot)
      .filter((name) => {
        try {
          return statSync(resolve(skillsRoot, name, 'SKILL.md')).isFile();
        } catch {
          return false;
        }
      })
      .slice(0, 20); // cap the list, LLM only needs to know they exist
  } catch {
    return [];
  }
}

/**
 * Returns a compact block describing the active project. Layout:
 *   ─ line 1: cwd path
 *   ─ line 2+: AGENTS.md / README.md contents (one of them, first hit)
 *   ─ last: enumerated project-local skills (if any)
 * Returns null when cwd is missing (no project — global Q&A).
 */
function loadProjectContext(cwd: string | undefined): { text: string; docPath?: string } | null {
  if (!cwd || typeof cwd !== 'string') return null;
  if (!existsSync(cwd)) return null;

  const parts: string[] = [];
  parts.push(`<project cwd="${cwd}">`);

  // AGENTS.md wins, then CLAUDE.md, then README.md (zh then en).
  let docFound = false;
  let docPath: string | undefined;
  for (const candidate of PROJECT_DOC_CANDIDATES) {
    const doc = readProjectDocFile(resolve(cwd, candidate));
    if (doc) {
      parts.push(doc);
      docFound = true;
      docPath = resolve(cwd, candidate);
      break;
    }
  }
  if (!docFound) {
    parts.push('(no AGENTS.md / README.md found in project root)');
  }

  const skills = listProjectSkills(cwd);
  if (skills.length > 0) {
    parts.push(`<project-skills>\n${skills.map((s) => `- ${s}`).join('\n')}\n</project-skills>`);
  }

  parts.push('</project>');
  return { text: parts.join('\n'), ...(docPath ? { docPath } : {}) };
}

/**
 * The cwd-boundary rule every prompt gets — ensures Pi native file tools
 * (write/edit/bash) resolve relative paths against the project root and
 * that the LLM knows where to put generated outputs by convention.
 */
function buildCwdRule(cwd: string | undefined): string {
  if (!cwd) return '';
  return `\n## 项目目录规则（v1.0.24-pi+ U9 — 必读）
- 当前会话的 cwd（项目根）是：\`${cwd}\`
- Pi 原生文件工具（read / write / edit / bash）都基于这个 cwd 工作。**所有相对路径都相对 cwd 解析，cwd 之外的所有写入必须拒绝**。
- **默认写入位置 = 项目根（cwd 本身）**。当用户说"建一个项目 / 写代码 / 在项目里创建文件"时，文件直接落到 cwd 根目录或其子文件夹（例如 \`<cwd>/src/foo.ts\`）。这是项目源代码应该待的地方。
- **\`outputs/\` 子目录仅用于 LLM 自己跑任务产生的运行产物**：例如图像/视频生成结果、扫描报告、运行日志、临时导出的中间数据。当用户明确说"导出 / 生成报告 / 跑一下产出 X"时再用 \`<cwd>/outputs/<name>\`。
- 如果用户指定了具体文件名/路径，直接按用户说的写。
- 回答任何与项目相关的问题（"这个项目做什么"、"当前控制面板的内容"等），**第一步必须先调用 read 工具读项目文件**（AGENTS.md / README.md / 相关源码），不要凭想象回答。
- 明确禁止：用绝对路径写到 cwd 之外。例如要把 foo.txt 写到 \`/Users/.../其他项目/foo.txt\` 而 cwd 是 \`${cwd}\` 时，必须改用相对路径 \`foo.txt\`（落到 cwd 根）。`;
}

/**
 * ⭐⭐ v1.0.34 / plan 081 W2 —— **发回合终态**（两条，顺序固定）。
 *
 * ## 为什么是「两条」
 *
 * | # | 事件 | 为什么 |
 * |---|---|---|
 * | 1 | `status_change{idle}` | **既有**事件类型 ⇒ 前端 `ceo-chat-service.ts` 已有分支 ⇒ **零改动**就能收敛（「运行中」会消失） |
 * | 2 | `session.turn_end` | 给「**为什么结束**」一个可读原因（正常 / 中止 / 结算 / 异常 / 超时）—— 前端、CLI、plan 083 的崩溃采集都要用 |
 *
 * ⚠️ **两条必须一起发或都不发**（不允许「发了 idle 没发 turn_end」）
 *   ⇒ 下面用**串行 + 逐条兜底**：一条抛错不会让另一条发不出去。
 *
 * ⚠️ **幂等**：`endTurn` 对已结束的回合返回 `null` ⇒ 直接不发。
 *
 * @param turn 本回合的账本（**按引用**比对 ⇒ 不会误关掉同会话的另一个回合）
 */
function publishTurnTerminal(turn: TurnRecord, outcome: TurnOutcome): void {
  const info = endTurn(turn, outcome);
  if (!info) return;
  if (info.unpaired > 0) {
    // ⚠️ 不抛错、不补发：终态必须是终态。
    //   只把「有 message_start 没闭合」这件事**记下来**（守卫 + 083 的采集要用）。
    console.warn(
      `[turn-lifecycle] session=${info.sessionKey} turnSeq=${info.turnSeq} ` +
        `outcome=${info.outcome} ⇒ 有 ${info.unpaired} 条 message_start 没有配对的 message_end`,
    );
  }
  let busPublish: typeof import('./ws-bus').busPublish;
  try {
    // ⛔ 延迟 require：ws-bus 在本模块加载期会形成环（与本文件既有做法一致）。
    ({ busPublish } = require('./ws-bus') as typeof import('./ws-bus'));
  } catch (err) {
    console.warn('[turn-lifecycle] ws-bus 不可用，终态未发布:', err);
    return;
  }
  for (const event of buildTurnEndEvents(info)) {
    try {
      busPublish(turn.sessionKey, event);
    } catch (err) {
      console.warn(
        `[turn-lifecycle] 发布 ${event.type} 失败（session=${info.sessionKey}）:`,
        err,
      );
    }
  }
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-43 —— **回合结算护栏**（`promptEmployee` 的外壳）。
 *
 * ## 为什么是「整个 body」而不是只包 `session.prompt()`
 *
 * 真机取证（2026-10-29，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:00:59  [gateway] POST …/prompt            ← 回合 1
 * 10:13:31  [gateway] POST …/prompt            ← 回合 2（排队进来）
 * 10:16:09  [gateway] promptEmployee returned  ← ⭐ 只有 1 次！
 * ```
 *
 * ⇒ **POST 2 次、returned 1 次** ⇒ 第二个请求**至今仍 pending**
 * ⇒ 前端 `await` 永久挂起 ⇒ `finally` 永不执行 ⇒ 本地状态永远「在跑」。
 *
 * ⇒ 根因不是「SDK 不返回」这一件事，而是
 * **`promptEmployee` 内部有若干个可能永不 resolve 的 await**：
 * `session.prompt()` / `session.compact()`（内含 `await this.abort()` ⇒
 * `await waitForIdle()`）/ `getOrCreateEmployeeSession()` / `setModel()` …
 * ⇒ 旧代码把「这个请求一定会结束」押在**每一个** await 上 ⇒ 任何一个卡住
 * ⇒ 整个请求就永久 pending。
 *
 * ## 修法：把「一定会结束」变成**结构保证**
 *
 * 外壳先注册**结算器**（key = `employeeIdToSessionKey(employeeId)`，
 * **在建 session 之前**就注册 ⇒ 连准备阶段卡住也能被结算），
 * 然后把整个内层实现放进 `raceWithSettlement`：
 *
 * ```
 * 正常跑完  → completed → 返回真实结果
 * 被中止    → settleSession('aborted')            → 立刻返回「回合已被中止」
 * 客户端断连 → settleSession('client-disconnected') → 立刻返回「客户端已断开」
 * ```
 *
 * ⇒ **请求必须结算**从「碰运气」变成「有账本、有触发点」。
 */
export async function promptEmployee(
  employeeId: string,
  req: EmployeePromptRequest,
): Promise<EmployeePromptResponse> {
  // ⭐ 提前算 sessionKey：结算器必须在**建 session 之前**就挂上，
  //   否则「准备阶段」卡住时没人能结算它。
  //
  // ⭐⭐ v1.0.33 / fix-53 —— 派工带 `sessionId` ⇒ 结算键 = **任务级 key**。
  //   ⚠️ 它必须与 `getOrCreateEmployeeSession` 建出来的是**同一个字符串**，
  //   否则「点停止」结算的是一个没人认领的 key（请求仍挂着）。
  const sessionKey = employeeSessionKeyOf(employeeId, req.sessionId);
  // ⭐⭐ v1.0.33 / fix-52 —— **provider 引用归一**必须在任何 pin 之前。
  //
  // 真机：`employees.model_provider` 同时存在 wire id（`deepseek`）与条目 id
  // （`api-llm-deepseek-…`）两种形态。后者送进 `resolvePinnedModel` 必然 miss
  // ⇒ 缓存会话静默沿用旧模型（kimi）。这里统一成 wire id，
  // `needsModelRepin` / `resolvePinnedModel` 看到的就是同一个值。
  let effectiveReq = req;
  if (req.modelProvider) {
    const normalized = resolveProviderRef(req.modelProvider);
    if (normalized !== req.modelProvider) {
      console.log(
        `[promptEmployee] provider ref normalized for ${employeeId}: ${req.modelProvider} → ${normalized}`,
      );
      effectiveReq = { ...req, modelProvider: normalized };
    }
  }
  // ⭐⭐ v1.0.34 / plan 081 W2 —— **回合终态必发**（账本开在这里）。
  //
  // ⚠️ 为什么开在**外层**（而不是 plan 081 §2 W1 表格里写的
  //   `promptEmployeeInner` 里 `resetTurnMetrics` 旁边）：
  //   那样的话，「**准备阶段就失败**」（建会话失败 / 凭证失败 / cwd 非法）
  //   这一出口**没有回合账本** ⇒ 收尾时 `endTurn` 找不到记录 ⇒ 不发终态
  //   ⇒ 前端等不到终态 ⇒ G-2（「每个回合结束后前端一定能收到一次终态」）
  //   在**最需要它的那一类失败**上不成立。
  //   ⇒ 开在外层 ⇒ 账本覆盖**全部**出口。
  const turn = beginTurn(sessionKey);
  // ⭐ 结束原因默认「正常」；下面每条出口都会改写它。
  let outcome: TurnOutcome = 'completed';
  try {
    const inner = promptEmployeeInner(employeeId, effectiveReq);
    const raced = await raceWithSettlement(sessionKey, inner);
    if (raced.outcome === 'settled') {
      // 「为什么结束」必须**可读**：用户点停止 / 客户端断连 / 超时
      // ⇒ 三种外部原因映射到三种终态语义（plan 081 §2 W2）。
      outcome =
        raced.settlement.kind === 'timeout' ? 'timeout'
        : raced.settlement.kind === 'client-disconnected' ? 'settled'
        : 'aborted';
      console.warn(
        `[promptEmployee] turn settled early for ${employeeId}: ` +
          `${raced.settlement.kind} — ${raced.settlement.message}`,
      );
      return {
        success: false,
        sessionKey,
        employeeId,
        error: raced.settlement.message,
        aborted: true,
      };
    }
    // ⚠️ 内层把 provider 报错翻成了 `{success:false}`（不是抛异常）
    //   ⇒ 这条出口必须显式改写成 'error'，否则终态会说「正常结束」。
    if (raced.value?.success === false) outcome = 'error';
    return raced.value;
  } catch (err) {
    outcome = 'error';
    throw err;
  } finally {
    // ⭐ 三条出口（正常 / 结算 / 抛错）**都**走到这里 ⇒ 终态必发。
    publishTurnTerminal(turn, outcome);
    // ⭐ v1.0.38 / plan 168 W2/W3 —— **运行结束产物卫生**（先归档、后清理）。
    //   派工回合也走 `promptEmployee` ⇒ 天然覆盖「员工干完活」这条路径。
    runTurnHygiene(effectiveReq.cwd, turn.startedAt);
    // ⭐⭐ v1.0.38 —— 整理轮收口：用户自己发的那一轮如果回合结束还没提交提案，
    //   运行必须如实记 failed（否则永远卡在 running，挡住下一次整理）。
    //   只处理被 prepare 标记过的会话（定时派工有自己的收口，不走这里）。
    try {
      settleTidyRunsOnTurnEnd(sessionKey);
    } catch (err) {
      console.warn('[space-tidy] 回合结束收口失败（不影响回合）：', err);
    }
  }
}

/**
 * 回合结束时的产物卫生（plan 168 D13 / D14）。
 *
 * - `since` = 回合开始时刻 ⇒ **只删本轮新建的中间产物**，历史 `raw` 不动。
 * - ⭐ v1.0.39 / plan 184 D2：归档目标锚改为 `getClawdaoArchiveRoot()`
 *   （`<clawdaoHome>/.archive`）—— **不再**用空间根。空间根现在是
 *   `<clawdaoHome>/workspace`（只放知识），产物副本写进去会把它重新堆满。
 *   它是纯路径函数（不读库）⇒ 不存在「空间根读不到 ⇒ 本轮不归档」这条旧分支。
 * - **绝不抛**：归档失败都只记日志。
 */
function runTurnHygiene(cwd: string | undefined, since: number): void {
  const root = (cwd ?? '').trim();
  if (!root) return;
  try {
    const result = runWorkspaceHygiene({ root, since, archiveRoot: getClawdaoArchiveRoot() });
    if (
      result.cleanedFiles.length > 0 ||
      result.cleanedDirs.length > 0 ||
      result.archivedFiles > 0 ||
      result.errors.length > 0
    ) {
      console.log(`[workspace-hygiene] 回合结束 ${formatHygieneSummary(root, result)}`);
    }
    for (const e of result.errors) {
      console.warn('[workspace-hygiene] 回合结束卫生有吞掉的错误：', e);
    }
  } catch (err) {
    console.warn('[workspace-hygiene] 回合结束卫生失败（不影响回合）：', err);
  }
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 171 D3 —— **本回合的失败判定 + 超窗兜底**。
 *
 * ## 它做什么
 *
 * 1. 判定本回合是不是失败（**优先读回合内事件流** —— SDK 的自愈会写
 *    `context_edit {replacement:null}` 把被截断的 assistant 整个移出
 *    `session.messages` ⇒ 只读 messages 会漏判）；
 * 2. 若是**已确认的上下文超窗** ⇒ **确定性裁剪**（不调 LLM）+ **只重试一次**；
 * 3. 重试之后**再判一次** ⇒ 救回来了就当成功，仍失败就如实上报。
 *
 * ## 为什么必须自己做兜底（plan 171 §2 D3）
 *
 * SDK 的超窗恢复是「**LLM 压缩** + 重试」，而压缩请求**要把整段历史发给模型**
 * ⇒ 本地模型「真实窗口 < 声明窗口」时**压缩请求本身也 400** ⇒ 兜底链断在
 * 第一环 ⇒ 仍然**永久卡死**（170 §3）。
 *
 * ## ⚠️ 三条硬约束（守卫钉住，见 `__tests__/context-overflow-retry.test.ts`）
 *
 * ① 只对「已确认超窗」重试（非超窗**一次都不重试**）；
 * ② **只重试一次**（用计数钉住，不靠时间）；
 * ③ 重试前必须真的缩短了请求（缩短量为 0 就别重试）。
 */
async function resolveTurnFailureWithOverflowRetry(params: {
  entry: SessionEntry;
  collectedEvents: AgentEvent[];
  contextWindow?: number;
}): Promise<AssistantFailure | null> {
  const { entry, collectedEvents, contextWindow } = params;

  const detect = (events: AgentEvent[]): AssistantFailure | null =>
    extractAssistantFailureFromEvents(events, contextWindow) ??
    extractAssistantFailure(entry.session.messages, contextWindow);

  let failure = detect(collectedEvents);
  if (!failure) return null;

  const assistantsBefore = countAssistantMessages(entry.session.agent.state.messages);
  const eventsBeforeRetry = collectedEvents.length;

  const outcome = await runOverflowRetryOnce({
    failureText: failure.message,
    messages: entry.session.agent.state.messages,
    contextWindow,
    attempt: async (trimmed) => {
      // ⚠️ 动的是**上游内部**（`agent.state.messages`）⇒ plan 171 R6：
      //   只在「已确认超窗」时走这一条；任何异常都由 `runOverflowRetryOnce`
      //   吞掉并如实上报（宁可失败也不要让会话更坏）。
      entry.session.agent.state.messages = trimmed as never;
      await entry.session.agent.continue();
    },
  });

  if (!outcome.retried) {
    // ① 不是超窗 / ② 不知道窗口 / ③ 裁不动 ⇒ **一次都不重试**。
    return failure;
  }

  logger.warn(
    {
      sessionKey: entry.key,
      reason: outcome.reason,
      beforeTokens: outcome.plan?.beforeTokens,
      afterTokens: outcome.plan?.afterTokens,
      dropped: outcome.plan?.dropped,
      contextWindow,
    },
    '[promptEmployee] context-overflow retry (deterministic trim + one retry)',
  );

  // 重试之后再判一次 —— 只看**重试之后**的新事件（旧事件里的失败消息
  // 已经被救回来了，不该再拿来判失败）。
  const producedAssistant =
    countAssistantMessages(entry.session.agent.state.messages) > assistantsBefore;
  const retryFailure =
    extractAssistantFailureFromEvents(collectedEvents.slice(eventsBeforeRetry), contextWindow) ??
    extractAssistantFailure(entry.session.agent.state.messages, contextWindow);

  if (producedAssistant && !retryFailure) return null; // ✅ 救回来了
  if (retryFailure) return retryFailure; // ❌ 重试仍失败 ⇒ 如实上报
  // 没报错但也没产出 ⇒ **保守**按失败上报（宁可失败也不谎报成功）。
  return {
    ...failure,
    message: `${failure.message}（已自动裁剪上下文并重试一次，但没有产出回复）`,
  };
}

/** 数一数消息列表里有几条 assistant 消息（用来判「重试有没有真的跑」）。 */
function countAssistantMessages(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  let n = 0;
  for (const m of messages) {
    if ((m as { role?: string } | undefined)?.role === 'assistant') n++;
  }
  return n;
}

/** Forward a prompt to an Employee session. Blocks until turn completes. */
async function promptEmployeeInner(
  employeeId: string,
  req: EmployeePromptRequest,
): Promise<EmployeePromptResponse> {
  try {
    // v1.0.10 round 7 — see promptCeo.
    await getMcpReady();
    // v1.0.25-pi Stage 2 — see promptCeo.
    const safeCwd = validateCwd(req.cwd);
    // Plan 037-B — forward the entry's protocol/endpoint as the fallback
    // so resolvePinnedModel can override (path 1) or synthesize (path 2).
    const modelFallback: PinnedModelFallback | undefined =
      req.modelApi || req.modelBaseUrl
        ? { api: req.modelApi, baseUrl: req.modelBaseUrl }
        : undefined;
    // ⚠️ plan 065 Δ282：**在建 session 之前**下发本轮凭证。
    //   顺序是承重的：session 首次创建时就会用 runtime 解析 auth，
    //   放在 `getOrCreateEmployeeSession` 之后 ⇒ 首轮仍无凭证。
    //   失败不阻断本轮（凭证只影响「能不能调网关」），
    //   但必须打日志 —— 静默失败的表现是「员工不干活」。
    // ⚠️ plan 065 Δ282：**在建 session 之前**下发本轮凭证。
    //   顺序是承重的：session 首次创建时就会用 runtime 解析 auth，
    //   放在 `getOrCreateEmployeeSession` 之后 ⇒ 首轮仍无凭证。
    //   失败不阻断本轮（凭证只影响「能不能调网关」），
    //   但必须打日志 —— 静默失败的表现是「员工不干活」。
    try {
      // ⚠️ 2026-10-11：把**本轮请求的 provider** 一起传下去。
      //   闸门语义已从「部署期 env 默认关」翻转为「跟随请求」（理由见
      //   `pi-gateway-employee-credential.ts` 文件头），而判据的第一顺位
      //   是 `req.modelProvider` —— 它回答的是「这一轮到底走不走网关」，
      //   那是唯一与「用户有没有开开关」同源的事实。
      const outcome = await applyGatewayCredential(
        asCredentialSink(await getOrInitModelRuntime()),
        req.apiKey,
        req.modelProvider,
      );
      if (outcome === 'applied') {
        console.log(`[promptEmployee] Gateway credential applied for ${employeeId}`);
      } else if (outcome === 'skipped') {
        console.log(
          `[promptEmployee] Provider ${req.modelProvider ?? '-'} is not the official gateway `
          + `for ${employeeId} — gateway credential untouched`,
        );
      } else if (outcome === 'cleared') {
        console.warn(
          `[promptEmployee] No gateway token this turn for ${employeeId} — `
          + 'cleared the previous one so a stale token is never used',
        );
      }
    } catch (err) {
      console.error(`[promptEmployee] Gateway credential apply failed for ${employeeId}:`, err);
    }
    const entry = await getOrCreateEmployeeSession(
      employeeId,
      req.tools,
      safeCwd,
      req.modelProvider,    // Bug 004-006: pin the model the FE chose
      req.modelName,
      modelFallback,
      // v1.0.30 — pass the FE-built system prompt so the fingerprint
      // catches content changes and recreates the cached session. SDK
      // pins session.systemPrompt at creation with no setter.
      req.systemPrompt,
      // ⭐ v1.0.33 / fix-53 —— 任务级会话（派工一单一会话；聊天不传）。
      req.sessionId,
    );
    console.log(`[promptEmployee] Session ready for ${employeeId}, has systemPrompt: ${!!req.systemPrompt}, has tools: ${!!req.tools && req.tools.length > 0}, tools count: ${req.tools?.length ?? 0}, modelPin=${req.modelProvider ?? '-'}/${req.modelName ?? '-'}, resolvedModel=${entry.session.model?.id ?? 'NONE'}`);
    // ⭐ v1.0.32 / plan 071 —— 本回合的派工状态重置（「先派工闸」按回合计数）。
    resetDispatchState(entry.key);
    // ⭐ A7 度量同样按回合计数。
    resetTurnMetrics(entry.key);
    // ⭐⭐ v1.0.39 / plan 190 ④ —— **耗时台账按回合计数**（归因必须只讲「这一单」）。
    //
    // ⚠️ 为什么在这里清：扩展侧按 **SDK sessionId** 记账（`ctx.sessionManager.getSessionId()`）
    //   ⇒ 与这里用的 `entry.sessionId` **同源**（fix-27 的 key 对齐契约）。
    clearToolTiming(entry.sessionId);

    // P1 fix — defensive per-prompt model repin. getOrCreateEmployeeSession
    // re-pins when the session is created or its fingerprint changes, but a
    // long-lived cached session can silently drift from the renderer's pin
    // (observed: gateway log pins minimax-cn/MiniMax-M3 while the session's
    // JSONL / model_change still says deepseek/deepseek-v4-flash, so image
    // reads wrongly report "model does not support images"). Re-converge the
    // session model with the pin every prompt; failure is non-fatal because a
    // still-valid prior model is preferable to failing the whole turn.
    //
    // v1.0.31 (plan 064) — fail loud, not silent. On re-pin failure we
    // capture the drift detail so the prompt-side warning block (below,
    // before `enhancedPrompt` is assembled) tells the LLM the gap is an
    // agent-server env issue, NOT a model capability limit. Without this,
    // the LLM sees "[图片: name]" placeholders + `read` tool stripped
    // images and faithfully reports "I can't see the image" — exactly
    // the 2026-09-20 user-reported symptom.
    let capabilityDrift: CapabilityDrift | null = null;
    if (req.modelProvider && req.modelName &&
        needsModelRepin(entry.session.model, req.modelProvider, req.modelName, modelFallback)) {
      try {
        const pinned = await resolvePinnedModel(req.modelProvider, req.modelName, modelFallback);
        await entry.session.setModel(pinned);
        console.log(`[promptEmployee] Pre-prompt re-pinned ${employeeId} to ${req.modelProvider}/${req.modelName}`);
      } catch (err) {
        // ⭐⭐ fix-52 —— 派工路：**失败要响**。
        //   不再静默沿用旧模型（真机症状：设置 DeepSeek，实际仍请求 kimi，
        //   用户完全无感）。抛出去由外层转成 success:false + 回报原因。
        if (req.strictModelPin) {
          console.error(
            `[promptEmployee] strict model pin failed for ${employeeId}: ` +
              `pin=${req.modelProvider}/${req.modelName} · ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
          throw err;
        }
        const current = entry.session.model as
          | { provider?: string; id?: string; baseUrl?: string }
          | undefined;
        capabilityDrift = {
          pinProvider: req.modelProvider,
          pinName: req.modelName,
          currentProvider: current?.provider,
          currentId: current?.id,
          currentBaseUrl: current?.baseUrl,
        };
        console.error(
          `[promptEmployee] Capability drift detected for ${employeeId}: ` +
          `pin=${req.modelProvider}/${req.modelName}, ` +
          `current=${current?.provider ?? '?'}/${current?.id ?? '?'}, ` +
          `baseUrl=${current?.baseUrl ?? '?'}. ` +
          `LLM will receive a system-warning block telling it this is an agent-server ENV issue, ` +
          `NOT a model capability limit. Original error: `,
          err,
        );
      }
    }

    // v1.0.27-pi follow-up — apply per-turn runtime prefs on the
    // cached Pi session (Pi-native APIs only, no custom runtime):
    //   1. thinkingLevel → session.setThinkingLevel()
    //   2. capabilityIds / allowBrowser → session.setActiveToolsByName()
    if (req.thinkingLevel) {
      try {
        entry.session.setThinkingLevel(req.thinkingLevel);
      } catch (err) {
        console.warn(`[promptEmployee] setThinkingLevel(${req.thinkingLevel}) failed for ${employeeId}:`, err);
      }
    }
    try {
      const allToolNames = entry.session.getAllTools().map((t) => t.name);
      // ⭐⭐ v1.0.38 —— 整理轮只读工具面：显式 `tidyMode` **或** 会话被 prepare 标记过。
      //   后者是手动路径（用户自己点发送）的唯一收口手段 —— request 里没有 tidyMode 可传。
      const tidyMode = req.tidyMode === true || isTidySessionPrepared(entry.key);
      // ⭐⭐⭐ v1.0.38（真机 2026-12-08）—— 这里**不需要**再记「这一轮发出去了」：
      //   新一轮能不能顶掉上一轮，判据是 `hasActivePrompt(entry.key)`（本文件登记的
      //   在飞回合表，见 `commands/space-tidy-session.ts` 的 `supersedeStaleTidyRun`），
      //   不再依赖进程内记忆 ⇒ 应用重启 / 旧版本留下的孤儿 running 也能被顶掉。
      const activeNames = computeActiveToolNames({
        capabilityIds: req.capabilityIds,
        allowBrowser: req.allowBrowser,
        allowComputerUse: req.allowComputerUse,
        allToolNames,
        issueMode: req.issueMode === true,
        tidyMode,
      });
      // plan 039 — capture the active set so the renderer
      // endpoint can report it without re-deriving from
      // capabilityIds (which it doesn't have at request time).
      entry.activeToolNames = activeNames;
      if (activeNames.length !== allToolNames.length) {
        entry.session.setActiveToolsByName(activeNames);
        console.log(
          `[promptEmployee] Tool gating for ${employeeId}: ${allToolNames.length} registered → ${activeNames.length} active ` +
            `(capabilityIds=${req.capabilityIds?.length ?? 0}, allowBrowser=${req.allowBrowser ?? true}, tidyMode=${tidyMode})\n` +
            `  registered=[${allToolNames.join(', ')}]\n` +
            `  active=[${activeNames.join(', ')}]`,
        );
      }
    } catch (err) {
      console.warn(`[promptEmployee] Tool gating failed for ${employeeId} (non-fatal):`, err);
    }
    if (req.systemPrompt) {
      console.log(`[promptEmployee] systemPrompt length: ${req.systemPrompt.length}, first 100 chars: ${req.systemPrompt.slice(0, 100)}`);
    }

    // v1.0.25-pi — system prompt now lives in the Pi SDK session (passed
    // via resourceLoaderOptions.systemPrompt at createSession time, see
    // Stage 1.1). Per-turn prompt only carries workspace + project context
    // (which IS per-turn / cwd-bound) + the actual user message. Stops
    // wasting prompt-cache slots on duplicated system rules each turn and
    // — critically — removes the trigger that made the LLM emit DSML
    // `<|DSML|invoke...>` text instead of structured tool_calls.
    //
    // DSML_FALLBACK — when set, restore the pre-Stage-1 `[系统指令]`
    // prepend so role instructions still reach the model via the user
    // message (mirrors the pre-Stage-1 path). One-release safety net.
    let enhancedPrompt = req.prompt;
    // v1.0.31 (plan 064) — inject a capability-drift system-warning when
    // the pre-prompt re-pin above failed. Goes BEFORE every other prepend
    // (systemPrompt / override / workspace / project) so the LLM sees it
    // as the highest-priority context for this turn — overriding any
    // role instruction that would otherwise say "trust read tool result".
    // Renderer-side UI for this is intentionally NOT added here (that
    // lives in plan 061 / v1.0.32 observability); this block is the
    // minimum viable fix for "LLM silently claims model can't see image
    // when the real cause is agent-server env drift".
    if (capabilityDrift) {
      // v1.0.31 (plan 064) — pure-function warning, unit-tested in
      // __tests__/capability-warning.test.ts. Goes BEFORE every other
      // prepend (systemPrompt / override / workspace / project) so the
      // LLM sees it as the highest-priority context for this turn.
      enhancedPrompt = buildCapabilityDriftWarning(capabilityDrift) + enhancedPrompt;
    }
    // ⭐ 2026-12（批注 #3 / #4）—— 本轮带了图，但**会话模型自己声明**不吃
    //   `image` ⇒ 平台会把图片换成占位文字。必须**说出来**（不再静默），
    //   并把**正确的升级顺序**写进 prompt：先换能读图的模型（主路径）→
    //   再用需密钥的视觉技能直调（兜底）→ 最后才考虑本地脚本。
    //
    //   ⚠️ 与上面的 drift 块语义不同：drift = “环境错了，信号不可信”（re-pin 失败）；
    //   本块 = “能力事实：当前模型不吃图”。两者同时命中时**本块在上**
    //   （它是模型立刻要处理的事实），drift 块紧随其后说明根因。
    //   ⚠️ 判据与 SDK 的 `downgradeUnsupportedImages`（`input.includes('image')`）
    //   同一口径（见 `capability-warning.isImageInputDropped`），只是提前说出来。
    const sessionInputModalities = (entry.session.model as { input?: readonly string[] } | undefined)?.input;
    const droppedImageCount = req.images?.length ?? 0;
    // ⭐⭐ v1.0.39（用户批注 #2 / #4）—— 本会话的模型**能不能读图**。
    //   它同时是：① 要不要发 mismatch warning 的判据；
    //            ② 按需层要不要下发「兜底视觉技能」的判据。
    //   两处读**同一个值** ⇒ 不可能「提示词说能读图、技能清单却在推兜底脚本」。
    const sessionReadsImages = modelReadsImages(sessionInputModalities);
    // ⭐⭐⭐ v1.0.39 / plan 189 —— 先确认「图片处理引擎」本身能不能用。
    //   真机事故（2026-12）：安装包缺引擎的 wasm ⇒ SDK 把图片静默换成
    //   「could not be resized below the inline image size limit」⇒ 模型以为图太大 /
    //   自己不支持图片 ⇒ 缩图、切块、派工白跑一圈。这与下面的「模型声明不吃图」
    //   是**两件独立的事**：引擎坏了，模型声明得再对也没用。
    //   引擎不可用 ⇒ 必须把真相说出来（安装包缺陷），并明确禁止绕路。
    if (droppedImageCount > 0) {
      const engineStatus = await ensureImageEngineChecked();
      if (engineStatus !== 'ok') {
        console.error(
          `[promptEmployee] 图片处理引擎不可用（status=${engineStatus}）：${employeeId} 本轮附了 ${droppedImageCount} 张图，` +
            `这些图片会在进模型之前被丢弃。这是安装包缺陷（缺少图片引擎组件），不是模型能力问题。`,
        );
        enhancedPrompt = buildImageEngineUnavailableWarning(droppedImageCount) + enhancedPrompt;
      }
    }
    if (isImageInputDropped(sessionInputModalities, droppedImageCount)) {
      const mismatch = {
        provider: (entry.session.model as { provider?: string } | undefined)?.provider,
        modelId: (entry.session.model as { id?: string } | undefined)?.id,
        imageCount: droppedImageCount,
        inputModalities: sessionInputModalities,
        // 兜底第一名的**目标**：本机已配密钥且声明能读图的模型（读不到就是 []）。
        visionModels: readConfiguredVisionModels(),
      };
      console.warn(
        `[promptEmployee] 图片会被 SDK 丢弃：${employeeId} 本轮附了 ${droppedImageCount} 张图，` +
          `而会话模型 ${mismatch.provider ?? '?'}/${mismatch.modelId ?? '?'} 声明 input=[${(sessionInputModalities ?? []).join(', ')}]` +
          `（不含 image）⇒ prompt 里已注入兜底顺序（直调已配置密钥的视觉模型 → 换模型 → 最后才装本地脚本）；` +
          `可选视觉模型=[${mismatch.visionModels.map((m) => `${m.provider}/${m.id}`).join(', ') || '无'}]`,
      );
      enhancedPrompt = buildImageInputMismatchWarning(mismatch) + enhancedPrompt;
    }
    if (DSML_FALLBACK && req.systemPrompt) {
      enhancedPrompt = `[系统指令]\n${req.systemPrompt}\n\n---\n\n${enhancedPrompt}`;
    }

    // ⭐⭐ v1.0.38 / plan 166 W1-8 —— **空间段注入（装配点 ②：逐轮层）**。
    //
    //   ⚠️ 为什么必须在 fallback 形态下单独补：`createSession` 里
    //   `...(DSML_FALLBACK ? {} : { systemPrompt: effSystemPrompt })` ⇒
    //   fallback 时 SDK **拿不到** systemPrompt ⇒ 稳定层那段**根本到不了模型**
    //   ⇒ 只改装配点 ① 的话，空间段在 fallback 形态下**整段消失**（plan §1.8 ②）。
    //
    //   非 fallback 形态**不**在这里注入（稳定层已经带；每轮再带一遍是白烧缓存）。
    if (DSML_FALLBACK) {
      const spaceSection = resolveSpaceSection(req.cwd);
      if (spaceSection) {
        enhancedPrompt = `[系统指令 · 空间]\n${spaceSection}\n\n---\n\n${enhancedPrompt}`;
      }
    }

    // U7: systemPromptOverride is per-turn delegation chain — must stay
    // prepended to user message (it's not part of the stable role prompt).
    if (req.systemPromptOverride) {
      enhancedPrompt = `${req.systemPromptOverride}\n\n${enhancedPrompt}`;
    }

    // Workspace context (MEMORY.md, SOUL.md, USER.md) is per-employee, not
    // per-system-role, so it goes here (Stage 1.1 — only cwd/role rules
    // move to SDK prompt).
    const workspaceContext = loadEmployeeWorkspaceContext(employeeId);
    if (workspaceContext) {
      enhancedPrompt = `${workspaceContext}\n\n${enhancedPrompt}`;
    }

    // v1.0.24-pi+ U9 — project-level context (AGENTS.md / README / skills)
    // and the cwd-boundary rule ARE cwd-bound, so they stay per-turn even
    // after the system-prompt wiring lands. Resource loader's context files
    // could subsume AGENTS.md/README later (Stage 1.1 follow-up), but the
    // cwd rule must stay here because the SDK's session cwd is fixed at
    // createSession time and we recreate when cwd changes (1.3).
    // ⭐⭐ v1.0.35 / plan 129 —— 项目上下文**会话级去重**：
    //   同一会话里同一份 8 KB 文档被重发 N 次（实测占 user 文本 57.9%）
    //   ⇒ 首轮全量，之后只带指针；cwd 变了 / 压缩过了 ⇒ 全量重灌。
    //   ⭐ cwd 边界规则**每轮都带**（含安全约束，不许指针化）。
    const loadedProject = loadProjectContext(req.cwd);
    const cwdRule = buildCwdRule(req.cwd);
    const projectDecision = decideProjectContextInjection({
      cwd: req.cwd,
      state: entry.projectContext,
      full: loadedProject?.text ?? null,
      ...(loadedProject?.docPath ? { fullDocPath: loadedProject.docPath } : {}),
    });
    entry.projectContext = projectDecision.nextState;
    const projectBlock = [projectDecision.block, cwdRule].filter(Boolean).join('\n\n');
    if (projectBlock) {
      enhancedPrompt = `${projectBlock}\n\n${enhancedPrompt}`;
    }

    // Selected capabilities ("能力" dropdown) — inject the chosen skills'
    // SKILL.md paths so selection actually reaches the LLM. Previously
    // capabilityIds only fed tool-gating, which is a no-op for the 200+
    // non-tool skills: users picked skills and the model never saw them
    // (the "选了但用不上" bug). Appended AFTER the user message so the
    // instruction sits closest to the generation point.
    if (req.capabilityIds && req.capabilityIds.length > 0) {
      const { resolved, missing } = resolveSkillFilePaths(
        req.capabilityIds,
        loadAdditionalSkillPaths(),
        safeCwd,
      );
      const block = buildSelectedSkillsBlock(resolved);
      if (block) enhancedPrompt = `${enhancedPrompt}${block}`;
      // MCP server ids are expected to have no SKILL.md — they gate
      // tools instead. Anything else missing is a real broken link and
      // must be loud in the logs.
      for (const id of missing) {
        const looksLikeMcp = entry.session
          .getAllTools()
          .some((t) => t.name.startsWith(`mcp__${id}__`));
        if (!looksLikeMcp) {
          console.warn(
            `[promptEmployee] Selected capability "${id}" has no SKILL.md on disk ` +
              `(roots: ${loadAdditionalSkillPaths().join(', ')}) — selection will have no effect`,
          );
        }
      }
    }

    // ⭐ v1.0.32 / plan 071 —— **按需层**：本轮意图命中的技能（完整描述 + 路径）。
    //
    //   恒定层只有技能**名字**（省 token）⇒ 模型需要「这个技能是干什么的」，
    //   就靠这一段补上；命中不到也能用 `load_skill` 按名字取全文（兜底）。
    //
    //   放在**每轮 prompt 尾部** ⇒ 不破前缀缓存（与 075 的按需指令同位置、同道理）。
    //
    // ⭐⭐ v1.0.33 / fix-41 —— **这里是按需层的唯一注入点**。
    //   FE 侧原本也有一份（`buildSkillDetailForIntent`）⇒ 两份镜像实现、
    //   两套漂移的算法 ⇒ 已删除 FE 那份（前端那份实现在 `packages/web`）。
    //   ⇒ 收益：**所有** prompt 路径（CEO / 员工 / CLI / 定时任务）都拿到按需层，
    //   而不再只有「记得调的那个前端路径」才有。
    {
      const catalog: SkillLike[] = skillCatalogRef.skills.map((s) => ({
        name: s.name,
        description: s.description,
        filePath: s.filePath,
        baseDir: s.baseDir,
        tags: s.tags,
        category: s.category,
      }));
      const matched = selectRelevantSkills(req.prompt ?? '', catalog, {
        // ⭐ 用户禁用清单由前端下发（偏好状态归前端，机制归这里）。
        excludeIds: req.disabledSkillIds,
      });
      // ⭐ 块的标题/格式来自 `shared/skill-detail-block` ⇒ web 读侧剥离器
      //   引用的是**同一个常量** ⇒ 不可能一边改一边漏。
      //
      // ⭐ 2026-12（批注 #2 / #3 / #4）—— 「能当主路径的图形能力」与「需外部
      //   脚本+密钥的图形技能」必须区分开：后者（image-understanding /
      //   image-understander）只能在**模型读不了图**时当兜底。
      //
      //   ⭐⭐ v1.0.39 —— 上一轮只给它们追加了一句「兜底专用」注记，但那不够：
      //   模型声明能读图时，清单里**仍然摆着一个叫 `image-understanding` 的技能**
      //   ⇒ 模型把「模型能力标签」当成「必须跑一遍的技能」（用户批注 #2）。
      //   ⇒ 现在**能读图就不下发**这类兜底技能（`shouldInjectSkill`），
      //   读不了图时照旧下发（用户明令不许删真能用的兜底手段）。
      const injectable = matched.filter((m) =>
        shouldInjectSkill(m.name, { modelReadsImages: sessionReadsImages }),
      );
      const block = buildSkillDetailBlock(
        injectable.map((m) => ({
          id: m.name,
          description: withFallbackOnlyNote(m.name, (m.description ?? '').trim()) ?? '',
          path: m.filePath,
        })),
      );
      if (block) enhancedPrompt = `${enhancedPrompt}\n\n${block}`;
      if (matched.length > 0) {
        const skipped = matched.length - injectable.length;
        console.log(
          `[promptEmployee] on-demand skills: ${injectable.map((m) => m.name).join(', ') || '(none)'}` +
            (skipped > 0
              ? `（跳过 ${skipped} 个兜底视觉技能：会话模型已声明能读图 input=[${(sessionInputModalities ?? []).join(', ')}]）`
              : ''),
        );
      }
    }

    console.log(`[promptEmployee] enhancedPrompt length: ${enhancedPrompt.length}, sending to SDK...`);
    console.log(`[promptEmployee] SDK session state: hasModel=${!!entry.session.model}, modelId=${entry.session.model?.id ?? 'N/A'}, messagesCount=${entry.session.state?.messages?.length ?? 'N/A'}, streamingBehavior=${req.streamingBehavior ?? '-'}`);

    // Collect events during prompt for the SSE bus + tool trace.
    // Reply text is read directly from session.messages (Stage 1.4) so
    // we no longer depend on event ordering to recover the final answer.
    const collectedEvents: AgentEvent[] = [];
    const collectEvent = (event: AgentEvent) => {
      collectedEvents.push(event);
    };
    entry.subscribers.add(collectEvent);
    // ponytail: register the abort so the FE 停止 button can kill the
    // actual session. See registerActivePrompt for context.
    //
    // v1.0.27-pi bug 022 follow-up — also kill the running bash
    // subprocess (if any). The SDK's `session.abort()` only
    // signals the LLM call; long-running tool calls (e.g. a
    // 30-second bash) continue until they return naturally,
    // because the abort signal isn't propagated to the
    // subprocess. The SDK exposes `session.abortBash()` for this —
    // we call it BEFORE `session.abort()` so the bash subprocess
    // is killed first, then the LLM is signalled to stop, and
    // `waitForIdle()` returns shortly after (no LLM continuation
    // because the tool result is `cancelled`).
    //
    // Without this, the user's "立即发送" / 停止 clicks during
    // a bash tool call have no visible effect — the bash
    // finishes, the LLM continues with more text, and the user
    // sees the original command "still executing" even though
    // they asked to interrupt.
    registerActivePrompt(entry.key, async () => {
      // Kill the bash subprocess first, if any. The SDK's
      // bash tool respects the abort signal and tears down
      // the whole process tree (see core/tools/bash.js).
      if (entry.session.isBashRunning) {
        try {
          entry.session.abortBash();
        } catch (e) {
          console.warn('[pi-runtime] abortBash threw for', entry.key, e);
        }
      }
      // Then signal the LLM loop to stop. await waitForIdle()
      // resolves once `_isAgentRunActive` flips to false in
      // the finally block of `_runAgentPrompt`.
      return entry.session.abort();
    });
    // Approval gate context — the approval-gate extension reads this at
    // tool_call time to decide whether bash/write/edit need a renderer
    // round-trip.
    //
    // ⭐⭐⭐ v1.0.33 — 这里**不再**是「本回合的唯一真相」：
    //   1. `resolveAlwaysApprove` 让**渲染层的实时覆盖值**优先于请求里
    //      带的值 ⇒ 用户在回合进行中点开「始终授权」🔓 ⇒ **本回合立刻生效**
    //      （用户实测症状：按钮是亮的，CEO 却仍被审批门拦 3 次 → 熔断 →
    //        CEO 回话「请开启始终授权」）。
    //   2. 默认仍是 false（gate ON）；渲染层只在用户开了开关时才发 true。
    setApprovalContext({
      sessionKey: entry.key,
      alwaysApprove: resolveAlwaysApprove(entry.key, req.alwaysApprove),
    });
    // ⭐ fix-26：新回合 ⇒ 「连续授权超时」计数清零（用户回来了，给他一次机会）。
    resetApprovalTimeoutStreak(entry.key);
    // ⭐⭐ fix-26：新回合 ⇒ **重置回合预算**（步数/时长）。
    //
    // ⚠️ 为什么必须在这里、而不是扩展的 `agent_start` 里：
    // SDK 的 `agent_start` **压缩后的 `agent.continue()` 也会发** ⇒ 在那里
    // 重置 ⇒ **每压缩一次预算就归零一次** ⇒ 60 步的上限在第 108 步才触发
    // （2026-10-24 实测）。⇒ 只有「用户新的一轮」才重置，而只有侧写知道这件事。
    //
    // ⭐⭐ v1.0.33 / fix-27 —— key 的**选择权在扩展侧**（`beginUserTurnBudget`）。
    // 侧写只交出 session 的身份（key + sessionId）⇒ 不可能再挑错 key。
    //
    // ⚠️ 之前这里传的是 `entry.key`（ClawDao 的 sessionKey），而扩展内部用
    //   `ctx.sessionManager.getSessionId()`（SDK 的 UUID）⇒ 两个不同的 Map 条目
    //   ⇒ **重置完全无效** ⇒ 「回合级预算」退化成「会话级永久配额」
    //   ⇒ 跑满 200 步后该会话被永久锁死（详见 fix-27 plan）。
    // ⭐⭐ plan 189 —— 派工 / issue 是**无人值守**回合：没有人盯着，同一个
    //   失败命令每多跑一次就是白烧一次全量上下文的 LLM 调用（真机：同一
    //   python heredoc 重复 14 次）。⇒ 这两类回合把空转判据的「确认窗口」
    //   收紧（默认 10 步 vs 交互式 50 步）；判据本身不变（仍是空转，不是步数）。
    //   判定源：任务级会话 id（fix-53：派工一单一会话）/ issue 模式（plan 099）。
    beginUserTurnBudget(entry, Date.now(), {
      unattended: req.sessionId != null || req.issueMode === true,
    });
    // ⭐ v1.0.33 / fix-27 W5 —— 新回合 ⇒ 清掉上一回合的「空转」记录
    // （否则下一次失败会被误标成「空转收尾」）。
    clearTurnSpinStop(entry.sessionId);
    // ── 自动压缩（v1.0.33 重写）────────────────────────────────────
    //
    // 触发条件用 **provider 权威口径**（上一次响应的 `usage.totalTokens`），
    // 不再用 `chars/4` 的文件估算 —— 实测后者低估 ~27%（provider 报
    // 124,026 tokens，我们估 90,612），而且完全没算 system prompt
    // （CEO 的 system prompt 58K 字符 ≈ 1.5 万 token，根本不在 JSONL 里）。
    // 口径偏低 ⇒ 判定「还没到阈值」⇒ 不压缩 ⇒ provider 没有生成空间 ⇒
    // 静默空回复（用户实测「29 步后莫名停止」）。
    //
    // 执行交给 **Pi SDK 的 `session.compact()`**：LLM 生成摘要 + 安全切点 +
    // 保留最近 2 万 token。老实现自己写折叠标记（占位摘要 + 只保留最后
    // 一行），既丢信息又毁掉 SDK 刚整理好的上下文（用户实测「压缩后 token
    // 从 0 开始」）。详见 auto-compact.ts 的文件头。
    {
      const ctxWindow = entry.session.model?.contextWindow as number | undefined;
      if (ctxWindow && ctxWindow > 0) {
        try {
          const { shouldAutoCompactTokens } = await import('./auto-compact');
          const usage = readContextUsageSafe(entry.session);
          // 权威口径：优先 provider 报的上下文占用；没有则退回文件估算。
          let contextTokens = typeof usage?.tokens === 'number' ? usage.tokens : 0;
          if (contextTokens <= 0) {
            const { readTokenCount } = await import('./token-count');
            const file = getSessionFile(entry.key);
            contextTokens = readTokenCount(file)?.tokens ?? 0;
          }
          // ⭐ v1.0.33 / fix-26：触发阈值 0.8 → **0.6**。
          //
          // 2026-10-24 实测：上下文长期贴在 87%（111k / 128k）⇒ 每隔 ~5 分钟
          // 就要压一次 ⇒ 而每次压缩的**摘要请求本身**也是一次 ~100k 的 LLM 调用
          // ⇒ 压缩越晚，单次压缩越贵、频率也越高。
          //
          // 目标线（`COMPACT_TARGET_RATIO`）降到 0.4 之后，触发线必须同步下调，
          // 否则每次都先冲到 0.8 才压 ⇒ 压完又被我们自己判定为超标 ⇒ 二次压缩。
          const decision = shouldAutoCompactTokens(contextTokens, ctxWindow, {
            enabled: true,
            threshold: compactTriggerRatio(),
          });
          if (decision.trigger) {
            console.log(
              `[pi-runtime] auto-compact trigger for ${entry.key}: ` +
                `context ${contextTokens}/${ctxWindow} tokens (threshold ${decision.thresholdTokens})`,
            );
            await runAutoCompact(entry, ctxWindow, contextTokens);
          }
        } catch (err) {
          // 压缩失败绝不能打断用户这一轮。
          console.warn('[pi-runtime] auto-compact skipped:', err);
        }
      }
    }
    // ⭐ fix-42 —— 本回合是不是「被排队」了（见下面 `queuedThisTurn`）。
    let queuedThisTurn = false;
    // ⭐ fix-42 —— 中止监听器（必须在 try 之外声明 ⇒ finally 才拿得到）。
    let onUpstreamAbort: (() => void) | undefined;
    // ⭐ v1.0.39 / plan 171 D3 —— 本回合的失败判定（**在回合内**算好）。
    //
    //   为什么必须在回合内：`context` / `message_end` 事件流只在
    //   `entry.subscribers` 还挂着的时候收得到（`finally` 里会摘掉）⇒
    //   「超窗 ⇒ 裁剪 ⇒ 重试一次」之后要判定「这次到底成没成」，
    //   就必须在那之前完成。
    let turnFailure: AssistantFailure | null = null;
    // 模型上下文窗口（provider 权威口径；截断归因与裁剪目标都要用）。
    const ctxWindow = entry.session.model?.contextWindow as number | undefined;
    try {
      // v1.0.33 / plan 074 W4 —— 回合开始 ⇒ 开始计时（停滞看门狗）。
      getStallWatchdog().beginTurn(entry.key, Date.now());
      // ⭐ v1.0.39 / plan 189 —— 回合在跑 ⇒ （若用户开启）阻止系统空闲休眠。
      getKeepAwakeHolder().beginTurn(entry.key);
      // ⭐⭐⭐ fix-42 —— **上游中断信号 ⇒ 本回合一起中止**。
      //
      // ⚠️ 真机 2026-10-29：派工工具在 CEO 回合里嵌套调用员工回合，
      // 旧实现**没有**把中止信号传下来 ⇒ 用户按「停止」只杀掉 CEO 回合，
      // 员工回合**继续跑满 20 分钟**（10:02→10:22）⇒ 目标一直忙
      // ⇒ 后续每次派工都撞「Agent is already processing」⇒ 死循环。
      //
      // ⚠️ 必须 `once: true` + 收尾时 `removeEventListener`：
      // 否则**下一轮**的信号会误杀**别的**回合（signal 属于上游那一次调用）。
      //
      // ⭐⭐⭐ fix-43 —— 客户端**断连**也是同一个信号（路由把 `c.req.raw.signal`
      // 传下来了）⇒ 前端 abort 掉 fetch 后，服务端**必须**知道并收尾
      // ⇒ 否则「前端的请求早没了，服务端还在跑 20 分钟」。
      onUpstreamAbort = () => {
        try {
          void entry.session.abort();
        } catch (e) {
          console.warn('[pi-runtime] upstream abort → session.abort() threw for', entry.key, e);
        }
        // ⭐ fix-43 —— **结算**：上游断了 ⇒ 本请求不能继续挂着。
        settleSession(
          entry.key,
          req.signal?.aborted ? 'client-disconnected' : 'aborted',
          req.signal?.aborted
            ? '客户端已断开连接（回合提前结束）'
            : '回合已被中止（用户点了停止）',
        );
      };
      req.signal?.addEventListener('abort', onUpstreamAbort, { once: true });
      // ⭐ fix-42 —— **排队判定**：调用前后消息条数没变 ⇒ SDK 走了
      // `followUp` 排队路径（目标正在跑 ⇒ 消息排进它的下一轮，prompt 立即返回）。
      const messagesBefore = entry.session.messages.length;
      // v1.0.27-pi bug 022 — forward streamingBehavior so the SDK can
      // queue this prompt instead of throwing 500 if the previous turn
      // hasn't fully unwound yet (cancel-then-retry race). The SDK
      // accepts undefined when the session is idle, so this is a no-op
      // in the common case.
      // v1.0.29 fix — forward multimodal image content blocks so the SDK
      // attaches them to the user message (Pi SDK `session.prompt` reads
      // `options.images` and pushes them into the user content array).
      //
      // ⭐⭐⭐ fix-43 —— **结算护栏在最外层**（`promptEmployee` 的外壳），
      // 这里只需要老老实实 await ⇒ 万一卡住，外壳会替我们结算并返回。
      if (req.issueToolContext) {
        setIssueToolContext(entry.key, req.issueToolContext);
      }
      try {
        await entry.session.prompt(enhancedPrompt, {
          ...(req.streamingBehavior ? { streamingBehavior: req.streamingBehavior } : {}),
          ...(req.images && req.images.length > 0 ? { images: req.images } : {}),
        });
        // ── ⭐⭐⭐ v1.0.39 / plan 171 D3 —— 超窗 400 的**确定性兜底** ────
        //
        //   背景（170 §3 / plan 171 §2 D3）：SDK 识别到超窗后会做一次
        //   **LLM 压缩 + 重试** —— 但压缩请求要把整段历史发给模型 ⇒ 本地模型
        //   「真实窗口 < 声明窗口」时**压缩请求本身也 400** ⇒ 兜底链断在第一环
        //   ⇒ 仍然**永久卡死**。
        //
        //   ⇒ 这里补的是**不调 LLM 的确定性裁剪**（丢老回合）+ **只重试一次**。
        //
        //   ⚠️ **必须在订阅被摘掉之前做**（`finally` 里的
        //     `entry.subscribers.delete(collectEvent)`）—— 重试产生的
        //     `message_end` 事件要靠 `collectedEvents` 才能判定「这次成没成」。
        turnFailure = await resolveTurnFailureWithOverflowRetry({
          entry,
          collectedEvents,
          contextWindow: ctxWindow,
        });
      } finally {
        clearIssueToolContext(entry.key);
      }
      // ⭐ fix-42 —— 记录「这次是不是被排队了」。
      queuedThisTurn = entry.session.messages.length === messagesBefore;
    } finally {
      if (onUpstreamAbort) req.signal?.removeEventListener('abort', onUpstreamAbort);
      // v1.0.33 / plan 074 W4 —— 回合结束 ⇒ 停止计时。
      getStallWatchdog().endTurn(entry.key);
      getKeepAwakeHolder().endTurn(entry.key);
      // ⭐⭐ v1.0.32 / plan 071 —— **A7 判定**（用户 23:04 拍板的口径）：
      //   「本回合有派工 + 交付物来自员工」⇒ 每回合落一条**可核对的结论**，
      //   不再靠「翻 JSONL 数 bash/read 占比」这种间接指标。
      // ⭐ 只对 **CEO 会话** 打这条（A7 是 CEO 的判据）；
      //    员工会话打了也是噪音。
      if (resolveOwnerIdOf(entry.key) === 'ceo') {
        const m = getTurnMetrics(entry.key);
        // ⭐⭐⭐ fix-43 —— **在途派工 ⇒ A7 暂缓**（不是 FAIL）。
        //
        // ⚠️ 异步派工后，CEO 回合**先结束**、员工产出**后到**
        // ⇒ 此刻「交付物来自员工」必然还看不到 ⇒ 直接判 FAIL 是**假 FAIL**
        // ⇒ 会让 A7 这把尺子彻底失去意义（每次异步派工都红）。
        //
        // ⇒ 回报到达时（`dispatch-async.ts`）会**重判**一次并打日志。
        const deferReason = verdictA7DeferReason(m);
        if (deferReason) {
          console.log(
            `[ceo-turn-metrics] session=${entry.key} ` +
              `dispatches=${m.dispatches} ceoOutputAttempts=${m.ceoOutputAttempts} ` +
              `ceoOutputBlocked=${m.ceoOutputBlocked} employeeOutputs=${m.employeeOutputs} ` +
              `delegateAnswers=${m.delegateAnswers} pending=${m.pendingDispatches} ` +
              `delegates=[${m.delegates.join(',')}] ⇒ A7 DEFERRED：${deferReason}`,
          );
        } else {
          const verdict = verdictA7(m);
          console.log(
            `[ceo-turn-metrics] session=${entry.key} ` +
              `dispatches=${m.dispatches} ceoOutputAttempts=${m.ceoOutputAttempts} ` +
              `ceoOutputBlocked=${m.ceoOutputBlocked} employeeOutputs=${m.employeeOutputs} ` +
              `delegateAnswers=${m.delegateAnswers} ` +
              `delegates=[${m.delegates.join(',')}] ⇒ A7 ${verdict.pass ? 'PASS' : 'FAIL'}：${verdict.reason}`,
          );
        }
      }
      clearApprovalContext(entry.key);
      entry.subscribers.delete(collectEvent);
      registerActivePrompt(entry.key, null);
    }

    // v1.0.25-pi Stage 1.4 — read reply directly from session.messages.
    // Replaces collectedEvents + setTimeout(100) + 三层兜底 (DSML
    // parse → tool_event scan → text-delta last-resort). All three
    // existed only to recover text the SDK had delivered but events
    // had dropped (Stage 1.2 fix) or the LLM had emitted as DSML
    // because system prompt wasn't wired (Stage 1.1 fix).
    // v1.0.32 (plan 066) — surface provider-side failures instead of
    // reporting a phantom success.
    //
    // When the LLM rejects the request (bad params, context corruption,
    // auth, rate limit), the SDK records the assistant message with
    // `stopReason:'error'`, an `errorMessage`, and — critically — an
    // EMPTY content array. `session.prompt()` itself resolves normally,
    // so we used to return `{success:true, reply:''}`. The renderer got
    // a 200 with an empty string and rendered a blank bubble: the user
    // saw "会话不执行" with zero diagnostics, and the real 400 lived
    // only in the session JSONL.
    //
    // Report it through the existing `success:false` channel so the FE's
    // established `处理失败: <error>` path renders it.
    //
    // v1.0.33 — 同时识别 `stopReason:'length'`（输出被截断）。provider 在
    // 「上下文写满 / 单轮输出预算烧完」时回的是 `finish_reason=length` +
    // 空 body，**不是 error**；老逻辑只认 error ⇒ 侧写回 success + 空 reply
    // ⇒ 前端显示「（CEO 没有返回内容）」⇒ 用户必须自己打「继续」。
    // 详见 extractAssistantFailure 的文件头。
    //
    // ⭐ v1.0.39 / plan 171 D3 —— `turnFailure` 已经在**回合内**算好了
    // （含「超窗 ⇒ 确定性裁剪 ⇒ 重试一次」的结果）⇒ 这里直接用。
    const failure = turnFailure;
    if (failure) {
      // ⭐ v1.0.33 / fix-26：把「天知道什么意思的报错」翻译成人话。
      //
      // ① **被回合预算硬收尾**：SDK 会 abort 在途请求 ⇒ 侧写看到的是
      //    `The operation was aborted.` ⇒ 用户只看到「在此处停止」+ 一句
      //    天书 ⇒ 2026-10-24 实测「没有任何反馈」就是这么来的。
      //    ⇒ 扩展记了原因 ⇒ 这里翻译成人话。
      // ② **连续授权超时**：用户不在 ⇒ 任务是被「等人授权」拖死的 ⇒ 要说清楚。
      // ⭐ v1.0.33 / fix-27 W7 —— **只有空转**能终止一个回合
      //   （步数/时长的终止权已在 W7 移除 ⇒ 「预算硬收尾」机制一并退役）。
      //   key 由扩展侧统一选（`readLastTurnSpinStop`）⇒ 两侧同源。
      const spinStop = readLastTurnSpinStop(entry);
      const approvalStreak = getApprovalTimeoutStreak(entry.key);
      let failureMessage = failure.message;
      if (spinStop && /aborted|operation was aborted/i.test(failureMessage)) {
        failureMessage =
          `${spinStop.reason}（发送「继续」可接着推进；也可以直接说明卡在哪一步，` +
          `或让我换个思路 / 缩小范围）`;
      } else if (approvalStreak >= 3) {
        failureMessage =
          `连续 ${approvalStreak} 次等待用户授权都没有响应，本回合已被中止。` +
          `请让用户回到会话点「始终授权」🔓（或先手动批准），再发送「继续」。`;
      }
      logger.error(
        {
          employeeId,
          sessionKey: entry.key,
          err: failureMessage,
          kind: failure.kind,
          cause: failure.cause,
          contextTokens: failure.contextTokens,
          contextWindow: failure.contextWindow,
          spinStop: spinStop?.at ?? null,
          approvalStreak,
        },
        `[promptEmployee] assistant turn failed (${failure.kind})`,
      );
      return {
        success: false,
        sessionKey: entry.key,
        employeeId,
        error: failureMessage,
        // v1.0.33 — 让前端能区分「provider 报错」与「输出被截断」，
        // 从而给出不同的引导（后者可以提示用户发「继续」）。
        failureKind: failure.kind,
        truncationCause: failure.cause,
        // ⭐ v1.0.34 —— 「模型不支持对话」单独带 code：路由据此用 422
        // 而不是 500（这是用户可自行修复的配置问题，不是平台故障）。
        ...(failure.code ? { failureCode: failure.code } : {}),
      };
    }

    // ⭐⭐ fix-42 —— **排队**时**没有**本轮的新回复 ⇒ 回话置空，
    // 并如实告诉调用方「这是排队的，不是跑完的」（否则调用方会把
    // **上一轮**的旧回复当成本次结果 ⇒ 错报「已完成」）。
    if (queuedThisTurn) {
      return { success: true, sessionKey: entry.key, employeeId, reply: '', queued: true };
    }
    const reply = extractLastAssistantText(entry.session.messages);
    // ⭐⭐ v1.0.39 / plan 190 ④ —— **带上耗时归因**（「时间花在哪个工具上」）。
    //
    // ⚠️ 为什么必须带：真机派工 `b66a95b4` 跑了 83 分钟，其中 powershell 占 4290 秒
    //   ⇒ 不给归因，CEO 与用户看到的只是「跑了很久」，**不知道为什么**。
    const timing = getToolTimingSummary(entry.sessionId);
    return {
      success: true,
      sessionKey: entry.key,
      employeeId,
      reply,
      ...(timing ? { timing } : {}),
    };
  } catch (err) {
    // ponytail: surface to the structured log file so a 500 isn't a black box.
    // The FE only sees `error: <message>` from the catch path; if we want to
    // debug migration/auth/cwd issues we need the stack too. Hand-rolled
    // pino log here matches launcher.ts's logger.error format.
    const msg = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    logger.error(
      { employeeId, sessionKey: employeeSessionKeyOf(employeeId, req.sessionId), err: msg, stack },
      `[promptEmployee] Error`,
    );
    return {
      success: false,
      sessionKey: employeeSessionKeyOf(employeeId, req.sessionId),
      employeeId,
      error: msg,
    };
  }
}

/** List all active session keys. */
export function listSessions(): string[] {
  // ponytail: plan 18 stage 2 — CEO reuses the employee channel, so the
  // single Map already covers everything. Stage 3 will replace this
  // memory view with a `SessionManager.list()` disk read.
  const keys: string[] = [];
  for (const entry of _employeeEntries.values()) {
    keys.push(entry.key);
  }
  return keys;
}

/** Get session info. */
export function getSessionInfo(key: string): { key: string; active: boolean } | null {
  for (const entry of _employeeEntries.values()) {
    if (entry.key === key) return { key, active: true };
  }
  return null;
}

// ── v1.0.26-pi — disk-truth session listing (plan 18 stage 3) ──────────
//
// `listSessions()` above only returns memory-cached entries — the FE
// couldn't see sessions that had been written to disk but not opened
// in this process. `SessionManager.list(cwd)` walks the JSONL files
// in `~/ClawDao/sessions/` (`getSessionDir()`; the legacy
// `~/.clawdao/sessions/` is one-shot migrated at startup) and returns
// the full `SessionInfo[]` from the SDK, including the `name` field
// set via `appendSessionInfo`.
// This becomes the single source of truth for the session list.

/** Rename a session by writing a `session_info` entry to its JSONL. */
export async function renameSession(sessionKey: string, name: string): Promise<boolean> {
  if (!name.trim()) return false;
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return false;
  const manager = openSessionFile(file);
  manager.appendSessionInfo(name.trim());
  console.log(`[pi-runtime] renamed session ${sessionKey} → "${name.trim()}"`);
  return true;
}

/**
 * v1.0.30+ 应用 ↔ 会话 1 对 1 绑定表 —— sidecar 自己维护的一个小 map 文件
 * （`sessions/ceo/session-projects.json`）。
 *
 * 为什么不写进会话 .jsonl：SDK 的 `_persist`（session-manager.js:663-676）
 * 在会话里还没有 assistant 消息时会把 `appendCustomEntry` 的条目**静默丢弃**
 * （只在内存 fileEntries 里），而绑定恰好发生在「用户按下发送」那一刻 ——
 * 那时文件里只有 user 消息，条目永远落不了盘 → reload 后绑定全丢。
 * 也正因为如此，这里不碰 .jsonl，自己读写独立文件最稳。
 *
 * 不放在 localStorage：quota / 清缓存都会丢（Plan 048 W6 已踩过 26MB 坑）。
 *
 * v1.0.30+：值从 `projectId` 升级为 `{ projectId, projectPath }`。Path
 * 是项目文件夹的真实路径，磁盘上稳定 —— 项目列表（localStorage
 * `clawdao.projects.v1`）被清空或重置后，path 仍能找回项目；UUID 是
 * 一次性 app handle，清缓存就废（v1.0.30.0 实际踩坑：清 localStorage 后
 * 老绑定 UUID 全部 orphan，UI 显示成"会话没绑应用"）。读时兼容旧格式
 * （裸字符串 = 老 UUID），写时只写新格式。
 */
export type { SessionProjectBinding };

function getSessionProjectMapFile(): string {
  return resolve(getSessionDir(), 'ceo', 'session-projects.json');
}

/**
 * ⭐ v1.0.33 / fix-53 —— 读某个会话的**应用绑定**（`{projectId, projectPath}`）。
 *
 * 为什么需要它：派工要为新任务会话**继承发起方的应用**（用户 2026-10-31：
 * 「该会话应该放在 clawdao 的应用分组之下」）。绑定表按 **sessionId** 存
 * （`sessions/ceo/session-projects.json`），键既可能是迁移前的 legacyId
 * （`ceo-<ts>-<n>`）也可能是新形态 sessionId ⇒ 两个都试（与
 * `listAllSessionsFromDisk` 同一口径）。
 *
 * 未绑定 / 老格式只有 id ⇒ 返回 `{ projectId }` 或 `null`，**不猜**。
 */
export function getSessionProjectBinding(
  sessionKey: string,
): SessionProjectBinding | null {
  const ref = normalizeSessionRef(sessionKey);
  if (!ref) return null;
  const map = readSessionProjectMap();
  const bound =
    map[ref.sessionId] ??
    (ref.legacyKey ? map[sessionKey] : undefined) ??
    map[sessionKey];
  if (!bound) return null;
  return bound.projectId || bound.projectPath ? bound : null;
}

/**
 * ⭐ v1.0.33 / fix-53 —— 按**目录**反查应用绑定（`session-projects.json` 的逆查）。
 *
 * 用途：派工要为任务会话决定「归到哪个应用」。最可靠的判据是**任务实际
 * 跑在哪个目录**（冲突阶梯算出来的 `cwd`）—— 绑定表里已经有该目录的
 * `{projectId, projectPath}`（用户此前把某个会话归到那个应用时写的）
 * ⇒ 直接复用，不必再建一份「项目注册表」。
 *
 * ⚠️ 只做**逐字**路径比较（分隔符 / 尾部斜杠 / 大小写归一），
 *   不做前缀匹配 —— 子目录并不等于「这个应用」。
 */
export function findSessionProjectByPath(
  path: string | null | undefined,
): SessionProjectBinding | null {
  return findProjectBindingByPath(readSessionProjectMap(), path);
}

/** Read the full binding map. Tolerates the v1.0.30 string-only shape. */
export function readSessionProjectMap(): Record<string, SessionProjectBinding> {
  try {
    const raw = readFileSync(getSessionProjectMapFile(), 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, SessionProjectBinding> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v) {
        // Legacy v1.0.30 entry: bare UUID string. Wrap it; path unknown.
        out[k] = { projectId: v };
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        const obj = v as Record<string, unknown>;
        const entry: SessionProjectBinding = {};
        if (typeof obj.projectId === 'string' && obj.projectId) entry.projectId = obj.projectId;
        if (typeof obj.projectPath === 'string' && obj.projectPath) entry.projectPath = obj.projectPath;
        if (entry.projectId || entry.projectPath) out[k] = entry;
      }
    }
    return out;
  } catch {
    // 文件不存在 / 损坏 → 空表（等价于「都没绑定」，不影响会话本身）
    return {};
  }
}

/**
 * Upsert a binding. `null` deletes the row (explicit unbind).
 * Accepts either bare UUIDs (legacy) or `{ projectId, projectPath }`.
 *
 * ⭐ v1.0.32 / plan 070 W5 —— **不再「只认 CEO」**。
 *
 * 之前：只接受 `clawdao:ceo:<id>` ⇒ **员工会话根本绑不了项目**
 *   （而「CEO 是员工」⇒ 项目绑定应该是**会话的通用能力**，不是 CEO 的特权）。
 *
 * 现在：按 {@link normalizeSessionRef} 解析出 **sessionId**（跨形态稳定）
 *   ⇒ 任何会话都能绑定；⭐ 绑定表的键是 **sessionId**（而不是 key 前缀）
 *   ⇒ 键形态变了绑定也不会丢。
 */
export async function setSessionProject(
  sessionKey: string,
  projectId: string | null | { projectId?: string; projectPath?: string },
  projectPath?: string,
): Promise<boolean> {
  const ref = normalizeSessionRef(sessionKey);
  const sessionId = ref?.sessionId;
  if (!sessionId) return false;

  // Normalize the payload. Old FE calls pass `(key, projectId)` — back-compat.
  let nextId: string | null = null;
  let nextPath: string | null = null;
  if (typeof projectId === 'string' || projectId === null) {
    nextId = projectId;
    nextPath = projectPath ?? null;
  } else if (projectId && typeof projectId === 'object') {
    nextId = typeof projectId.projectId === 'string' ? projectId.projectId : null;
    nextPath = typeof projectId.projectPath === 'string' ? projectId.projectPath : null;
  }

  const map = readSessionProjectMap();
  if (nextId || nextPath) {
    const cur = map[sessionId] ?? {};
    map[sessionId] = {
      ...cur,
      ...(nextId ? { projectId: nextId } : {}),
      ...(nextPath ? { projectPath: nextPath } : {}),
    };
  } else {
    delete map[sessionId];
  }

  const file = getSessionProjectMapFile();
  mkdirSync(resolve(getSessionDir(), 'ceo'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(map, null, 2)}\n`, 'utf-8');
  console.log(`[pi-runtime] session ${sessionId} → projectId=${nextId ?? '(none)'} projectPath=${nextPath ?? '(none)'}`);
  return true;
}

/**
 * Enumerate all sessions on disk via `SessionManager.list()`. This
 * covers sessions that have never been opened in the current sidecar
 * process — the in-memory Map can't see those.
 */
export interface SessionListRow {
  key: string;
  name?: string;
  path: string;
  cwd: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  active: boolean;
  /**
   * CEO 会话专用：绑定的应用信息（见 session-projects.json）。
   * 优先用 `projectPath` 在 FE 项目列表里查（path 是磁盘上的真身，
   * 项目列表被清空后仍能用）；找不到再 fallback 到 `projectId`（UUID
   * 是 app handle，清 localStorage 后会 orphan）。未绑定为 null。
   * v1.0.30+ 之前只有 `projectId`；旧 row 不会带 `projectPath`。
   */
  projectId?: string | null;
  projectPath?: string | null;
  /**
   * ⭐ v1.0.32 / plan 070 W2/W3 —— **会话的唯一身份**（= JSONL header.id
   * = SDK 的 `getSessionId()`）。FE 用它与后端通信，**不再靠拼字符串**。
   */
  sessionId?: string;
  /**
   * ⭐ v1.0.32 / plan 070 —— **角色归属**（`'ceo'` | employeeId），不可变。
   */
  ownerId?: string;
  /** 角色类型。 */
  role?: 'ceo' | 'employee';
  /**
   * ⭐ 迁移前的 id（CEO 的 `ceo-<ts>-<n>` / 员工的 ownerId）——
   * FE 用它匹配自己本地的会话记录（FE 的本地 id 与后端 sessionId 本来就是两套）。
   */
  legacyId?: string;
  /** 迁移前的 sessionKey。 */
  legacyKey?: string;
  /**
   * ⭐ v1.0.32 / plan 070 —— **规范形态**的 key（`clawdao:session:<sessionId>`）。
   *
   * ⭐ **兼容期策略**：`key` 字段**保持 legacy 不变**（⇒ 前端零改动），
   *   新形态单独放在 `canonicalKey` ⇒ 切换由前端侧的开关决定（可回退）。
   */
  canonicalKey?: string;
}

export async function listAllSessionsFromDisk(): Promise<SessionListRow[]> {
  ensureSessionDir();
  // ⭐ v1.0.32 / plan 070 W3 —— 读**权威索引**（会话身份 / 归属 / 文件位置的
  // 唯一真相）。索引缺失时是空表 ⇒ 不影响 legacy 扫描路径。
  let index: SessionIndex = {};
  try {
    index = readSessionIndex(getSessionDir());
  } catch (err) {
    console.warn('[pi-runtime] listAllSessionsFromDisk: index read failed:', err);
  }
  const infos = await SessionManager.list(process.cwd(), getSessionDir());
  const activeKeys = new Set<string>();
  for (const entry of _employeeEntries.values()) activeKeys.add(entry.key);
  const rows: SessionListRow[] = infos.map((info): SessionListRow => {
    // Map file → sessionKey:
    //   "ceo.jsonl"              → "clawdao:ceo"
    //   "employee:<id>.jsonl"    → "clawdao:employee:<id>"
    //   "ceo/<id>.jsonl"         → "clawdao:ceo:<id>"  (v1.0.30+)
    //   ⭐⭐ CL-3 —— 文件名可能是**转义后**的（`employee%3A<id>.jsonl`）⇒
    //   必须先反转义再拼 key，否则列表里会凭空出现 `clawdao:employee%3A…`
    //   （前端 / 绑定表 / 路由全按 key 索引 ⇒ 全部 miss）。
    const pathParts = info.path.replace(/\.jsonl$/, '').split(/[\\/]/);
    const fileName = pathParts.pop() ?? info.path;
    const key = legacySessionKeyFromFileName(fileName);
    // ⭐ v1.0.32 / plan 070 —— 身份三件套（sessionId / ownerId / role）。
    const header = readSessionFileHeader(info.path);
    const ref = normalizeSessionRef(key);
    return {
      key,
      name: info.name,
      path: info.path,
      sessionId: header?.id,
      ownerId: ref?.ownerId ?? undefined,
      role: ref?.role ?? undefined,
      legacyId: ref?.sessionId,
      legacyKey: key,
      canonicalKey: header?.id ? buildSessionKey(header.id) : undefined,
      cwd: info.cwd,
      created: info.created instanceof Date && !isNaN(info.created.getTime()) ? info.created.toISOString() : new Date().toISOString(),
      modified: info.modified instanceof Date && !isNaN(info.modified.getTime()) ? info.modified.toISOString() : new Date().toISOString(),
      messageCount: info.messageCount,
      firstMessage: info.firstMessage,
      active: activeKeys.has(key),
    };
  });
  // v1.0.32 — `SessionManager.list()` is FLAT (top-level *.jsonl only), so
  // CEO sessions under `sessions/ceo/` never appeared here and the FE
  // restore (`/api/sessions` → filter clawdao:ceo:*) rebuilt an empty list
  // after reload. Scan the subfolder ourselves: reuse the SDK's own parser
  // (getHeader/getEntries) instead of re-implementing the streaming scan,
  // and don't apply the list() cwd filter (files created by other contexts
  // — dev vs packaged — would be silently dropped).
  const ceoDir = resolve(getSessionDir(), 'ceo');
  // 应用 ↔ 会话绑定表（一次性读入，逐行查；见 getSessionProjectMapFile）。
  // `sessions/ceo/` 下只有 *.jsonl 会被 SDK list 认，这张 .json 不会干扰。
  const sessionProjects = readSessionProjectMap();
  try {
    for (const fileName of readdirSync(ceoDir).filter((f) => f.endsWith('.jsonl'))) {
      const filePath = resolve(ceoDir, fileName);
      const sessionId = fileName.replace(/\.jsonl$/, '');
      const key = `clawdao:ceo:${sessionId}`;
      const manager = openSessionFile(filePath);
      try {
        const header = manager.getHeader();
        if (!header) continue; // unreadable/invalid — parity with SDK skip
        let messageCount = 0;
        let lastActivityMs = 0;
        let firstMessage = '';
        for (const entry of manager.getEntries()) {
          if (entry.type !== 'message') continue;
          messageCount++;
          const msg = entry.message;
          if (msg && (msg.role === 'user' || msg.role === 'assistant')) {
            const msgTs = typeof msg.timestamp === 'number' ? msg.timestamp : new Date(entry.timestamp).getTime();
            if (!isNaN(msgTs)) lastActivityMs = Math.max(lastActivityMs, msgTs);
            const text = typeof msg.content === 'string' ? msg.content
              : (Array.isArray(msg.content) ? msg.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join(' ') : '');
            if (!firstMessage && msg.role === 'user' && text) firstMessage = text;
          }
        }
        const headerTs = new Date(header.timestamp).getTime();
        const created = isNaN(headerTs) ? new Date() : new Date(headerTs);
        const modified = lastActivityMs > 0 ? new Date(lastActivityMs) : created;
        rows.push({
          key,
          name: manager.getSessionName(),
          path: filePath,
          // ⭐ v1.0.32 / plan 070 —— 身份三件套。
          sessionId: manager.getSessionId(),
          ownerId: 'ceo',
          role: 'ceo',
          legacyId: sessionId,
          legacyKey: key,
          canonicalKey: buildSessionKey(manager.getSessionId()),
          cwd: typeof header.cwd === 'string' ? header.cwd : '',
          created: created.toISOString(),
          modified: modified.toISOString(),
          messageCount,
          firstMessage: firstMessage || '(no messages)',
          active: activeKeys.has(key),
          // ⭐ 兼容期：绑定表的键可能是 **legacyId**（迁移前的 stem），
          //   也可能是 **sessionId**（新形态）⇒ 两个都试。
          projectId:
            sessionProjects[manager.getSessionId()]?.projectId ??
            sessionProjects[sessionId]?.projectId ??
            null,
          projectPath:
            sessionProjects[manager.getSessionId()]?.projectPath ??
            sessionProjects[sessionId]?.projectPath ??
            null,
        });
      } finally {
        // ponytail: release the JSONL handle per iteration —
        // listing every CEO session opened an FD that never
        // closed until process exit (memory: clawdao-session-dispose-leak).
        try { (manager as { dispose?: () => void }).dispose?.(); } catch { /* best-effort */ }
      }
    }
  } catch (err) {
    // no ceo/ dir (yet) — nothing to scan
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[pi-runtime] listAllSessionsFromDisk: ceo/ scan failed:', err);
    }
  }

  // ── v1.0.32 / plan 070 W3 —— 用**权威索引**补齐 ──────────────
  //
  // ⭐ 为什么需要：迁移后的新布局文件在 `sessions/<ownerId>/<sessionId>.jsonl`
  //   ⇒ **上面两个扫描（顶层 + ceo/）都看不到它**（CEO 的新文件仍在 ceo/ 下，
  //   但员工的在 `<ownerId>/` 子目录里）⇒ 没有索引 ⇒ 这些会话会「凭空消失」。
  //
  // ⭐ 兼容期：`key` 仍给 legacy 形态（前端零改动），
  //   新形态单独放 `canonicalKey` ⇒ 切换由前端开关决定。
  try {
    const knownPaths = new Set(rows.map((r) => r.path));
    for (const entry of Object.values(index)) {
      // 存量索引里可能有 Windows 写下的 `\` 相对路径 ⇒ POSIX 上 resolve 会当字面文件名。
      const filePath = resolve(getSessionDir(), forcePosixSeparators(entry.file));
      if (knownPaths.has(filePath)) continue;
      if (!existsSync(filePath)) continue;
      const stat = statSync(filePath);
      const canonical = buildSessionKey(entry.sessionId);
      rows.push({
        // ⭐ legacy 优先（前端零改动）；没有 legacy 记录才用规范形态。
        key: entry.legacyKey ?? canonical,
        name: entry.title,
        path: filePath,
        sessionId: entry.sessionId,
        ownerId: entry.ownerId,
        role: entry.role,
        legacyId: entry.legacyId,
        legacyKey: entry.legacyKey,
        canonicalKey: canonical,
        cwd: '',
        created: entry.createdAt ?? new Date(stat.birthtimeMs).toISOString(),
        modified: entry.updatedAt ?? new Date(stat.mtimeMs).toISOString(),
        messageCount: 0,
        firstMessage: '(no messages)',
        active: activeKeys.has(entry.legacyKey ?? canonical),
        projectId: entry.projectId ?? null,
        projectPath: entry.projectPath ?? null,
      });
    }
  } catch (err) {
    console.warn('[pi-runtime] listAllSessionsFromDisk: index merge failed:', err);
  }

  // ── ⭐ v1.0.33 / fix-53 —— **所有**行都补应用绑定（不再只 CEO）──
  //
  // 旧实现只在 `sessions/ceo/` 的扫描分支里填 `projectId` / `projectPath`
  // ⇒ 员工的会话（顶层 `employee:*.jsonl`）即使绑定表里有记录，返回的行
  // 也**恒为 null** ⇒ 前端只能落到「任务」（loose）分组。
  //
  // 用户 2026-10-31：「该会话应该放在 clawdao 的应用分组之下才对」
  // —— 派工建的任务会话就是这一类（`employee:<id>:<sid>.jsonl`）。
  //
  // ⚠️ 幂等：已经有值的行（ceo/ 分支、索引分支）原样保留，只补空。
  //   规则本体在 `session-project-binding.ts`（纯函数 ⇒ 可单测）。
  return applyProjectBindings(rows, sessionProjects);
}

// ── v1.0.26-pi — disk-truth message CRUD (plan 18 stage 4) ──────────
//
// Renderer used to maintain its own hand-written JSONL parser/append
// (`apps/desktop/src/services/pi/sessionJsonl.ts`) in parallel with the
// Pi SDK's own writes — two writers, no lock, eventual corruption. The
// SDK already owns the file via SessionManager; we expose its read /
// write / delete over HTTP so the renderer can drop the parallel layer
// and treat `SessionManager` JSONL as the single truth.

/** Return all entries for a session, projected into a UI-friendly shape. */
export async function getSessionEntries(sessionKey: string): Promise<unknown[]> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return [];
  // ponytail: try/finally dispose — SessionManager.open keeps a
  // file descriptor on the JSONL until dispose() runs; without
  // this every /api/sessions/:key/entries call leaked a handle
  // (macOS ulimit ~256 per process; long sessions crash here).
  const manager = openSessionFile(file);
  try {
    return manager.getEntries();
  } finally {
    try { (manager as { dispose?: () => void }).dispose?.(); } catch { /* best-effort */ }
  }
}

/** Append a user-message entry to a session's JSONL via SessionManager. */
export async function appendSessionMessage(
  sessionKey: string,
  message: { id: string; role: 'user' | 'agent' | 'system'; content: string; timestamp: string; agentId?: string | null; agentName?: string | null },
): Promise<boolean> {
  ensureSessionDir();
  const file = getSessionFile(sessionKey);
  // ponytail: 2026-07-19 — bug fix. Previously this branch called
  // `SessionManager.create(getSessionDir())` when the file didn't
  // exist, which auto-generates a NEW session filename (ignoring
  // `sessionKey`). The appended message then landed in an orphan
  // file under an unrelated key, so `listAllSessionsFromDisk` later
  // saw it as a brand-new session with no link to the FE's id.
  // After reload the FE couldn't find the original session — the
  // orphan was reachable only by its auto-name, and the FE-side
  // sessionId UUID pointed at a file that never existed.
  //
  // Fix: bootstrap the file at `getSessionFile(sessionKey)` with a
  // minimal `session` header entry so `SessionManager.open(file)`
  // can take the `existsSync` branch and keep using `sessionKey`.
  // The header is required by SessionManager.open (it reads
  // cwd/created from the first `type:'session'` entry).
  if (!existsSync(file)) {
    // ⭐⭐ CL-3 —— 写盘前先校验文件名 / 写失败给**可诊断**错误
    //   （裸 ENOENT 会把人引向「文件被删了吗」，真因是文件名在该平台非法）。
    writeSessionJsonlFile(
      file,
      JSON.stringify({
        type: 'session',
        version: 1,
        id: sessionKey,
        cwd: process.cwd(),
        timestamp: new Date().toISOString(),
        name: '',
      }) + '\n',
    );
  }
  const manager = openSessionFile(file);
  try {
    // ⭐ v1.0.34 / plan 101 —— 两件事：
    //   ① **去重**：SDK 已经写过同文的 assistant ⇒ 前端这份回写不再追加副本
    //      （真机会话里那份副本没有 usage，是压缩永久 500 的元凶）。
    //   ② **合法形状**：assistant 必须带 content blocks + usage + stopReason
    //      （规则住在 `append-message-shape.ts`，纯函数可单测）。
    const branch = manager.getBranch();
    const lastEntry = branch[branch.length - 1];
    if (isDuplicateAssistantAppend(lastEntry, message)) {
      console.log(
        `[pi-runtime] skip duplicate assistant append for ${sessionKey} (SDK already persisted it)`,
      );
      return true;
    }
    manager.appendMessage(toAppendableSessionMessage(message) as never);
  } finally {
    // ponytail: release the JSONL handle — otherwise every send
    // message leaked an FD (memory: clawdao-session-dispose-leak).
    try { (manager as { dispose?: () => void }).dispose?.(); } catch { /* best-effort */ }
  }
  return true;
}

/** Delete a session's JSONL file. Idempotent — returns true even if absent. */
export async function deleteSessionFile(sessionKey: string): Promise<boolean> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return false;
  const { unlinkSync } = await import('fs');
  unlinkSync(file);
  console.log(`[pi-runtime] deleted session file ${sessionKey}`);
  return true;
}

// ── v1.0.27-pi — plan 19 stage 3: full SessionManager API ─────────────
//
// The previous sidecar only exposed `open / list / appendSessionInfo /
// appendMessage / getEntries / delete`. Pi's `SessionManager` already
// supports `createBranchedSession / newSession({parentSession}) /
// appendCompaction / getTree / getBranch / appendModelChange /
// appendLabelChange` — wiring them up lets the FE implement
// `/fork /clone /compact /tree /model` without bespoke JS code.
//
// All functions are best-effort: a missing file returns null / []
// instead of throwing, so the FE can recover by re-listing.

/**
 * Fork the given `leafId` of a session into a brand-new JSONL file.
 * Used by the `/fork` slash command — the new session inherits the
 * pre-fork history so the user can keep iterating without losing
 * the upstream branch.
 *
 * Returns the new session key (or null when the leaf doesn't exist).
 */
export async function forkSession(
  sessionKey: string,
  leafId: string,
): Promise<string | null> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return null;
  const manager = openSessionFile(file);
  if (!leafId) return null;
  try {
    // ponytail: SDK returns the new session FILE path, not the id —
    // derive the key from the path's basename so the FE can switch to it.
    const newFilePath = manager.createBranchedSession(leafId);
    if (!newFilePath) return null;
    const base = newFilePath.replace(/\.jsonl$/, '').split(/[\\/]/).pop() ?? '';
    return base ? `clawdao:${base}` : null;
  } catch (err) {
    console.warn(`[pi-runtime] forkSession(${sessionKey}, ${leafId}) failed:`, err);
    return null;
  }
}

/**
 * Clone a session into a new sibling — same history, fresh tree.
 * Used by `/clone` for users who want a copy to experiment on.
 */
export async function cloneSession(sessionKey: string): Promise<string | null> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return null;
  try {
    // ponytail: SessionManager.create's first arg is the cwd, not the
    // session dir — passing the source file's cwd keeps the clone in
    // the same project bucket.
    const cwd = process.cwd();
    const newManager = SessionManager.create(cwd, getSessionDir(), { parentSession: sessionKey });
    return newManager.getSessionId();
  } catch (err) {
    console.warn(`[pi-runtime] cloneSession(${sessionKey}) failed:`, err);
    return null;
  }
}

/**
 * Append a compaction entry to a session's JSONL. Used by `/compact`.
 * The Pi SDK enforces the `firstKeptEntryId` invariant — passing a
 * non-existent id throws, so we resolve `null` to skip the call.
 */
export async function compactSession(
  sessionKey: string,
  summary: string,
  firstKeptEntryId: string | null,
  tokensBefore: number,
): Promise<boolean> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return false;
  if (!firstKeptEntryId) return false;
  try {
    const manager = openSessionFile(file);
    manager.appendCompaction(summary, firstKeptEntryId, tokensBefore);
    return true;
  } catch (err) {
    console.warn(`[pi-runtime] compactSession(${sessionKey}) failed:`, err);
    return false;
  }
}

/**
 * v1.0.33 — 统一压缩入口（自动压缩 / 药丸手动压缩都走这里）。
 *
 * ## 为什么要有这个入口（2026-10-20 用户实测）
 *
 * 用户反馈「token 达到 100% 也没看到自动压缩，停止之后再发消息从 0 开始」。
 * 取证 CEO 会话 JSONL 的 23 条 `compaction` 条目，发现**两套压缩机制在
 * 互相打架**：
 *
 *   1. **Pi SDK 原生压缩**（`core/agent-session.js:864-869`）：在**每次
 *      prompt 之前**以及**每个回合结束**时检查，阈值
 *      `contextWindow - reserveTokens(16384)`，用 **LLM 生成摘要**，
 *      并保留最近 `keepRecentTokens(20000)` 的原文。
 *      ⇒ 它产出的条目 summary 是 `## Goal …` 那种结构化摘要。
 *   2. **ClawDao 自己的 `auto-compact.ts`**：也在 prompt 之前跑，但写进去的
 *      是一条**占位摘要**（`[auto-compact] …`），而折叠边界
 *      `findSafeCompactBoundary()` 会一路回退到**最后一条 assistant 消息**。
 *
 * 实测数据：12 次 `[auto-compact]` 条目的 `firstKeptEntryId` **全部指向
 * 标记前 1 行** —— 也就是说 ClawDao 那次压缩把上下文压到**只剩最后一条**，
 * 紧接着把 SDK 刚整理好的「## Goal 摘要 + 最近 2 万 token 原文」全部丢掉。
 *
 * 这正是用户看到的现象：压缩完 token 计数「从 0 开始」——不是计数坏了，
 * 是上下文真的被清空了。
 *
 * ## 现在的做法（§10 单一机制）
 *
 * 压缩**只有一套实现** = Pi SDK 的 `session.compact()`：
 *   - LLM 生成摘要（信息不丢）；
 *   - 用 SDK 自己的 `findCutPoint` 选安全切点（不会把 toolCall / toolResult
 *     切开 —— plan 066 修的那个坑由 SDK 兜住）；
 *   - 保留最近 2 万 token 原文。
 *
 * ClawDao 只保留**判断**（该不该压、压完占多少），不再自己写折叠标记。
 */
/**
 * ⭐ v1.0.33 / fix-26 —— 压缩的**目标线**（窗口的多少）。
 *
 * 默认 0.4（128k 窗口 ⇒ 压到 ~51k）⇒ 每步重发的上下文减半。
 * 可用 `CLAWDAO_COMPACT_TARGET_RATIO` 覆盖。
 */
export function compactTargetRatio(): number {
  const raw = Number.parseFloat(process.env.CLAWDAO_COMPACT_TARGET_RATIO ?? '');
  if (Number.isFinite(raw) && raw > 0.1 && raw <= 0.9) return raw;
  return 0.4;
}

/**
 * ⭐ v1.0.33 / fix-26 —— 压缩的**触发线**（窗口的多少）。
 *
 * 默认 0.6：必须 ≥ 目标线，否则「压完仍超标 ⇒ 二次压缩」会反复触发。
 * 可用 `CLAWDAO_COMPACT_TRIGGER_RATIO` 覆盖。
 */
export function compactTriggerRatio(): number {
  const raw = Number.parseFloat(process.env.CLAWDAO_COMPACT_TRIGGER_RATIO ?? '');
  if (Number.isFinite(raw) && raw > 0.1 && raw <= 0.9) return raw;
  return Math.max(0.6, compactTargetRatio() + 0.2);
}

export type CompactOutcomeReason =
  | 'ok'
  | 'not-loaded'
  | 'busy'
  | 'nothing-to-compact'
  | 'already-compacted'
  | 'failed';

export interface CompactOutcome {
  ok: boolean;
  reason: CompactOutcomeReason;
  /** 压缩前的上下文占用（tokens，provider 权威口径）。 */
  tokensBefore: number;
  /** 压缩后的上下文占用（tokens）。 */
  tokensAfter: number;
  error?: string;
}

/**
 * 委托 Pi SDK 执行压缩，并返回前后对比。
 *
 * @param customInstructions 可选：给摘要生成器的额外指令（SDK 原生支持）。
 */
export async function compactSessionWithSummary(
  sessionKey: string,
  opts: { customInstructions?: string } = {},
): Promise<CompactOutcome> {
  const entry = getEntryBySessionKey(sessionKey);
  if (!entry) {
    return { ok: false, reason: 'not-loaded', tokensBefore: 0, tokensAfter: 0 };
  }
  // ⭐ plan 101 —— SDK 的 getContextUsage() 可能抛（assistant 消息缺 usage）
  //   ⇒ 读占用绝不能让压缩失败；未知时由调用方退回文件估算。
  const before = readContextUsageSafe(entry.session);
  const tokensBefore = typeof before?.tokens === 'number' ? before.tokens : 0;

  try {
    await entry.session.compact(opts.customInstructions);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // SDK 的两个「正常」拒绝：没有可压缩的内容 / 刚刚压过。都不是错误。
    if (/nothing to compact/i.test(msg)) {
      return { ok: false, reason: 'nothing-to-compact', tokensBefore, tokensAfter: tokensBefore };
    }
    if (/already compacted/i.test(msg)) {
      return { ok: false, reason: 'already-compacted', tokensBefore, tokensAfter: tokensBefore };
    }
    if (/busy/i.test(msg)) {
      return { ok: false, reason: 'busy', tokensBefore, tokensAfter: tokensBefore, error: msg };
    }
    console.warn(`[pi-runtime] compactSessionWithSummary(${sessionKey}) failed:`, msg);
    return { ok: false, reason: 'failed', tokensBefore, tokensAfter: tokensBefore, error: msg };
  }

  const after = readContextUsageSafe(entry.session);
  const tokensAfter = typeof after?.tokens === 'number' ? after.tokens : 0;
  console.log(
    `[pi-runtime] compacted ${sessionKey} via SDK: tokens ${tokensBefore}→${tokensAfter}`,
  );
  return { ok: true, reason: 'ok', tokensBefore, tokensAfter };
}

/**
 * v1.0.33 — 自动压缩的执行器（决策在调用方，这里只负责「做」+ 通知）。
 *
 * 主路径 = Pi SDK 的 `session.compact()`（LLM 摘要 + 安全切点）。
 * 降级路径 = 手写折叠标记（**预算式**边界，见 auto-compact.ts），只在
 * SDK 压缩失败时启用 —— 此时没有摘要，但至少不会把会话压成「只剩最后
 * 一行」那种程度。
 */
async function runAutoCompact(
  entry: SessionEntry,
  contextWindow: number,
  contextTokens: number,
): Promise<void> {
  // 压完的验收线。
  //
  // ⭐ v1.0.33 / fix-26：0.6 → **0.4**。
  //
  // 成本结构：agentic 循环每一步都重发整个上下文 ⇒ **总消耗 ≈ 步数 × 上下文**。
  // 2026-10-24 实测：上下文长期 85~112k ⇒ 177 步就烧了 15.3M token
  // （其中 94% 是缓存命中，真实花费低，但**步数 × 上下文**的结构没变）。
  //
  // ⇒ 上下文从 ~100k 压到 ~50k ⇒ **单步成本直接减半**（步数不变）。
  // provider 侧一旦贴窗，SDK 还会把 max_output_tokens 钳到 16 ⇒ 回合空转 ⇒
  // 留 60% 给生成既防空转又省 token。
  const targetTokens = Math.floor(contextWindow * compactTargetRatio());
  const effective = contextTokens > 0 ? contextTokens : 0;
  let tokensBefore = effective;
  let tokensAfter = effective;
  let usedFallback = false;

  // ── ① 会话已超窗 ⇒ 先折（否则 SDK 的摘要请求自己就装不下）────────
  //
  // ⭐ fix-25：SDK 的压缩要用 LLM 生成摘要，而摘要请求的上下文 ≈「被压缩掉的
  // 那一段」⇒ 会话本身已经 190k token（窗口 128k）时，摘要请求也超窗
  // ⇒ SDK 的 clamp 把摘要请求的 max_output_tokens 也压到 16 ⇒ 摘要失败
  // ⇒ 只能回落降级折叠；而降级折叠此前又因 auto-compact.ts §1b 跳过预算
  // 复核撑到 190k / 357k ⇒ effective context 长期超窗 ⇒ 回合空转。
  // ⇒ 超窗时先自己折一道（纯文件操作、不花钱、必定成功）。
  if (effective > contextWindow - 4096) {
    const folded = await foldSessionWithoutSummary(entry.key, contextWindow, {
      tokensBefore: effective,
      targetTokens,
    });
    if (folded) {
      console.log(
        `[pi-runtime] auto-compact: session over window (${effective} > ${contextWindow}) ` +
          `⇒ folded first: ${folded.tokensBefore}→${folded.tokensAfter} tokens`,
      );
      await publishCompactedEvent(entry, folded.tokensBefore, folded.tokensAfter, true);
      return;
    }
    console.warn(
      `[pi-runtime] auto-compact: could not fold an over-window session (${effective} > ${contextWindow}); ` +
        `falling through to SDK compaction`,
    );
  }

  // ── ② 主路径：SDK 的 LLM 摘要压缩 ────────────────────────────────
  const outcome = await compactSessionWithSummary(entry.key);
  tokensBefore = outcome.tokensBefore || effective;
  tokensAfter = outcome.tokensAfter;

  if (!outcome.ok) {
    // ⭐ v1.0.34 / plan 101 —— 「已经压过 / 没什么可压 / 正忙」是正常拒绝：
    //   降级折叠会再写一条占位摘要（盖掉刚压好的真摘要）⇒ 直接放弃本轮。
    if (
      outcome.reason === 'already-compacted' ||
      outcome.reason === 'nothing-to-compact' ||
      outcome.reason === 'busy'
    ) {
      console.warn(
        `[pi-runtime] auto-compact skipped for ${entry.key}: ${outcome.reason}`,
      );
      return;
    }
    // ── 降级：SDK 压缩不可用 ⇒ 自己折一道（保底） ──────────────────
    usedFallback = true;
    const folded = await foldSessionWithoutSummary(entry.key, contextWindow, {
      tokensBefore: effective,
      targetTokens,
    });
    if (folded) {
      tokensBefore = folded.tokensBefore;
      tokensAfter = folded.tokensAfter;
    } else {
      console.warn(
        `[pi-runtime] auto-compact gave up for ${entry.key}: ` +
          `sdk reason=${outcome.reason} fallback=unavailable`,
      );
      return;
    }
  }

  // ── ③ 验收：压完仍超线 ⇒ 补折一道（收紧预算）────────────────────
  if (tokensAfter > targetTokens) {
    console.warn(
      `[pi-runtime] auto-compact: ${tokensAfter} > target ${targetTokens} tokens ⇒ folding again`,
    );
    const folded = await foldSessionWithoutSummary(entry.key, contextWindow, {
      tokensBefore: tokensBefore,
      targetTokens,
    });
    if (folded) {
      usedFallback = true;
      tokensAfter = folded.tokensAfter;
    }
  }

  await publishCompactedEvent(entry, tokensBefore, tokensAfter, usedFallback);
}

/**
 * 通知前端「会话已压缩」（token 药丸的「自动整理」chip）。
 */
async function publishCompactedEvent(
  entry: SessionEntry,
  tokensBefore: number,
  tokensAfter: number,
  usedFallback: boolean,
): Promise<void> {
  // 通知前端（token 药丸的「自动整理」chip）。
  //
  // ⚠️ v1.0.33 修了两个让这个事件**永远到不了前端**的老问题：
  //   1. 事件形状：老代码发的是 `{kind:'session.compacted', payload:{…}}`，
  //      而前端 `handleSessionCompactedEvent` 读的是**顶层**的
  //      `{sessionKey, tokensBefore, tokensAfter}` ⇒ 形状对不上，前端
  //      直接丢弃（而且 payload 里根本没有 sessionKey）。
  //   2. 事件**没有任何生产调用方**：`handleSessionCompactedEvent` 只在
  //      自己的单测里被调用过 —— 也就是说即便形状对了也没人接。
  //      ⇒ 用户反馈的「没看到自动启动会话压缩」就是这个洞。
  // 现在统一成 `{type:'session.compacted', sessionKey, …}`，发到**会话
  // topic**（和 `session.token_usage` 同一个漏斗），前端在
  // `services/adapters/agent-server.ts` 里统一接。
  try {
    const wsBusModule = require('./ws-bus') as {
      busPublish: (topic: string, event: unknown) => void;
    };
    wsBusModule.busPublish(entry.key, {
      type: 'session.compacted',
      sessionKey: entry.key,
      tokensBefore,
      tokensAfter,
      manual: false,
      // v1.0.33 —— 告诉前端这次是真压缩（LLM 摘要）还是降级折叠。
      via: usedFallback ? 'fallback' : 'sdk',
    });
  } catch (err) {
    console.warn('[pi-runtime] auto-compact busPublish failed:', err);
  }
}

/**
 * v1.0.33 — 降级折叠：没有 LLM 摘要时，至少保住「最近一段上下文」。
 *
 * 与 v1.0.32 的区别：边界是**预算式**的（保留最近 ~2 万 token），
 * 而不是「回退到最后一条 assistant 消息」（那会把上下文清空）。
 *
 * 纯文件操作，不依赖会话是否已加载 —— 冷启动的手动压缩也要能用。
 */
export async function foldSessionWithoutSummary(
  sessionKey: string,
  contextWindow: number,
  opts: { tokensBefore?: number; targetTokens?: number } = {},
): Promise<{ tokensAfter: number; tokensBefore: number } | null> {
  try {
    const {
      defaultParseEntries,
      planFold,
      defaultCompactSummary,
      estimateEffectiveContext,
      DEFAULT_KEEP_RECENT_TOKENS,
    } = await import('./auto-compact');
    const file = getSessionFile(sessionKey);
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf-8');
    const lines = raw.split('\n');
    const entries = defaultParseEntries(raw);
    if (entries.length === 0) return null;

    // 每条 entry 的字符数：用同一行原始文本的长度（parse 时按顺序对应）。
    const charLens: number[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as { id?: string };
        if (parsed && parsed.id) charLens.push(trimmed.length);
      } catch {
        // 坏行不进 entries，也不进 charLens（保持下标对齐）。
      }
    }

    // ⭐ v1.0.33 / fix-25：**tokensBefore 必须是真值**。
    // 之前写死 `Math.ceil(contextWindow * 0.8)`（那是**阈值**，不是 before）
    // ⇒ 日志里「102400→190032」看起来像「从 102400 压到 190032」
    // ⇒ **压完反而更大**这件事被阈值掩盖了。
    const fileEstimateBefore = estimateEffectiveContext(raw).tokens;
    const tokensBefore = Math.max(opts.tokensBefore ?? 0, fileEstimateBefore);

    // ⭐ fix-25：压完必须落在目标以内。
    // 目标默认 = 窗口的 60%（留 40% 给生成；provider 侧一旦贴窗，
    // SDK 会把 `max_output_tokens` 钳到 16 ⇒ 回合空转）。
    const targetTokens = opts.targetTokens ?? Math.floor(contextWindow * 0.6);

    // ⭐ fix-25：折叠决策是**纯函数**（`planFold`）⇒ 可被单测钉住
    // （写文件那部分要过 SessionManager，隔离单测解析不了 node:sqlite）。
    const plan = planFold(entries, charLens, {
      targetTokens,
      keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
    });
    if (!plan) return null;
    const { boundary, tokensAfter, firstKeptEntryId } = plan;

    if (!plan.withinTarget) {
      console.warn(
        `[pi-runtime] fold for ${sessionKey} still over target: ${tokensAfter} > ${targetTokens} tokens ` +
          `(kept ${entries.length - boundary}/${entries.length} entries, budget ${plan.budget})`,
      );
    }

    const summary = defaultCompactSummary(tokensBefore, tokensAfter, sessionKey);
    const ok = await compactSession(sessionKey, summary, firstKeptEntryId, tokensBefore);
    if (!ok) return null;
    console.log(
      `[pi-runtime] fallback fold for ${sessionKey}: kept ${entries.length - boundary}/${entries.length} entries, ` +
        `${tokensBefore}→${tokensAfter} tokens (target ${targetTokens})`,
    );
    return { tokensAfter, tokensBefore };
  } catch (err) {
    console.warn('[pi-runtime] foldSessionWithoutSummary failed:', err);
    return null;
  }
}

/**
 * Record a model change on the session — emitted by the FE when the
 * user picks a different model via `<ModelPicker />`. Cheap, one
 * `appendModelChange` call. The Pi SDK takes care of the JSONL
 * layout, so this is a one-liner that round-trips through plan 19
 * stage 4 (hydration surfaces model_change as a side-bar entry).
 */
export async function recordModelChange(
  sessionKey: string,
  provider: string,
  modelId: string,
): Promise<boolean> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return false;
  if (!provider || !modelId) return false;
  try {
    const manager = openSessionFile(file);
    manager.appendModelChange(provider, modelId);
    return true;
  } catch (err) {
    console.warn(`[pi-runtime] recordModelChange failed:`, err);
    return false;
  }
}

/**
 * v1.0.32 — Plan 049 follow-up: read the currently bound model's
 * `{provider, modelId, contextWindow}` for a session. Used by the FE
 * token-usage pill to display the real context window instead of the
 * 1M no-info fallback.
 *
 * Strategy (in order):
 *
 *   1. In-memory cache (`_employeeEntries`) — fastest, has the live
 *      `entry.session.model` from `getOrCreateEmployeeSession`. This is
 *      what auto-compact (Plan 047 W3) already reads at line 1721, so
 *      the pill now agrees with the auto-compact engine byte-for-byte.
 *   2. JSONL fallback — when the session file exists but is not
 *      currently loaded (cold start, idle session), walk the entries
 *      backwards and pick the most recent `model_change` row. We do
 *      NOT re-hydrate the SDK session here (expensive + risk of side
 *      effects on prompt time); the model_change entry is the same
 *      authoritative record auto-compact would resolve to on next
 *      `getOrCreateEmployeeSession`.
 *   3. `null` — file gone / never created / no model_change yet.
 *      Endpoint surfaces 404 so the FE keeps the 1M fallback.
 */
export interface SessionModelInfo {
  provider: string;
  modelId: string;
  contextWindow: number;
}

export async function getSessionModelContextWindow(
  sessionKey: string,
): Promise<SessionModelInfo | null> {
  // 1. In-memory cache — same source auto-compact trusts.
  const cached = _employeeEntries.get(sessionKey);
  if (cached?.session.model?.id) {
    const m = cached.session.model;
    if (typeof m.contextWindow === 'number' && m.contextWindow > 0) {
      return {
        provider: m.provider,
        modelId: m.id,
        contextWindow: m.contextWindow,
      };
    }
  }
  // 2. JSONL fallback — walk entries backwards for the latest
  //    `model_change` row. Cheap (one file read) and avoids recreating
  //    the SDK session.
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return null;
  try {
    const manager = openSessionFile(file);
    const entries = manager.getEntries() as Array<{
      type?: string;
      provider?: string;
      modelId?: string;
    }>;
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e?.type === 'model_change' && e.provider && e.modelId) {
        // We have provider + modelId but not the SDK's resolved
        // contextWindow. Resolve via the live pi-ai catalog so the
        // pill matches the auto-compact engine.
        const ctxWindow = await resolveModelContextWindow(e.provider, e.modelId);
        if (ctxWindow && ctxWindow > 0) {
          return { provider: e.provider, modelId: e.modelId, contextWindow: ctxWindow };
        }
        // provider/model known but catalog has no entry (e.g.
        // hand-rolled local model) — surface what we have and let the
        // caller keep the 1M fallback for contextWindow. Returning
        // partial info isn't useful here; the FE falls back cleanly.
        return null;
      }
    }
  } catch (err) {
    console.warn(`[pi-runtime] getSessionModelContextWindow(${sessionKey}) failed:`, err);
  }
  return null;
}

/**
 * Look up a model's `contextWindow` in the live catalog (same source
 * the SDK uses at session.prompt time). Returns `null` if the
 * provider/model id isn't recognized.
 *
 * 2026-09-11 — was `(await import('@earendil-works/pi-ai')).getModels(...)`.
 * pi-ai 0.80.10 exports `getModels` only from the `/compat` subpath, so
 * esbuild resolved the missing named export to `undefined(provider)` in
 * the shipped bundle → TypeError → caught below → `null` → the
 * `GET /api/sessions/:key/model` route answered 404 on *every* poll,
 * for every session, forever (the FE spammed "Failed to load resource:
 * 404 (model)" in the console). Reuse `resolvePinnedModel` instead: it
 * goes through the same `ModelRuntime` the session pin uses, which also
 * knows the synced `models.json` custom providers the static catalog
 * never had. Throws on a catalog miss → null.
 */
async function resolveModelContextWindow(
  provider: string,
  modelId: string,
): Promise<number | null> {
  try {
    const model = await resolvePinnedModel(provider, modelId);
    const cw = model?.contextWindow;
    return typeof cw === 'number' && cw > 0 ? cw : null;
  } catch {
    return null;
  }
}

/** Tree view of a session — for `/tree`. Returns the SDK's tree shape
 *  directly so the FE can render it without remapping. */
export async function getSessionTree(sessionKey: string): Promise<unknown | null> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return null;
  try {
    const manager = openSessionFile(file);
    return manager.getTree();
  } catch (err) {
    console.warn(`[pi-runtime] getSessionTree(${sessionKey}) failed:`, err);
    return null;
  }
}

/** Walk from `fromId` (or root) to the leaf — for `/branch`. */
export async function getSessionBranch(sessionKey: string, fromId?: string): Promise<unknown[]> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return [];
  try {
    const manager = openSessionFile(file);
    return fromId ? manager.getBranch(fromId) : manager.getBranch();
  } catch (err) {
    console.warn(`[pi-runtime] getSessionBranch(${sessionKey}) failed:`, err);
    return [];
  }
}

/**
 * Export a session as a self-contained JSON blob. The Pi SDK doesn't
 * ship an HTML renderer yet (plan 19 §2.5 left this open), so we
 * return the raw entries + metadata — the FE renders the HTML.
 */
export async function exportSession(sessionKey: string): Promise<{
  key: string;
  name?: string;
  entries: unknown[];
} | null> {
  const file = getSessionFile(sessionKey);
  if (!existsSync(file)) return null;
  try {
    const manager = openSessionFile(file);
    const entries = manager.getEntries();
    const info = await SessionManager.list(process.cwd(), getSessionDir());
    const infoEntry = info.find((i) => i.path === file);
    return {
      key: sessionKey,
      name: infoEntry?.name,
      entries,
    };
  } catch (err) {
    console.warn(`[pi-runtime] exportSession(${sessionKey}) failed:`, err);
    return null;
  }
}

// ── v2.18+ Server-side cancel ───────────────────────────────────────────
// Track in-flight prompts so the FE's 停止 button can kill the actual
// Pi SDK session on this server, not just drop the response at the
// gateway. Without this, the model kept generating tokens server-side
// even after the FE aborted its fetch, only stopping when the LLM
// finishReason naturally landed (see screenshot "处理失败: Fetch is
// aborted" + "200 26s" terminal capture).

/** Prompts currently in flight, indexed by sessionKey (e.g. `clawdao:ceo`, `clawdao:employee:alex`). */
const _activePrompts = new Map<string, { abort: () => Promise<void> }>();

/**
 * v1.0.33 / plan 074 W4 —— 停滞看门狗（进程内单例）。
 *
 * ⭐ **只告警，绝不 abort**：深度思考本来就慢，打断会毁掉整个长回合。
 */
let _stallWatchdog: StallWatchdog | null = null;
let _stallTimer: ReturnType<typeof setInterval> | null = null;
/** 上一次看门狗检查的时刻（用于识别「机器睡过」造成的时间跳跃）。 */
let _lastStallTickAt: number | undefined;

/** 取（必要时惰性创建）看门狗实例。 */
function getStallWatchdog(): StallWatchdog {
  if (!_stallWatchdog) {
    const thresholdMs = readStallThresholdFromEnv();
    // 休眠判定阈值 = 检查间隔的 3 倍（且不少于 2 分钟）⇒ 正常的定时节拍绝不会
    // 被误判成「机器睡了」。检查间隔的算法必须与 startStallWatchdog 保持一致。
    const intervalMs = Math.min(60_000, Math.max(5_000, Math.floor(thresholdMs / 4)));
    _stallWatchdog = new StallWatchdog({
      thresholdMs,
      suspendJumpMs: Math.max(120_000, intervalMs * 3),
      onSuspend: ({ jumpMs, affectedTurns }) => {
        if (affectedTurns === 0) return;
        console.warn(
          `[pi-runtime] 检测到系统休眠约 ${Math.round(jumpMs / 60000)} 分钟（${affectedTurns} 个回合在跑）⇒ ` +
            `这段时间不计入停滞等待。若不希望任务被休眠打断，可在「设置 → 任务执行」打开「任务运行时防止系统休眠」。`,
        );
      },
    });
  }
  return _stallWatchdog;
}

/**
 * 启动看门狗的定时检查（幂等，可重复调用）。
 *
 * 每次检查：把「已到告警时刻」的会话通过 bus 发出去 ⇒ FE 显示
 * 「模型仍在思考，已等待 N 分钟」。
 */
export function startStallWatchdog(): void {
  if (_stallTimer) return;
  const threshold = readStallThresholdFromEnv();
  if (threshold <= 0) {
    console.log('[pi-runtime] stall watchdog disabled (CLAWDAO_STALL_THRESHOLD_MS=0)');
    return;
  }
  // 检查间隔取阈值的 1/4（但至少 5 秒、最多 60 秒）⇒ 告警延迟 ≤ 25% 阈值。
  const intervalMs = Math.min(60_000, Math.max(5_000, Math.floor(threshold / 4)));
  _lastStallTickAt = Date.now();
  _stallTimer = setInterval(() => {
    try {
      const now = Date.now();
      // ⭐ v1.0.39 / plan 189 —— 把「上一次检查的时刻」交给看门狗：两次检查之间
      //   若隔了远超定时间隔的时间，说明机器睡过 ⇒ 这段空档不计入「停滞等待」。
      const alerts = getStallWatchdog().collectDueAlerts(now, _lastStallTickAt);
      _lastStallTickAt = now;
      if (alerts.length === 0) return;
      const { busPublish } = require('./ws-bus') as typeof import('./ws-bus');
      for (const a of alerts) {
        busPublish(a.sessionKey, {
          type: 'session.stalled',
          sessionKey: a.sessionKey,
          waitedMs: a.waitedMs,
          turnElapsedMs: a.turnElapsedMs,
          suspendedMs: a.suspendedMs,
          alertCount: a.alertCount,
          thresholdMs: threshold,
          at: new Date().toISOString(),
        } as never);
        // ⭐⭐ v1.0.34 / plan 083 W6-1 —— **E7 落盘**（回合卡死）。
        //
        // ⚠️ 判据：连续 **2 次**停滞告警（plan 083 §2 W1 的 E7）。
        //   一次停滞可能只是「模型在想很久」⇒ 不算异常。
        //
        // ⚠️ 关于 E7 的另一半（「回合没有终态」）：**在 081 之后结构上不可能**
        //   —— 081 的 W2 保证每个回合结束（正常/中止/结算/异常）**必发**一次
        //   `session.turn_end` ⇒ 这条判据已被**消除**，只保留「停滞 ×2」。
        if (a.alertCount >= 2) {
          appendCrashSignal({
            signal: 'E7',
            status: 'stalled',
            payload: {
              alert_count: a.alertCount,
              waited_ms: Math.round(a.waitedMs),
              turn_elapsed_ms: Math.round(a.turnElapsedMs),
              threshold_ms: threshold,
              session_key: a.sessionKey,
            },
          });
        }
      }
      console.log(
        `[pi-runtime] stall watchdog: ${alerts.length} session(s) stalled ` +
          `(${alerts.map((a) => `${a.sessionKey} ${Math.round(a.waitedMs / 1000)}s`).join(', ')})`,
      );
    } catch (err) {
      console.warn('[pi-runtime] stall watchdog check failed:', err);
    }
  }, intervalMs);
  // ⭐ 不要因为这个定时器让进程活不下去（sidecar 要能被正常关闭）
  if (typeof _stallTimer.unref === 'function') _stallTimer.unref();
  console.log(`[pi-runtime] stall watchdog started (threshold ${threshold}ms, check every ${intervalMs}ms)`);
}

/** 停掉看门狗定时器（测试 / 关闭用）。 */
export function stopStallWatchdog(): void {
  if (_stallTimer) {
    clearInterval(_stallTimer);
    _stallTimer = null;
  }
}

/**
 * Register an abort function for the in-flight prompt of `sessionKey`.
 * Called by `promptCeo` / `promptEmployee` right before they await
 * `session.prompt(...)`. The `finally` block calls this with `null` to
 * clear the entry. Re-registering overwrites the previous handle (last
 * in-flight wins), which is the correct behaviour for retried turns.
 *
 * The abort callback is async and `cancelActivePrompt` awaits it
 * (v1.0.27-pi bug 022 — see commit) so that the FE's 停止 button
 * returns to a truly-idle session, not "aborted but LLM still
 * unwinding". Without the await, the FE could re-send a new prompt
 * while `_isAgentRunActive` is still true and get 500'd by the SDK.
 */
/**
 * ⭐ v1.0.33 / fix-26 —— 这个会话**有没有在跑的 prompt**。
 *
 * 空闲回收（`evictIdleEmployeeSessions`）必须先问它：
 * 一个正在跑长回合的会话**不是空闲会话** ⇒ 回收它 = 把在途回合 abort 掉
 * （2026-10-24 实测：30 分钟后「The operation was aborted.」）。
 */
export function hasActivePrompt(sessionKey: string): boolean {
  return _activePrompts.has(sessionKey);
}

export function registerActivePrompt(sessionKey: string, abort: (() => Promise<void>) | null): void {
  if (abort === null) {
    _activePrompts.delete(sessionKey);
  } else {
    _activePrompts.set(sessionKey, { abort });
  }
}

/**
 * Cancel the in-flight prompt for `sessionKey`, if any. Returns true if
 * an abort handle was found and invoked, false otherwise (e.g. the
 * prompt already completed). Safe to call repeatedly — once cleared
 * the entry is gone.
 *
 * v1.0.27-pi bug 022 — awaits the SDK's `session.abort()` (which itself
 * awaits `waitForIdle()`) so the caller can rely on the session being
 * truly idle by the time this Promise resolves. The previous
 * fire-and-forget signature left a race window where the FE re-sent
 * while `_isAgentRunActive` was still true and the SDK rejected with
 * "Agent is already processing...".
 *
 * ⭐⭐⭐ v1.0.36 / plan 145 —— `reason` 是**如实的中止原因**。
 *
 * ⚠️ 旧实现无条件写「回合已被中止（用户点了停止）」⇒ 无论中止来自
 *   **用户点停止**还是**被新的派工取代**，回报文案**一模一样**
 *   ⇒ CEO / 用户把「这单被接管了」误判成「你按了停止」
 *   ⇒ 真机 2026-11-23：两个 CEO 会话互杀 ⇒ 被杀的那单归因成用户操作
 *   ⇒ CEO 得出错误结论（「连续两次都被你手动停掉了」）⇒ 更多派工 ⇒ 继续互杀。
 *   ⇒ 现在：调用方给原因（派工取代 ⇒ 「被新的派工取代」）；不给 ⇒ 仍是
 *   「用户点了停止」（那条路径的**真实**原因）。
 */
export async function cancelActivePrompt(
  sessionKey: string,
  reason?: string,
): Promise<boolean> {
  const handle = _activePrompts.get(sessionKey);
  // ⭐⭐⭐ fix-43 —— **结算**（先于 abort 调用）。
  //
  // ⚠️⚠️⚠️ 真机取证（2026-10-29，CEO 会话 `ceo-1793238429015-5`）：
  //   POST 进来 2 次（10:00:59 / 10:13:31），`promptEmployee returned` 只有 1 次
  //   ⇒ 第二个请求**至今 pending** ⇒ 前端 `await` 永久挂起。
  //
  // ⇒ 根因：**排队进来的那个回合被中止后，没有任何机制把它结算掉**
  //   ⇒ `await session.prompt()` 那个 promise 没人再叫醒。
  //
  // ⇒ 现在：用户点停止 ⇒ 立刻结算该会话上**所有**在途请求
  //   ⇒ 排队中的那个请求**当场返回**（如实说「回合已被中止」）
  //   ⇒ 前端 `finally` 一定会跑 ⇒ 本地状态收敛。
  //
  // ⭐ 结算与 abort 是**两件事**：abort 让 SDK 停，结算让 HTTP 请求返回。
  //   只做前者 ⇒ 请求仍挂着（真机现状）。
  const settled = settleSession(
    sessionKey,
    'aborted',
    reason?.trim() || '回合已被中止（用户点了停止）',
  );
  if (settled > 0) {
    console.log(
      `[pi-runtime] cancelActivePrompt settled ${settled} pending request(s) for ${sessionKey}`,
    );
  }
  if (!handle) return settled > 0;
  // ponytail: drop BEFORE invoking so the in-flight handler's
  // finally-block cleanup sees an empty map and skips the redundant
  // delete call (avoid log noise on concurrent).
  _activePrompts.delete(sessionKey);
  try {
    await handle.abort();
  } catch (err) {
    console.warn(`[pi-runtime] cancelActivePrompt threw for ${sessionKey}:`, err);
  }
  return true;
}

// ── LLM chat ──────────────────────────────────────────────────────────
//
// Unified across all providers via pi-ai. See pi-chat.ts for details.
// pi-runtime no longer carries per-provider HTTP code.

export type { ChatOptions, ChatResult } from './pi-chat';
import { chat as piChat, streamChat as piStreamChat, listProviders as piListProviders, isLocalOpenAIProvider } from './pi-chat';
import type { ChatOptions, ChatResult } from './pi-chat';

/**
 * plan 065 W3.5 — `chat()` 与 `streamChat()` 的**共同前置**。
 *
 * 为什么必须抽出来（而不是各写一份）：下面这段「provider-id 归一化 +
 * apiKey 解析」有 50 多行，其中每一处都带着历史教训（v1.0.25-pi 的
 * `toLowerCase().replace(/\s+/g,'')` 塌陷、分隔符漂移的容错回退、
 * local-OpenAI 的占位 key）。**写成两份必然漂移** —— 一旦只改了 `chat()`
 * 那份，症状就是「流式那条路报 No API key」，而这类缺陷没有任何类型检查
 * 会报错。单一机制：谁调都要先过这里。
 */
async function resolveChatCall(
  options: ChatOptions,
): Promise<{ provider: string; apiKey: string | undefined }> {
  // Lazy init runtime (shared auth.json across CEO/Employee sessions).
  if (!_modelRuntime) _modelRuntime = await createModelRuntime();

  // v1.0.25-pi — provider-id normalization.
  //
  // The previous implementation did `toLowerCase().replace(/\s+/g, '')`,
  // which mangled "Kimi Coding" (display name) into "kimicoding" — a
  // string that exists nowhere in pi-ai's catalog or in auth.json
  // (the real id is "kimi-coding", with a hyphen). Result: every
  // chat call to a multi-word provider failed with "No API key for
  // provider: kimicoding" even when the key was correctly set.
  //
  // The renderer is now expected to send the canonical id (e.g.
  // "kimi-coding"). We lowercase for tolerance but NEVER collapse
  // whitespace — separators in provider ids are meaningful (kebab
  // case "kimi-coding", not "kimicoding"). We also try the original
  // input as a fallback so a stale caller that still passes the
  // display name ("Kimi Coding") can resolve to the same key.
  const normalizedProvider = options.provider.toLowerCase();

  // If caller didn't pass an apiKey, try to resolve one from local stores.
  let apiKey = options.apiKey;
  if (!apiKey && !isLocalOpenAIProvider(normalizedProvider)) {
    for (const candidate of [normalizedProvider, options.provider]) {
      try {
        // v1.0.25-pi Stage 3 — getAuth() replaces getApiKeyForProvider().
        const auth = await _modelRuntime.getAuth(candidate);
        const resolved = auth?.auth.apiKey;
        if (resolved) {
          apiKey = resolved;
          break;
        }
      } catch {
        // ignore — pi-ai will fall back to env vars
      }
    }
  }

  // Tolerant fallback for provider-id separator drift. Different renderer
  // save paths have historically written auth.json keys derived from the
  // display name with different normalization ("Kimi Coding" →
  // "kimicoding" vs the canonical pi-ai id "kimi-coding"). When the exact
  // lookup misses, scan auth.json keys with a canonical comparison
  // (lowercase, strip everything non-alphanumeric) so any separator
  // style matches. Without this, a chat/test call fails with "No API
  // key" even though the user has the key saved under a drifted key.
  if (!apiKey && !isLocalOpenAIProvider(normalizedProvider)) {
    try {
      const all = readAuthJson(resolve(getClawdaoConfigHome(), 'auth.json'));
      const want = normalizedProvider.replace(/[^a-z0-9]/g, '');
      for (const [storedKey, value] of Object.entries(all)) {
        const canonical = storedKey.toLowerCase().replace(/[^a-z0-9]/g, '');
        const entry = value as { key?: unknown } | null;
        if (canonical === want && entry && typeof entry.key === 'string' && entry.key) {
          apiKey = entry.key;
          break;
        }
      }
    } catch {
      // ignore — pi-ai will fall back to env vars
    }
  }

  if (!apiKey && !isLocalOpenAIProvider(normalizedProvider)) {
    console.warn(`[pi-runtime] No apiKey resolved for "${normalizedProvider}" — will try env vars`);
  }

  // Local OpenAI providers (ollama/lmstudio/vllm) don't require an API key,
  // but pi-ai's openai-completions provider still throws if it's undefined.
  // Pass a placeholder so the request reaches the local server.
  if (!apiKey && isLocalOpenAIProvider(normalizedProvider)) {
    apiKey = 'local-placeholder';
  }

  return { provider: normalizedProvider, apiKey };
}

/**
 * Direct LLM chat. Delegates to pi-ai (Anthropic / OpenAI / Google /
 * Mistral / Bedrock / etc.) or to OpenAI-compatible local servers
 * (Ollama / LM Studio / vLLM / custom) via pi-ai's openai-completions API.
 *
 * Provider auth resolution order:
 *   1. options.apiKey (passed from renderer modelRegistry)
 *   2. modelRegistry on disk (~/.clawdao/auth.json)
 *   3. env var via pi-ai's getEnvApiKey (e.g. ANTHROPIC_API_KEY)
 *   4. local-OpenAI providers (ollama / lmstudio) skip auth entirely
 */
export async function chat(options: ChatOptions): Promise<ChatResult> {
  const { provider, apiKey } = await resolveChatCall(options);

  const result = await piChat({ ...options, provider, apiKey });
  if (!result.success) {
    console.error(`[pi-runtime] chat error: provider=${provider}, model=${options.model}, apiKey=${apiKey ? 'yes' : 'NO'}, error=${result.error}`);
  }
  return result;
}

/**
 * plan 065 W3.5 / D8 — 真流式。`onChunk` 每次收到一个增量文本片段。
 *
 * 与 `chat()` 的唯一差别就是传输层：解析、打 key、归一化 provider 全部
 * 共用 `resolveChatCall`。**账本逻辑零改动** —— usage 仍来自 pi-ai 终帧
 * 的 `message.usage`，与非流式同一个来源（G-10 的验收点就是比对这两者）。
 */
export async function streamChat(
  options: ChatOptions,
  onChunk: (delta: string) => void,
): Promise<ChatResult> {
  const { provider, apiKey } = await resolveChatCall(options);

  const result = await piStreamChat({ ...options, provider, apiKey }, onChunk);
  if (!result.success) {
    console.error(`[pi-runtime] streamChat error: provider=${provider}, model=${options.model}, apiKey=${apiKey ? 'yes' : 'NO'}, error=${result.error}`);
  }
  return result;
}

/** List all providers known to pi-ai + the predefined local-OpenAI ones. */
export function listProviders(): ReturnType<typeof piListProviders> {
  return piListProviders();
}

/**
 * Lazily create or return the cached ModelRuntime singleton.
 * Safe to call from any HTTP endpoint before createSession()/chat().
 */
async function getOrInitModelRuntime(): Promise<ModelRuntime> {
  if (!_modelRuntime) {
    _modelRuntime = await createModelRuntime();
  }
  return _modelRuntime;
}

// ── auth CRUD (exposed to HTTP endpoints) ──────────────────────────────
//
// Bug 004-006: `ModelRuntime.setRuntimeApiKey` only updates an in-memory
// `overrides` Map on the wrapped `RuntimeCredentials` — it never touches
// the underlying `AuthStorage`, so auth.json stays empty after every
// save and the key is lost on the next sidecar restart. Bypass the
// wrapper and write auth.json directly via `fs` — matches the SDK's
// on-disk shape (`{ "<provider>": { type: "api_key", key: "<key>" } }`)
// so the next process restart can read it without going through any
// locked wrapper. (Deep imports of `dist/core/auth-storage.js` are
// blocked by the SDK's `exports` map under Bun's ESM resolver, so we
// don't try to reuse the SDK's locked-write path here — single-writer
// sidecar + 0600 chmod is enough for a desktop client.)

function readAuthJson(authPath: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(authPath, 'utf-8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeAuthJson(authPath: string, data: Record<string, unknown>): void {
  writeFileSync(authPath, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 });
  try { chmodSync(authPath, 0o600); } catch { /* best-effort */ }
}

/** Write an apiKey for a provider into auth.json. */
export async function setProviderAuth(provider: string, apiKey: string): Promise<void> {
  ensureClawdaoConfigDir();
  const authPath = resolve(getClawdaoConfigHome(), 'auth.json');
  const current = readAuthJson(authPath);
  current[provider] = { type: 'api_key', key: apiKey };
  writeAuthJson(authPath, current);
  // Bug 004-006 — `RuntimeCredentials` wraps a `FileAuthStorageBackend`
  // whose in-memory `data` cache is loaded once at process start. Even
  // though we wrote the new value to disk, the live ModelRuntime keeps
  // reading from its stale cache. Force a reload of the underlying
  // store so the next `getAuth()` call sees the freshly written key.
  const runtime = await getOrInitModelRuntime();
  // ponytail: the `credentials` field is `private` in ModelRuntime's
  // type, but the runtime field itself is reachable. Drop the override
  // and let refresh() rebuild the snapshot — without a reload the
  // snapshot.auth stays stale from the empty `{}` we loaded at boot.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const creds = (runtime as any).credentials as { store?: { reload?: () => void } } | undefined;
  creds?.store?.reload?.();
  runtime.removeRuntimeApiKey(provider);
  await runtime.refresh();
  logger.info({ provider, path: authPath }, '[pi-runtime] setProviderAuth wrote auth.json');
}

/** List all providers that have credentials stored. */
export async function listProviderAuth(): Promise<Array<{ id: string; hasKey: boolean }>> {
  const runtime = await getOrInitModelRuntime();
  const creds = await runtime.listCredentials();
  return creds.map((c: { providerId: string }) => ({ id: c.providerId, hasKey: true }));
}

/** Get the apiKey for a specific provider. Returns null if not set. */
export async function getProviderAuth(provider: string): Promise<{ provider: string; apiKey: string } | null> {
  ensureClawdaoConfigDir();
  const runtime = await getOrInitModelRuntime();
  const auth = await runtime.getAuth(provider);
  if (!auth?.auth.apiKey) return null;
  return { provider, apiKey: auth.auth.apiKey };
}

/** Delete the credentials for a specific provider. Idempotent. */
export async function deleteProviderAuth(provider: string): Promise<void> {
  ensureClawdaoConfigDir();
  const authPath = resolve(getClawdaoConfigHome(), 'auth.json');
  const current = readAuthJson(authPath);
  delete current[provider];
  writeAuthJson(authPath, current);
  // mirror setProviderAuth — see comment there for why we poke the
  // private store directly instead of waiting for next restart.
  const runtime = await getOrInitModelRuntime();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const creds = (runtime as any).credentials as { store?: { reload?: () => void } } | undefined;
  creds?.store?.reload?.();
  runtime.removeRuntimeApiKey(provider);
  await runtime.refresh();
}

/**
 * Re-read auth.json from disk into the in-memory ModelRuntime. The Bun
 * sidecar only loads credentials at startup, so without this a key the
 * renderer wrote after the sidecar booted would be invisible until
 * restart. Exposed via POST /api/auth/reload.
 */
export function reloadAuthStorage(): void {
  // ModelRuntime is async-only for mutation APIs; refresh() is the
  // closest sync-capable path. Fire-and-forget — the next getAuth call
  // will see the freshly loaded credentials.
  //
  // v1.0.33 / plan 072 B2 —— pi-coding-agent 1.3.0 **移除了** `reloadConfig()`。
  // 替代品是 `refresh()`：它的实现第一步就是
  // `this.config = await ModelConfig.load(this.modelsPath)`（重读 models.json）
  // + `rebuildProviders()`，与 0.80.10 的 `reloadConfig()` 逐字等价
  // （见 pi-coding-agent `dist/core/model-runtime.js`）。
  if (_modelRuntime) {
    void _modelRuntime.refresh();
  }
}

// ── Plan 037-B — models.json config bridge (/api/providers/sync) ───────
//
// models.json is the renderer→sidecar config projection: the renderer's
// model store (store.bin) stays the single source of truth, and every
// entry save/delete pushes the full custom-provider set here so the
// SDK's ModelRuntime sees custom models in its catalog (hot-reloaded
// via `runtime.refresh()` — no sidecar restart needed).
//
// Merge semantics (sync-state diff):
//   - pushed ids overwrite the same-id entry in models.json
//   - ids pushed last time but missing from this push are DELETED
//     (tracked in `models.sync-state.json`, a sidecar-owned file)
//   - ids never pushed (hand-written user entries) are preserved
//
// apiKey is NEVER written here — credentials stay in auth.json
// (0600, written by /api/auth/set).

export interface SyncedProviderModel {
  id: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  contextWindow?: number;
  maxTokens?: number;
  /**
   * ⭐ v1.0.39 / plan 171 D1① —— 「用户没声明窗口」的显式标记（`'unknown'`）。
   *
   * ⚠️ **不写进 `models.json`**（那是 SDK 的 schema 文件）⇒ 只作传输标记。
   */
  contextWindowSource?: 'unknown';
  /**
   * ⭐ 渲染层声明的**输入模态**（从「模型能力标签」翻译而来）。
   *
   * `undefined` = 渲染层没声明（不知道）⇒ 下游继承内置目录真值 / fail-open。
   * 只容许 `text` / `image`（SDK schema 枚举）。
   */
  input?: Array<'text' | 'image'>;
}

export interface SyncedProvider {
  id: string;
  name?: string;
  baseUrl?: string;
  /** Protocol override (entry.api). Per-model `api` wins over this. */
  api?: string;
  /**
   * ⭐ v1.0.39 / plan 171 D1① —— provider 是本地还是远程（渲染层 `ModelEntry.category`）。
   *
   * ⚠️ 只有 `'local'` 会让「未声明窗口」的模型走**保守兜底**；其余（含缺省）
   *    一律按远程处理 ⇒ 与今天逐字一致。
   */
  category?: ProviderKind;
  models: SyncedProviderModel[];
  /**
   * ⭐ v1.0.33 / fix-52 —— 渲染层模型条目 id（`api-llm-…`）。
   * 用来建 `models.aliases.json`：历史落库的 `employees.model_provider`
   * 可能是条目 id ⇒ `resolveProviderRef` 归一成 wire id，免数据迁移。
   */
  entryIds?: string[];
  /** 条目显示名（容忍括号/空格差异）。 */
  names?: string[];
}

export interface SyncModelsOptions {
  /** Override the config home (models.json + sync-state location). Tests
   *  inject a temp dir so the real `~/.clawdao/` is never touched. */
  configHome?: string;
  /** Override the runtime to hot-reload. Tests inject their own
   *  ModelRuntime bound to the temp configHome; when a custom
   *  configHome is given without a runtime, the reload is skipped
   *  (the module singleton is bound to the real models.json). */
  runtime?: ModelRuntime;
  /**
   * v1.0.33 / plan 072 A1 —— 内置目录真值来源（provider + model id →
   * contextWindow / maxTokens）。测试可注入假的。
   *
   * 缺省走**纯内置目录**（见 {@link getBuiltinCatalog}）：必须是未被
   * models.json 污染的那一份，否则被抹掉的真值就再也找不回来了。
   */
  catalog?: BuiltinModelCatalog;
}

/**
 * v1.0.33 / plan 072 A1 —— 内置目录里某个模型的窗口真值。
 */
export interface BuiltinModelCatalog {
  /**
   * 查一个模型的真实元数据；查不到返回 `undefined`。
   *
   * `input` 是该模型在 pi-ai catalog 里**自己声明的输入模态**（如
   * `['text','image']`）—— `syncModelsJson` 用它避免同步把视觉能力
   * 抹掉（见 `pi-chat-utils.resolveSyncedModelInput`）。
   */
  lookup(
    providerId: string,
    modelId: string,
  ): { contextWindow?: number; maxTokens?: number; input?: readonly string[] } | undefined;
}

let _builtinCatalog: BuiltinModelCatalog | null = null;
let _builtinCatalogRuntime: ModelRuntime | null = null;

/**
 * v1.0.33 / plan 072 A1 —— **纯内置目录**。
 *
 * ## 为什么必须单独取一份「干净的」
 *
 * SDK 的合并语义（`core/provider-composer.js::applyModelsJson`）是
 * **整条替换**而不是合并：
 *
 * ```js
 * const existingIndex = models.findIndex(m => m.id === definition.id);
 * if (existingIndex >= 0) models[existingIndex] = model;   // ← 替换
 * ```
 *
 * 而 `modelFromJson`（0.80.10 与 1.3.0 逐字一致）恒用兜底值：
 *
 * ```js
 * contextWindow: definition.contextWindow ?? 128000,
 * maxTokens:     definition.maxTokens   ?? 16384,
 * ```
 *
 * ⇒ 只要某个内置模型被写进 models.json，它的真值（例：
 * `minimax-cn/MiniMax-M3` 的 1,000,000 / 512,000）就被抹成 128,000 /
 * 16,384。**而且下一轮同步已经找不回来了** —— 因为此时 runtime 里的
 * 那份也已经是 128,000 了。
 *
 * 所以继承源必须是一份**没有被 models.json 碰过**的目录：把
 * `modelsPath` 指向一个**不存在的路径**即可（`ModelConfig.load` 对缺失
 * 文件容错），拿到的就是纯内置目录。
 */
export async function getBuiltinCatalog(): Promise<BuiltinModelCatalog> {
  if (_builtinCatalog) return _builtinCatalog;
  if (!_builtinCatalogRuntime) {
    _builtinCatalogRuntime = await ModelRuntime.create({
      // 故意指向一个不存在的路径 —— 加载不到任何自定义 provider，
      // 于是 getModels() 返回的就是**未被 models.json 污染**的内置目录。
      modelsPath: resolve(getClawdaoConfigHome(), '__builtin_catalog__.json'),
    });
  }
  const runtime = _builtinCatalogRuntime;
  _builtinCatalog = {
    lookup(providerId: string, modelId: string) {
      let models: Array<{ id: string; contextWindow?: number; maxTokens?: number; input?: readonly string[] }>;
      try {
        // v1.0.33 / plan 072 A1 —— 1.3.0 的 `getModels()` 返回
        // `readonly Model<Api>[]`，直接断言到窄结构会报 TS2352，先过 `unknown`。
        models = runtime.getModels(providerId) as unknown as Array<{
          id: string;
          contextWindow?: number;
          maxTokens?: number;
          input?: readonly string[];
        }>;
      } catch {
        return undefined;
      }
      const hit = models.find((m) => m?.id === modelId);
      if (!hit) return undefined;
      const out: { contextWindow?: number; maxTokens?: number; input?: readonly string[] } = {};
      if (typeof hit.contextWindow === 'number' && hit.contextWindow > 0) {
        out.contextWindow = hit.contextWindow;
      }
      if (typeof hit.maxTokens === 'number' && hit.maxTokens > 0) {
        out.maxTokens = hit.maxTokens;
      }
      // 真实输入模态真值 —— 供 syncModelsJson 继承（不抹掉视觉能力）。
      if (Array.isArray(hit.input)) out.input = hit.input;
      return Object.keys(out).length ? out : undefined;
    },
  };
  return _builtinCatalog;
}

/** 仅测试用：清掉内置目录缓存。 */
export function _resetBuiltinCatalogForTests(): void {
  _builtinCatalog = null;
  _builtinCatalogRuntime = null;
}

/**
 * Merge the renderer's custom-provider set into models.json and
 * hot-reload the ModelRuntime. Returns the number of pushed providers.
 */
export async function syncModelsJson(
  providers: SyncedProvider[],
  opts?: SyncModelsOptions,
): Promise<{ providers: number }> {
  const configHome = opts?.configHome ?? getClawdaoConfigHome();
  const modelsPath = resolve(configHome, 'models.json');
  const statePath = resolve(configHome, 'models.sync-state.json');
  const catalog = opts?.catalog ?? (await getBuiltinCatalog());

  // Read the existing models.json (missing/invalid → empty).
  let existingProviders: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(modelsPath, 'utf-8'));
    if (parsed && typeof parsed === 'object' && parsed.providers && typeof parsed.providers === 'object') {
      existingProviders = parsed.providers as Record<string, unknown>;
    }
  } catch { /* missing or malformed — start from empty */ }
  const merged: Record<string, unknown> = { ...existingProviders };

  // Read last-push state (missing → empty set).
  let lastSyncedIds: string[] = [];
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'));
    if (Array.isArray(parsed?.providers)) {
      lastSyncedIds = parsed.providers.filter((id: unknown) => typeof id === 'string');
    }
  } catch { /* missing or malformed — no previous push */ }

  // Merge: pushed ids overwrite; ids pushed last time but absent now are
  // deleted; never-pushed (hand-written) ids are preserved.
  //
  // ⚠️ v1.0.33 / fix-13：**空 push 不删除**。
  //
  // 过去 `pushedIds` 为空时，下面那个删除循环会把 `lastSyncedIds` 里的
  // provider **全删掉** ⇒ models.json 被清空 ⇒ sidecar 的模型目录里
  // 再也没有用户自己配的端点/协议 ⇒ 解析落进「目录 miss → 合成兜底」
  // 那条**没有族校验**的路径 ⇒ 混搭 ⇒ 上游 `404 404 page not found`。
  //
  // 而「空 push」在真实运行里**天天发生**：渲染层在 sidecar 就绪那一刻
  // 同步 provider，此时 `loadModelsThunk` 往往还没跑完 ⇒ `entries` 是空的
  // ⇒ 推了一个空集。本机日志实测（2026-10-21）：
  //   15:23:26  POST /api/providers/sync  {'providers': 0}   ← 冷启动，清空目录
  //   15:37:52  LLM 请求失败: 404 404 page not found
  //   15:38:06  POST /api/providers/sync  {'providers': 2}   ← 打开模型管理页，恢复
  //
  // ⇒ **空 = 「我不知道」，不是「全删」。** 真要删，用户在设置页删条目 ⇒
  // 那是一次**非空**的 push（删除由「上次推过、这次没推」的差集表达）。
  const pushedIds = new Set<string>();
  for (const p of providers) {
    if (!p || typeof p.id !== 'string' || !p.id) continue;
    pushedIds.add(p.id);
    const entry: Record<string, unknown> = {};
    if (p.name) entry.name = p.name;
    if (p.baseUrl) entry.baseUrl = p.baseUrl;
    if (p.api) entry.api = p.api;
    // The SDK requires an `api` per model (provider-composer throws
    // otherwise); default to 'openai-completions' — the same default
    // synthesizeModel() uses for OpenAI-compatible endpoints.
    entry.models = (p.models ?? [])
      .filter((m) => m && typeof m.id === 'string' && m.id)
      .map((m) => {
        const def: Record<string, unknown> = { id: m.id };
        if (m.name) def.name = m.name;
        def.api = m.api ?? p.api ?? 'openai-completions';
        if (m.baseUrl) def.baseUrl = m.baseUrl;
        if (typeof m.maxTokens === 'number') def.maxTokens = m.maxTokens;
        // ── ⭐⭐⭐ v1.0.39 / plan 171 D1② —— 窗口解析的**唯一实现** ────
        //
        // 过去这段是「三段 if」散在 `syncModelsJson` 里：
        //   ① 渲染层显式值 → ② 内置目录真值（plan 072 A1）→ ③ 已知模型
        //   窗口真值表（v1.0.35）→ ④ 落 SDK 兜底 `?? 128000`。
        //
        // ⚠️ ④ 对**远程**模型是对的（今天的既有行为），但对**本地**模型是
        // 错的（170 §1.3：本地模型真实窗口常常只有 32k~64k，却被当成 128k
        // ⇒ 请求发出去才 400 ⇒ 170 §3 的「永久卡死」）。
        //
        // ⇒ 现在统一走 `resolveContextWindow()`（`server/context-window.ts`）：
        //   声明 → 内置目录 → 已知模型表 →（本地 ⇒ 保守兜底 / 远程 ⇒ undefined）。
        //   远程的 `undefined` ⇒ SDK 仍兜底 128000 ⇒ **远程逐字不变**。
        //
        // ⚠️ 判据只认「同 id」，**不按「同 api 的别的模型」继承** ——
        // 否则 `MiniMax-M3.1-Flash` 会继承 `MiniMax-M2.7` 的 204,800。
        // ⭐ 2026-12-27 —— 自定义 provider id 与 pi-ai 内置目录名不同
        //   （如 `aliyun` ↔ `qwen-token-plan-cn`）时，按 baseUrl 端点别名补一次查表；
        //   目录仍 miss 的新模型（如 `deepseek-v4.1-flash-1214`）落已知真值表。
        const builtinTruth = lookupBuiltinCatalogTruth(catalog, p.id, m.id, p.baseUrl ?? m.baseUrl);
        const knownTruth = lookupKnownModelWindow(p.id, m.id);
        const resolution = resolveContextWindow({
          declaredContextWindow: m.contextWindow,
          providerKind: p.category,
          builtinContextWindow: builtinTruth?.contextWindow,
          knownContextWindow: knownTruth?.contextWindow,
        });
        if (resolution.contextWindow !== undefined) {
          def.contextWindow = resolution.contextWindow;
        }
        // maxTokens 的继承口径不变（声明 → 内置目录 → 已知模型表）。
        if (def.maxTokens === undefined) {
          const truthMax = builtinTruth?.maxTokens ?? knownTruth?.maxTokens;
          if (typeof truthMax === 'number') def.maxTokens = truthMax;
        }
        // ── ⭐ 输入模态（视觉能力）—— **必须显式写** ─────────────────
        //
        // 过去这里**从不写 `input`**，而 SDK 的 `modelFromJson` 对未声明
        // 的 `input` 兜底 `["text"]` ⇒ 「不知道支不支持图片」被伪造成
        // 「不支持图片」⇒ SDK **静默丢弃**用户附的图片 ⇒ LLM 回复
        // 「我看不到图」。实测：`minimax-cn/MiniMax-M4` 同步后无 `input`
        // 字段 ⇒ 落进这条路径（pi-ai 目录当时还没收录 M4）。
        //
        // 现在：**渲染层声明的真值优先**（用户勾了「图片理解」⇒ 这条模型
        // 就真的能读图），其次内置目录真值（不抹掉视觉能力），都没有才
        // fail-open（不臆断「仅文本」）。完整理由见
        // `pi-chat-utils.resolveSyncedModelInput`。
        const inputResolution = resolveSyncedModelInput({
          declaredInput: m.input,
          builtinInput: builtinTruth?.input,
        });
        def.input = inputResolution.input;
        if (inputResolution.source === 'unknown-fail-open') {
          logger.warn(
            { provider: p.id, model: m.id },
            '[pi-runtime] 模型无输入模态元数据 ⇒ input 落 fail-open ["text","image"]（不臆断「仅文本」，否则 SDK 会静默丢弃图片）',
          );
        }
        return def;
      });
    merged[p.id] = entry;
  }
  // ⚠️ v1.0.33 / fix-13：删除只在**非空 push** 时发生。
  // 空 push = 「我不知道」，不是「全删」（理由见上面 pushedIds 处的注释）。
  if (pushedIds.size > 0) {
    for (const id of lastSyncedIds) {
      if (!pushedIds.has(id)) delete merged[id];
    }
  }

  writeFileSync(modelsPath, JSON.stringify({ providers: merged }, null, 2), 'utf-8');

  // ⭐⭐ v1.0.33 / fix-52 —— **别名表**（entry id / 显示名 → wire provider id）。
  //
  // 为什么不写进 models.json：那份文件是 SDK schema，下面是白名单重建，
  // 未知键会被丢掉；而且别名是 ClawDao 自己的概念，不该污染 SDK 配置。
  // ⇒ 单独 `models.aliases.json`，`server/model-ref.ts` 读它。
  const aliases: Record<string, { entryIds: string[]; names: string[] }> = {};
  for (const p of providers) {
    if (!p || typeof p.id !== 'string' || !p.id) continue;
    const entryIds = Array.isArray(p.entryIds)
      ? p.entryIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const names = [p.name, ...(Array.isArray(p.names) ? p.names : [])].filter(
      (n): n is string => typeof n === 'string' && n.length > 0,
    );
    aliases[p.id] = { entryIds, names };
  }
  // ⚠️ 与 models.json 同一条纪律：**空 push 不覆盖**。
  //   冷启动时渲染层常常先推一个空集；若这里照写，别名表会被清空
  //   ⇒ 存量条目 id 又解析不动了。
  if (pushedIds.size > 0) {
    writeFileSync(
      resolve(configHome, 'models.aliases.json'),
      JSON.stringify({ providers: aliases }, null, 2),
      'utf-8',
    );
  }
  // ⚠️ v1.0.33 / fix-13：空 push **不覆盖** state 文件。
  //
  // state 文件记的是「上一轮推过谁」——删除语义靠它做差集。
  // 空 push 时把它写成 `[]` ⇒ 下一轮**非空** push 就再也算不出差集 ⇒
  // 用户在设置页删掉的 provider 会永远留在 models.json 里。
  // ⇒ 空 push 时保留上一轮的状态（与「空 push 不删除」同一条理由）。
  if (pushedIds.size > 0) {
    writeFileSync(statePath, JSON.stringify({ providers: [...pushedIds] }, null, 2), 'utf-8');
  }

  // Hot-reload so getModel() sees the new entries without a restart.
  //
  // v1.0.33 / plan 072 B2 —— `reloadConfig()` 在 pi-coding-agent 1.3.0
  // 里被移除；`refresh()` 是等价替代（同样先 `ModelConfig.load()` 重读
  // models.json，再 `rebuildProviders()`）。
  if (opts?.runtime) {
    await opts.runtime.refresh();
  } else if (!opts?.configHome) {
    const runtime = await getOrInitModelRuntime();
    await runtime.refresh();
  }
  logger.info({ providers: pushedIds.size, path: modelsPath }, '[pi-runtime] syncModelsJson wrote models.json');
  return { providers: pushedIds.size };
}
// v1.0.10 — Pi-native MCP bridge extension (replaces Rust MCP plugin + browser
// dispatcher autoStart). Spawns stdio MCP servers via Bun.spawn and registers
// each tool via `pi.registerTool()`. See extensions/clawdao-mcp-bridge.ts.
import clawdaoMcpBridgeExtension, { getMcpReady } from './extensions/clawdao-mcp-bridge.js';
// v1.0.10 — web_search execute closure moved into the sidecar so it never
// crosses the HTTP boundary. See extensions/web-search.ts.
import webSearchExtension from './extensions/web-search.js';
// ⭐ v1.0.33 — 生产路径只用 `createApprovalGateExtension(sessionKey)`（per-session）。
// 裸的 default export（全局单槽语义）保留给测试/兼容，不在这里 import。
import { createApprovalGateExtension } from './extensions/approval-gate.js';
// ⭐ plan 197 §19 B 线 / §24 —— computer-use 工具（按轮门控，CLAWDAO_COMPUTER_USE=0 全局熔断）。
import { computerUseExtension } from './extensions/computer-use.js';
import planExtension from './extensions/plan.js';
import { createAskUserQuestionExtension } from './extensions/ask-user-question.js';
import { createSelectTenantExtension } from './extensions/select-tenant.js';
import { createIssueToolsExtension, setIssueToolContext, clearIssueToolContext } from './extensions/issue-tools.js';
// ⭐⭐ v1.0.34 / plan 093 —— 重派时终止上一单所需的三个原语
//   （终止 / 查在途 / 标记被取代）。都从 dispatch-async 拿，避免再造一份。
import {
  listActiveDispatches,
  supersedeDispatchSnapshot,
} from './extensions/dispatch-async.js';
// v1.0.33 / plan 052 §0.2.5 (D-1)：对话式建员工 —— plan 053 三层兜底的 L2 前置
import createEmployeeExtension from './extensions/create-employee.js';
// v1.0.33 / fix-09：install_app —— 应用市场 / URL 导入的原生安装工具。
// ⚠️ 存在的理由：Windows 上没有 POSIX shell、用户也可能没装 Git，
//   让 LLM 自己敲 `git clone` 必然失败（2026-10-20 用户实测）。
//   下载改由桌面端原生命令兜底（有 Git 走 clone，没 Git 走「下载源码包」）。
import installAppExtension from './extensions/install-app.js';
// v1.0.33 — 轮内上下文护栏：工具结果 16KB 截断（把 plan 047 W2 的死代码接进
// 运行时）+ 每次 LLM 调用前的剩余空间检查。详见 extensions/context-guard.ts
// 的文件头（2026-10-20 用户实测「29 步后莫名停止」的根因链）。
import contextGuardExtension from './extensions/context-guard.js';
// v1.0.33 / fix-25 —— 回合级预算 + 强制结论（详见扩展文件头）
import turnBudgetExtension from './extensions/turn-budget.js';
// v1.0.33 / plan 074 W2 —— `load_skill` 工具（技能目录按需加载的兜底入口）
import loadSkillExtension from './extensions/load-skill.js';
// v1.0.33 / plan 075 W6 —— `memory_add`（记忆写入，bus 往返）
import memoryAddExtension from './extensions/memory-add.js';
// ⭐ 2026-11-30 记忆/梦境审计修复 —— `memory_search`（记忆检索 + 梦境候选，bus 往返）
import memorySearchExtension from './extensions/memory-search.js';
// ⭐ v1.0.38 / plan 166 W1-9 —— 空间工具面（与 W1-8 的空间段成对落地）
import spaceToolsExtension from './extensions/space-tools.js';
// ⭐ v1.0.38 / plan 166 §4.29（S2）—— AI 整理走派工会话后的提案提交工具
import spaceTidySubmitExtension from './extensions/space-tidy-submit.js';
import { setApprovalContext, clearApprovalContext, resolveAlwaysApprove } from './approval-state.js';
// v1.0.33 — provider 失败 / 输出截断分类（独立模块，便于单测）
import {
  extractAssistantFailure,
  extractAssistantFailureFromEvents,
  type AssistantFailure,
} from './assistant-failure.js';
// ⭐ v1.0.39 / plan 171 D3 —— 超窗兜底（纯策略：确定性裁剪 + 只重试一次）。
import { runOverflowRetryOnce } from './context-overflow-retry';
// v1.0.33 / fix-26 —— 把「被预算收尾 / 连续授权超时」翻译成可读提示
// v1.0.33 / fix-27 —— ⭐ **key 的选择权在扩展侧**：侧写只交出 session 身份
//   （key + sessionId）⇒ 不可能再挑错 key（详见 turn-budget.ts 文件头「key 契约」）。
import {
  beginUserTurnBudget,
  readLastTurnSpinStop,
  clearTurnBudgetState,
  clearTurnSpinStop,
} from './extensions/turn-budget.js';
// ⭐⭐ v1.0.39 / plan 190 ④ —— **工具耗时台账**（派工回报的「耗时归因」小节）。
import {
  clearToolTiming,
  getToolTimingSummary,
  type ToolTimingSummary,
} from './extensions/tool-timing.js';
// ⭐⭐ v1.0.39 / plan 190 ⑤ —— **网络路径识别与提示**（选错工作目录 ⇒ 当场可见）。
import { networkPathNotice } from './network-path.js';
import { getApprovalTimeoutStreak, resetApprovalTimeoutStreak } from './extensions/approval-gate.js';
import {
  computeActiveToolNames,
  type ThinkingLevel as GatedThinkingLevel,
} from './tool-gating.js';
// v1.0.31 (plan 064) — capability-drift warning builder (pure function,
// unit-tested independently). Imported statically at the top of the
// module to keep ES-module imports hoisted.
import {
  buildCapabilityDriftWarning,
  buildImageInputMismatchWarning,
  isImageInputDropped,
  modelReadsImages,
  type CapabilityDrift,
} from './capability-warning.js';
// ⭐⭐ v1.0.39（用户批注 #4）—— 「已配置密钥的视觉模型」清单：兜底第一名。
import { readConfiguredVisionModels } from './configured-vision-models.js';
// ⭐⭐ v1.0.39 / plan 189 —— 图片处理引擎自检：引擎没加载时图片在进模型前就被丢弃。
import {
  buildImageEngineUnavailableWarning,
  ensureImageEngineChecked,
} from './image-engine-health.js';
// ⭐⭐ v1.0.39 / plan 189 —— 回合运行期间阻止系统空闲休眠（用户可关）。
import { getKeepAwakeHolder } from './power-keeper.js';
// v1.0.10 round 5 — same module lazy-resolved at call time to keep the
// tsc-checked renderer bundle independent of sidecar-only deps.

// ── v1.0.10 round 5 — additional Pi skill discovery paths ────────────────
//
// Pi natively discovers Agent Skills standard SKILL.md files from:
//   ~/.pi/agent/skills/   ~/.agents/skills/   .pi/skills/   .agents/skills/
// We additionally point Pi at ClawDao's curated skill directory so the
// 100+ bundled skills (`apps/desktop/src/skills/`) are loaded by Pi's
// standard discovery without any custom scanning code.
//
// Set `CLAWDAO_PI_NATIVE_SKILLS=0` to fall back to the legacy hardcoded
// dispatcher (Round 5 rollback path defined in ADR-019).
//
// ⭐ v1.0.33 / plan 074 W2：解析规则搬到 `skill-paths.ts`（可单测）。
//  理由与实测依据见该模块文件头 —— 关键是**开发态兜底**：sidecar 的 cwd
//  是 `resources/embedded/agent-server`，`manifest.root/../skills` 在开发态
//  并不存在 ⇒ 185 个内置技能曾对 LLM 完全不可见。
function loadAdditionalSkillPaths(): string[] {
  return resolveSkillPaths();
}

/**
 * Resolve capability ids (from the renderer "能力" dropdown) to on-disk
 * SKILL.md paths so the selected skills can be injected into the per-turn
 * prompt. Pi's discovery controls which skills appear in
 * `<available_skills>`, but nothing tells the LLM which ones the USER
 * picked for this turn — selection previously only fed tool-gating,
 * which is a no-op for the 200+ non-tool skills (the "选了但用不上" bug).
 *
 * Layouts tried per root, in order:
 *   <root>/<id>/SKILL.md   (Pi Agent Skills standard; bundled skills)
 *   <root>/<id>.md         (legacy flat user-skill layout)
 * Plus the project-local root <cwd>/.clawdao/skills/<id>/SKILL.md.
 *
 * Returns one entry per resolved id; ids that match nothing are returned
 * in `missing` so the caller can warn (MCP server ids are expected to
 * miss — they gate tools, not files).
 */
export function resolveSkillFilePaths(
  capabilityIds: string[],
  skillRoots: string[],
  cwd?: string,
): { resolved: Array<{ id: string; path: string }>; missing: string[] } {
  const resolved: Array<{ id: string; path: string }> = [];
  const missing: string[] = [];
  const roots = cwd ? [...skillRoots, resolve(cwd, '.clawdao', 'skills')] : skillRoots;
  for (const rawId of capabilityIds) {
    const id = rawId.replace(/^mcp[:@]/, '').trim();
    if (!id) continue;
    let found: string | null = null;
    for (const root of roots) {
      for (const candidate of [resolve(root, id, 'SKILL.md'), resolve(root, `${id}.md`)]) {
        if (existsSync(candidate)) {
          found = candidate;
          break;
        }
      }
      if (found) break;
    }
    if (found) resolved.push({ id, path: found });
    else missing.push(id);
  }
  return { resolved, missing };
}

/**
 * Build the per-turn prompt block telling the LLM which skills the user
 * explicitly selected for this message and where their SKILL.md files
 * live. Returns '' when nothing resolved (no block appended).
 */
export function buildSelectedSkillsBlock(resolved: Array<{ id: string; path: string }>): string {
  if (resolved.length === 0) return '';
  const lines = resolved.map((r) => `- ${r.id}: ${r.path}`);
  return (
    `\n\n${SELECTED_SKILLS_BLOCK_TITLE}\n` +
    '用户为本轮消息显式选择了以下能力，请优先使用：先用 read 工具加载对应的 SKILL.md 并严格遵循其中的指引，再开始执行。\n' +
    lines.join('\n')
  );
}
