/**
 * create-employee — Pi extension registering the `create_employee` tool.
 *
 * v1.0.33 / plan 052 §0.2.5 (D-1 / D-9)
 *
 * ⚠️ **为什么需要它**：plan 053 C-7 的三层兜底里，L2 是「派给兜底员工」。
 * 但兜底员工**不会自己出现** —— 没有这条工具，用户想「加个会装环境的员工」
 * 只能自己去 UI 里手搓 40 个字段，而 CEO 恰恰是那个「知道该加谁」的角色。
 * ⇒ 这条工具是 L2 层的**前置**，不是锦上添花。
 *
 * ⚠️ **为什么必须二次确认**（用户 2026-10-11 拍板 D-1）：
 * 建员工是**不可逆副作用**，且 LLM 对「该建什么员工」的判断可能跑偏。
 * 所以流程是强制两段：`confirm` 提案 → 用户点头 → `commit` 落库。
 * 工具本身**不持有**已确认的提案（避免 LLM 绕过确认直接 commit）。
 *
 * 为什么在 sidecar 而不在桌面端（与 plan.ts 同理）：
 * Pi 0.80+ 在 sidecar 内执行工具（`execute()` 闭包无法跨 JSON 序列化），
 * 所以 LLM 能调的**任何**工具都必须在这里 `pi.registerTool()`。
 *
 * 落地路径：sidecar → `POST /api/tauri/:cmd` → 桌面 Rust → `employee_create`。
 * 该代理已存在于 `launcher.ts:1615`（Tauri 模式下转发到 127.0.0.1:5292）。
 *
 * @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2.5
 * @see docs/plans/v1/v1.0.32/53-ceo-orchestration-real.md §0.2（C-7 L2）
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
// ⚠️ v1.0.33：第一版走的是「sidecar → 127.0.0.1:5292/tauri/<cmd>」，
//   实施期核实发现**那条路不存在**（5292 是 toolbox 端口，Rust 侧无 /tauri 路由）。
//   现改为 ws bus 往返，与 ask_user_question 同构 —— 详见 desktop-command.ts 头注。
import { createEmployeeViaDesktop, requestEmployeeProposalConfirmation, type EmployeeDraft } from "./desktop-command";
import { resolveAskPublishTopic } from "./ask-user-question";
// ⭐⭐ v1.0.34 —— **组织归属**的解析（真机事故 2026-11-03 的根因修复）。
import { readRoster, type RosterEmployee } from "./employee-roster";
import { resolveSourceProfile } from "./dispatch-to-employee";
import { resolveOwnerIdOf } from "../session-identity";
import { getMainDb } from "../db";

export const CREATE_EMPLOYEE_TOOL_NAME = "create_employee";

/** 确认提案的存活时间：过期的提案宁可让 LLM 重新提一次，
 *  也不要拿一个半小时前的意图去建人。 */
const PROPOSAL_TTL_MS = 10 * 60 * 1000;

interface Proposal {
  name: string;
  systemPrompt: string;
  role: string;
  roleTitle?: string;
  department?: string;
  icon?: string;
  toolAccess: 'none' | 'read' | 'readwrite';
  isFallback: boolean;
  /**
   * ⭐⭐ v1.0.34 / plan 092 W1 —— **提案阶段就定下来的组织归属**。
   *
   * 为什么必须**在提案阶段**解析（而不是 commit 阶段）：
   *   · 用户在弹窗里看到的必须是「这个员工会落到哪个组织」
   *     （真机 2026-11-03：员工落进悬空组织 ⇒ 建成了却永远看不见）；
   *   · 人点头之后，组织**不许再变** ⇒ 弹窗里看到的 = 最终落地的。
   */
  orgId?: string;
  createdAt: number;
}

/**
 * 已确认的提案。**只有用户在弹窗里点头之后才写得进去** ——
 * LLM 想建人必须先走 `confirm`（弹窗给用户看），拿不到 approvalId。
 *
 * ⚠️ v1.0.34 / plan 092 W1 —— 这条闸门**以前是假的**：
 *   老实现把提案在 `confirm` 阶段就写进本 Map ⇒ 模型 confirm 完可以**立刻**
 *   commit ⇒ **用户根本没确认过**也能建人（D-1 的确认形同虚设）。
 *   ⇒ 现在 `confirm` 阶段会**等桌面弹窗回执**，人点头才 `approved.set(...)`。
 */
const approved = new Map<string, Proposal>();

function purgeExpired(now: number) {
  for (const [id, p] of approved) {
    if (now - p.createdAt > PROPOSAL_TTL_MS) approved.delete(id);
  }
}

function text(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  return t.length > 0 ? t : undefined;
}

/**
 * 取本轮的 bus topic。
 * ⭐ 必须与 ask_user_question 用**同一套**解析（approval-state 的 entry.key
 * 优先，再 ctx.sessionKey）—— 否则事件会发到没人订阅的 topic 上，
 * 表现就是「桌面永远收不到」（AGENTS.md 硬约束：会话 key 必须对齐磁盘真值）。
 */
function sessionKeyOf(ctx: unknown, ownSessionKey?: string): string {
  // ⭐⭐ v1.0.34 / plan 093 —— **只用**本扩展实例自己的 sessionKey。
  // ⛔ 旧写法还有 `getApprovalContext()`（**无参**）⇒ 「最近活跃会话」
  //   ⇒ 并发时可能指向**别的**会话 ⇒ 建人请求发到别人的 topic
  //   ⇒ 桌面端永远收不到（真机 2026-11-06 的同族事故）。
  // ⇒ 现在这条「认错会话」的路**彻底封死**（守卫 G5）。
  return resolveAskPublishTopic(
    ownSessionKey,
    (ctx as { sessionKey?: string } | undefined)?.sessionKey,
  );
}

/**
 * ⛔ **悬空组织 id** —— 历史包袱：桌面端曾用它当「组织未知」的占位值。
 *
 * ⚠️ 它在 `organizations` 表里**不存在** ⇒ 员工被面板按 org 过滤掉 ⇒
 *   「建成功了但永远看不见」（真机 2026-11-03 的「视频导演」）。
 * ⇒ 本模块**只把它当「无效值」识别**，绝不再写它。
 */
export const INVALID_ORG_ID = 'default';

/**
 * ⭐⭐ 建员工的**组织归属**解析（纯函数 ⇒ 可单测 + 可做 ABAB 变异）。
 *
 * ## 为什么必须有它（真机事故 2026-11-03）
 *
 * CEO 用 `create_employee` 建出「视频导演」后：
 *   · 落库成功（`employees` 表里确实有那一行）；
 *   · 但 `org_id` 被写成字面量 `'default'`（组织表里没有这个 id）；
 *   · ⇒ 员工面板（`employee_list` 按 org 过滤）**永远不显示它**；
 *   · ⇒ CEO 派给它的会话报「该会话的员工数据缺失，无法发送消息」。
 *
 * ⇒ 从用户视角 =「一键新建失败了」，实际是**建成功了但落在组织之外**。
 *
 * ## 判定顺序（**唯一**的一份）
 *
 * 1. **会话归属人所在组织** —— CEO 会话 ⇒ CEO 真身那条 `role='director'` 的行
 *    （`resolveSourceProfile` 是「CEO 真身」的**唯一真相源**，见 fix-38）；
 * 2. **库里只有一个组织** ⇒ 它就是唯一的归属；
 * 3. 都拿不到 ⇒ `undefined` ⇒ 桌面端再兜底（当前组织）⇒ 仍拿不到就**报错**。
 *
 * ⛔ 任何情况下都**不返回** `'default'` —— 悬空组织 = 隐形员工。
 */
export function resolveCreateEmployeeOrgId(opts: {
  ownerId: string | null | undefined;
  roster: readonly RosterEmployee[];
  orgIds: readonly string[];
}): string | undefined {
  const source = resolveSourceProfile(opts.roster, opts.ownerId);
  const fromOwner = (source?.orgId ?? '').trim();
  if (fromOwner && fromOwner !== INVALID_ORG_ID) return fromOwner;
  const unique = opts.orgIds
    .map((id) => (id ?? '').trim())
    .filter((id) => id.length > 0 && id !== INVALID_ORG_ID);
  if (unique.length === 1) return unique[0];
  return undefined;
}

/** 组织 id 列表（只读；读不到就当没有 ⇒ 交给上层兜底）。 */
function readOrgIds(): string[] {
  try {
    const rows = getMainDb()
      .prepare('SELECT id FROM organizations ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => String(r.id ?? ''));
  } catch (err) {
    console.warn('[create-employee] failed to read organizations:', err);
    return [];
  }
}

/**
 * ⭐ 生产实现：从**数据库**解析组织归属（侧写是 `clawdao.db` 的主人）。
 */
function defaultOrgResolver(sessionKey: string): string | undefined {
  return resolveCreateEmployeeOrgId({
    ownerId: resolveOwnerIdOf(sessionKey),
    roster: readRoster(),
    orgIds: readOrgIds(),
  });
}

/**
 * ⭐⭐ 测试注入点（与 {@link __setCreateEmployeeImpl} 同一套路）。
 *
 * 为什么要它：默认实现会**读真机数据库** ⇒ 单测既不确定（读到用户真实花名册）
 * 也不干净（测试不该碰用户数据）⇒ 断言必须能完全脱离 DB。
 */
let orgResolverImpl = defaultOrgResolver;
export function __setOrgResolver(fn: typeof defaultOrgResolver): void {
  orgResolverImpl = fn;
}
export function __resetOrgResolver(): void {
  orgResolverImpl = defaultOrgResolver;
}

/**
 * ⭐ 测试注入点：`desktop-command` 的实现被换成 spy。
 * bun:test 没有 vi.mock 的模块替换能力（也不该依赖它），
 * 所以这里保留一个可覆盖的间接层 —— 生产走真实实现，
 * 单测只需改这一个函数引用。
 */
let createImpl = createEmployeeViaDesktop;
export function __setCreateEmployeeImpl(
  fn: typeof createEmployeeViaDesktop,
): void {
  createImpl = fn;
}
export function __resetCreateEmployeeImpl(): void {
  createImpl = createEmployeeViaDesktop;
}

/**
 * ⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认**通道的注入点。
 *
 * ⚠️ 为什么必须有它：默认实现会**真的往桌面发 bus 事件并等回执**
 *   ⇒ 单测里会一直挂到超时（3 分钟）⇒ 必须能替换掉。
 *   （与 {@link __setCreateEmployeeImpl} 同一套路：换的是**依赖**不是模块。）
 */
type ProposalConfirmImpl = typeof requestEmployeeProposalConfirmation;
let proposalConfirmImpl: ProposalConfirmImpl = requestEmployeeProposalConfirmation;
export function __setProposalConfirmImpl(fn: ProposalConfirmImpl): void {
  proposalConfirmImpl = fn;
}
export function __resetProposalConfirmImpl(): void {
  proposalConfirmImpl = requestEmployeeProposalConfirmation;
}

/**
 * v1.0.33 / plan 072 B2 —— 工具结果的统一形状。
 *
 * pi-coding-agent 1.3.0 的 `AgentToolResult` 要求 `{ content, details }`
 * （`content` 是给模型看的，`details` 是给 UI / 程序化调用方看的）。
 * 1.3.0 还**新增**了 `isError?` —— 「不抛异常、但把这次结果标成错误」。
 *
 * 本文件原先用的是 0.80.x 时代遗留的 `{ text, isError }`（仓库里其它扩展
 * —— web-search / plan / ask_user_question —— 早就是 `{content, details}`
 * 形状了，只有这一个是异类）。1.3.0 的类型检查直接把它判红。
 *
 * 归一化成仓库既有范式，语义不变：模型看到的文本一字不改。
 */
function toolResult(
  text: string,
  isError = false,
): {
  content: Array<{ type: 'text'; text: string }>;
  details: { error: boolean };
  isError: boolean;
} {
  return {
    content: [{ type: 'text', text }],
    details: { error: isError },
    // ⭐ 1.3.0 的 agent-loop 读**顶层** `result.isError`
    // （`dist/agent-loop.js:582`：`isError: result.isError === true`）——
    // 这是「不抛异常、但把这次结果标成错误」的规范位置。
    // `details.error` 一并带上，给 UI / 程序化调用方读。
    isError,
  };
}

export default function createEmployeeExtension(
  pi: ExtensionAPI,
  /**
   * ⭐⭐ v1.0.34 / plan 093 —— 本扩展实例所属会话的 bus topic。
   * 生产路径由 pi-runtime 传进来 ⇒ 闭包捕获 ⇒ 不会认错会话。
   */
  ownSessionKey?: string,
) {
  pi.registerTool({
    name: CREATE_EMPLOYEE_TOOL_NAME,
    label: "Create Employee",
    description:
      "创建一个数字员工。**必须两步**：先调用 mode='confirm' 提案 —— " +
      "**这一步桌面会真的弹窗（确认窗）给用户看提案内容**（工具会一直等用户点「同意创建」）；" +
      "用户同意后拿到的 approvalId 再调用 mode='commit' 落库。" +
      "不可逆操作，所以没有确认就不要建。" +
      "当用户要某种能力而名册里没有对应员工时用这个（例如「加个会装环境的员工」），" +
      "而不是给用户写说明书。",
    promptSnippet: "create_employee · 新建数字员工（两段式：提案→弹窗确认→落库）",
    parameters: Type.Object({
      mode: Type.String({
        enum: ['confirm', 'commit'],
        description:
          "confirm = 提案并**弹窗**征求用户确认（会阻塞到用户点同意/取消）；" +
          "commit = 用 approvalId 真正落库",
      }),
      approvalId: Type.Optional(
        Type.String({
          description:
            "confirm 阶段**用户点了「同意创建」之后**返回的确认凭据，commit 阶段必填",
        }),
      ),
      name: Type.Optional(Type.String({ description: "员工名称（confirm 阶段必填）" })),
      systemPrompt: Type.Optional(
        Type.String({
          description:
            "系统提示词/人格描述 —— **这个员工能力的真正来源**。" +
            "写清楚他会做什么、用什么工具、遇到该动手的事要直接动手。" +
            "CEO 派工时读的就是它，务必具体。",
        }),
      ),
      title: Type.Optional(Type.String({ description: "职位，如「环境工程师」" })),
      department: Type.Optional(Type.String({ description: "部门，如「技术部」" })),
      icon: Type.Optional(Type.String({ description: "emoji 图标" })),
      toolAccess: Type.Optional(
        Type.String({
          enum: ['none', 'read', 'readwrite'],
          description:
            "工具权限。默认 readwrite（新员工开箱即用）。" +
            "只有纯文案类员工才设 none —— 兜底员工必须 readwrite，否则它接不了安装这类活。",
        }),
      ),
      isFallback: Type.Optional(
        Type.Boolean({
          description:
            "是否设为兜底员工（无精确匹配时由它接单）。全局至多 1 名。",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      const raw = (params ?? {}) as Record<string, unknown>;
      const mode = raw.mode === 'commit' ? 'commit' : 'confirm';
      const now = Date.now();
      purgeExpired(now);

      // ── commit：真正落库 ──
      if (mode === 'commit') {
        const approvalId = text(raw.approvalId);
        if (!approvalId) {
          return toolResult(
            'commit 阶段必须带 approvalId。请先调用 mode="confirm" 让用户确认，' +
              '拿到 approvalId 后再 commit。',
            true,
          );
        }
        const proposal = approved.get(approvalId);
        if (!proposal) {
          return toolResult(
            '这个 approvalId 无效或已过期（提案有效期 10 分钟）。' +
              '请重新调用 mode="confirm" 提案。',
            true,
          );
        }
        // 一次性消费：同一个 approvalId 不可重复建人
        approved.delete(approvalId);

        try {
          const sessionKey = sessionKeyOf(_ctx, ownSessionKey);
          // ⭐⭐ 组织归属（真机 2026-11-03 的根因）：侧写是**数据库的主人**
          //   ⇒ 组织的真相源就在这里（桌面的「当前组织」只是 UI 状态）。
          //   ⚠️ v1.0.34 / plan 092 W1：**优先用提案阶段定下的那个**
          //   （用户在弹窗里看到的就是它 ⇒ 人点头之后不许再变）。
          const orgId = proposal.orgId ?? orgResolverImpl(sessionKey);
          const draft: EmployeeDraft = {
            name: proposal.name,
            systemPrompt: proposal.systemPrompt,
            role: proposal.role,
            // ⭐ 职位（面板显示 `emp.title || emp.role`）—— 少了它列表显示 'member'
            title: proposal.roleTitle ?? proposal.name,
            roleTitle: proposal.roleTitle ?? proposal.name,
            department: proposal.department,
            icon: proposal.icon,
            toolAccess: proposal.toolAccess,
            isFallback: proposal.isFallback,
            // ⭐⭐ 组织归属 —— 少了它员工建成了却**不在任何组织里** ⇒ 看不见
            ...(orgId ? { orgId } : {}),
          };
          // ⭐ v1.0.34 / plan 092 W1 —— `confirmed: true` = **人已经在提案弹窗里
          //   点过「同意创建」** ⇒ 桌面端**不再弹第二次**（真机 2026-11-05：
          //   用户被同一个弹窗连问两次 ⇒ 「反复同意」的体验灾难）。
          //   ⚠️ 桌面端的默认值是 `false`（弹窗）⇒ 老 sidecar 配新桌面仍然安全。
          //   `approvalId` 传给桌面做**幂等**（同一个提案重复 commit ⇒ 同一个员工）。
          const res = await createImpl(sessionKey, draft, {
            confirmed: true,
            approvalId,
          });
          if (!res.ok) {
            return toolResult(`创建失败：${res.error ?? '未知错误'}`, true);
          }
          const id = res.id ?? '（未知 id）';
          return toolResult(
            `已创建员工「${proposal.name}」（ID: ${id}）。\n` +
              (orgId ? '他已加入你当前所在的组织，在员工面板里可以直接看到。\n' : '') +
              (proposal.isFallback ? '它已被设为兜底员工，CEO 在没有精确匹配时会派给它。\n' : '') +
              '现在可以把活派给它了。',
          );
        } catch (err) {
          return toolResult(
            `创建失败：${err instanceof Error ? err.message : String(err)}`,
            true,
          );
        }
      }

      // ── confirm：校验 + 提案 ──
      const name = text(raw.name);
      const systemPrompt = text(raw.systemPrompt);
      if (!name) {
        return toolResult('缺少 name —— 员工必须有名字。', true);
      }
      if (!systemPrompt) {
        return toolResult(
          '缺少 systemPrompt —— 它是这个员工能力的真正来源（CEO 靠它判断能不能派活）。' +
            '请写清楚他会做什么、用什么工具。',
          true,
        );
      }
      const toolAccess = (['none', 'read', 'readwrite'] as const).includes(
        raw.toolAccess as any,
      )
        ? (raw.toolAccess as 'none' | 'read' | 'readwrite')
        : 'readwrite';
      const isFallback = raw.isFallback === true;
      // ⚠️ 自检：兜底员工必须能执行命令，否则它接不了「装环境」这类活
      if (isFallback && toolAccess !== 'readwrite') {
        return toolResult(
          '兜底员工必须具备 readwrite 权限 —— 它存在的意义就是接没人干的活，' +
            '不能执行命令的兜底员工会重演「CEO 退化成写说明书」那个问题。',
          true,
        );
      }

      const sessionKey = sessionKeyOf(_ctx, ownSessionKey);
      // ⭐⭐ 组织归属 —— **在提案阶段就定下来**（v1.0.34 / plan 092 W1）：
      //   弹窗里必须显示「他会落到哪个组织」，而且人点头之后**不许再变**
      //   （真机 2026-11-03：落进悬空组织 ⇒ 建成了却永远看不见）。
      const orgId = orgResolverImpl(sessionKey);

      const proposal: Proposal = {
        name,
        systemPrompt,
        role: 'member',
        roleTitle: text(raw.title),
        department: text(raw.department),
        icon: text(raw.icon),
        toolAccess,
        isFallback,
        ...(orgId ? { orgId } : {}),
        createdAt: now,
      };

      const preview = [
        `名称：${name}`,
        proposal.roleTitle ? `职位：${proposal.roleTitle}` : '',
        proposal.department ? `部门：${proposal.department}` : '',
        `工具权限：${toolAccess}`,
        isFallback ? '兜底员工：是（无精确匹配时由它接单）' : '',
        '',
        '人格描述：',
        systemPrompt,
      ]
        .filter(Boolean)
        .join('\n');

      // ── ⭐⭐ 二次确认：**真的弹窗问人**（真机 2026-11-05 的根因修复）──
      //
      // ⚠️⚠️ 老实现：confirm 阶段**什么都不弹**，只把 approvalId 写进内存
      //   并在工具输出里宣称「已向用户展示以下创建提案」⇒
      //   模型据此对用户说「请在弹窗里确认同意一次」⇒ **弹窗永远不会出现**
      //   ⇒ 用户只能反复在对话里说「同意」（真机截图 2026-11-05）。
      //
      // ⇒ 现在：confirm 阶段**阻塞**等桌面弹窗回执；**人点头之后**才发放
      //   approvalId ⇒ ① 模型说的「弹窗」是真的；② D-1 的确认闸门第一次
      //   真的生效（老实现里 token 在提案时就发了，模型可以绕过用户）。
      const draftForDialog: EmployeeDraft = {
        name,
        systemPrompt,
        role: 'member',
        title: proposal.roleTitle ?? name,
        roleTitle: proposal.roleTitle,
        department: proposal.department,
        icon: proposal.icon,
        toolAccess,
        isFallback,
        ...(orgId ? { orgId } : {}),
      };
      const confirmation = await proposalConfirmImpl(sessionKey, draftForDialog, {
        signal,
      });
      if (!confirmation.ok) {
        // ⛔ fail-closed：用户没点头 ⇒ **不发 approvalId** ⇒ 模型没法 commit。
        return toolResult(
          '用户没有确认这个创建提案（已取消或超时）—— **不要**再调用 commit。' +
            (confirmation.error ? `（原因：${confirmation.error}）` : '') +
            '如果用户改主意要建，请重新调用 mode="confirm"（会再弹一次确认窗）。',
          true,
        );
      }

      const approvalId = `emp_${now.toString(36)}_${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      // ⭐ 只有**人点头之后**才写进来 ⇒ approvalId = 「人已确认」的凭据。
      approved.set(approvalId, proposal);

      return toolResult(
        `用户已在确认弹窗里同意创建「${name}」。提案内容：\n${preview}\n\n` +
          `现在用 mode="commit" + approvalId="${approvalId}" 落库（这一步才真的写库）。`,
      );
    },
  });
}