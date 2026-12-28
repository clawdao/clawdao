/**
 * desktop-command.ts — sidecar → 桌面的**双向**命令通道
 *
 * v1.0.33 / plan 052 §0.2.5
 *
 * ⚠️⚠️ **这一版推翻了第一版**：第一版是「sidecar 直接 POST
 * `127.0.0.1:5292/tauri/<cmd>`」。实施期核实发现**这条路根本不存在**：
 * · launcher.ts:1615 的 `/api/tauri/:cmd` 注释说「转发到 5292」，
 *   但 **5292 是 toolbox 端口**（`endpoints/mod.rs` 注释明写
 *   `toolbox(5292)`），Rust 侧**没有任何 `/tauri/` 路由**
 *   （`grep 'route("/tauri'` 零命中）
 * · 即前端 → 5291 → sidecar 这段是通的，但 sidecar → 桌面这段**是断的**；
 *   需要 Rust 的命令会落到 `handleTauriCommandFallback`，
 *   而那个 switch 里只有 skills / 文件读写 / gateway_status 等 6 个
 *   sidecar 能自己做的，**没有 employee_create**
 *
 * ⇒ `create_employee` 走那条路会永远连接失败。
 * 正确做法是 **`ask_user_question` 同构的 ws bus 往返**：
 *   1. sidecar `bus(sessionKey, { kind:'create-employee-request', payload })`
 *   2. 桌面端桥接收到 → 调 Tauri `employee_create` → 回填结果
 *   3. 桌面调 sidecar `/api/desktop-command/result` → resolve 这里的 Promise
 *
 * 教训留档：**「注释说有个代理」≠「代理存在」**。跨进程通道必须
 * grep 到路由定义 + 确认监听端口的归属，不能顺着注释想当然。
 */
/**
 * Lazy bus loader — 与 `ask-user-question.ts` / `auto-compact.ts` **同一模式**。
 *
 * ⚠️ 为什么不用顶层 `import { busPublish }`：ws-bus 在模块初始化期会
 * 建表/订阅，顶层 import 会在它就绪前把扩展拉起来；而且 `require` 能
 * 在 bus 不可用时**优雅降级成 undefined**（bus 挂了要如实报错，
 * 不能让整个 sidecar 起不来）。
 */
type BusPublisher = (topic: string, event: unknown) => void;
function getBus(): BusPublisher | undefined {
  try {
    const mod = require('../ws-bus') as { busPublish: BusPublisher };
    return mod.busPublish;
  } catch {
    return undefined;
  }
}

/** 已确认的提案（只有 `commit` 写得进去，见 create-employee.ts）。 */
export interface EmployeeDraft {
  name: string;
  systemPrompt: string;
  role: string;
  /**
   * ⭐ v1.0.34 —— **职位**（面板显示 `emp.title || emp.role`）。
   *
   * ⚠️ 少了它，列表里显示的是 `role`（'member'）⇒ 员工看着像没资料。
   *   （真机 2026-11-03：「视频导演」落库时 `title` 为空。）
   */
  title?: string;
  roleTitle?: string;
  department?: string;
  icon?: string;
  toolAccess: 'none' | 'read' | 'readwrite';
  isFallback: boolean;
  /**
   * ⭐⭐ **组织归属** —— 决定这个员工**能不能被看见**。
   *
   * ⚠️⚠️ 真机事故（2026-11-03）：这一栏曾**从未被填** ⇒ 桌面端回退成
   *   字面量 `'default'` ⇒ 而组织表里没有这个 id ⇒ 面板按 org 过滤
   *   ⇒ 员工**建成功了但永远不出现**，派工会话还报「员工数据缺失」。
   */
  orgId?: string;
}

export interface DesktopCommandResult {
  ok: boolean;
  id?: string;
  name?: string;
  error?: string;
  /**
   * v1.0.33 / fix-09 —— 安装类命令的附加字段。
   * `method` = `git` | `archive`（克隆 / 下载源码包），`path` = 实际落地目录，
   * `manualDownloadUrl` = 失败时给用户的「自己下载」入口。
   */
  path?: string;
  method?: string;
  errorCode?: string;
  manualDownloadUrl?: string;
  /** ⭐ 2026-11-30 —— 结构化结果的 JSON 字符串（memory_search 往返用）。 */
  data?: string;
}

/**
 * ⭐⭐ v1.0.34 / plan 086 W2 —— 回执字段的**唯一真相源**。
 *
 * ## 为什么需要它（084 §3 #7）
 *
 * 桌面端回填 `/api/desktop-command/result` 时，路由**手抄**了 4 个字段
 * `{ ok, id, name, error }` —— 而 `DesktopCommandResult` 有 **8** 个。
 * `errorCode` / `method` / `path` / `manualDownloadUrl` 全被静默丢掉
 * ⇒ `install_app` 的 `NOT_APPROVED` / `TARGET_NOT_ALLOWED` 分支**永远不命中**，
 *   安装方式文案恒为「下载源码包」，`path` 恒空。
 *
 * ⇒ 现在路由**只**通过 {@link normalizeDesktopCommandResult} 构结果对象，
 *   字段集来自本常量 ⇒ 加字段时必须同时加在这里（守卫把「类型字段集 ==
 *   常量」逐字比对 ⇒ 少一个就红）。
 *
 * ⚠️ **白名单，不是 `...rest`**：回执来自渲染进程 ⇒ 全量透传等于
 *   「渲染进程能往 sidecar 的结果对象里塞任意字段」（plan 086 G-3）。
 */
export const DESKTOP_COMMAND_RESULT_FIELDS = [
  'ok',
  'id',
  'name',
  'error',
  'path',
  'method',
  'errorCode',
  'manualDownloadUrl',
  /**
   * ⭐ 2026-11-30 记忆检索往返 —— 结构化结果以 **JSON 字符串** 承载。
   * 白名单只收 `string` ⇒ 复杂载荷（检索结果数组）序列化后走这里，
   * sidecar 侧 `JSON.parse` 还原。未知字段依旧进不来（G-3 不变）。
   */
  'data',
] as const;

export type DesktopCommandResultField = (typeof DESKTOP_COMMAND_RESULT_FIELDS)[number];

/**
 * 编译期对齐：`DesktopCommandResult` 的键集**必须**等于上面的常量。
 *
 * ⚠️ 这是**类型级**断言 —— 加字段却忘了改常量 ⇒ `tsc` 直接红，
 *   不用等运行时守卫（两道一起上；运行时那份负责抓「常量与实现漂移」）。
 */
type _AssertNever<T extends never> = T;
type _FieldKeysMatch = _AssertNever<
  Exclude<keyof DesktopCommandResult, DesktopCommandResultField> |
    Exclude<DesktopCommandResultField, keyof DesktopCommandResult>
>;

const DESKTOP_COMMAND_RESULT_FIELD_SET: ReadonlySet<string> = new Set(
  DESKTOP_COMMAND_RESULT_FIELDS,
);

/** 是不是一个已声明的回执字段（未知字段一律 false）。 */
export function isDesktopCommandResultField(key: string): boolean {
  return DESKTOP_COMMAND_RESULT_FIELD_SET.has(key);
}

/**
 * 把回执**投影**成 `DesktopCommandResult`（白名单，未知字段丢弃）。
 *
 * - `ok` 缺省为 `true`（保持旧语义：`ok: false` 才是失败）；
 * - 字符串字段只接受 `string`（渲染进程可能传任意 JSON）；
 * - **不**遍历 `input` 的键 ⇒ 未知字段进不来。
 */
export function normalizeDesktopCommandResult(input: unknown): DesktopCommandResult {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {
    ok: raw.ok !== false,
  };
  for (const key of DESKTOP_COMMAND_RESULT_FIELDS) {
    if (key === 'ok') continue;
    const value = raw[key];
    if (typeof value === 'string') out[key] = value;
  }
  return out as unknown as DesktopCommandResult;
}

/** callId → resolver。桌面端回填结果时按 callId 取回。 */
const pending = new Map<
  string,
  {
    resolve: (r: DesktopCommandResult) => void;
    timer: ReturnType<typeof setTimeout>;
    /** ⭐ v1.0.34 / plan 092 W1 —— 回合中止监听器（结算时必须摘掉，否则泄漏）。 */
    onAbort?: () => void;
  }
>();

/** 超时默认 30s：桌面要弹确认、等用户，链路比普通命令慢。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * 桌面端回填入口（由 sidecar 的 HTTP 路由调用）。
 * ⚠️ 幂等：重复提交同一个 callId 直接忽略（桌面可能重试）。
 */
export function submitDesktopCommandResult(
  callId: string,
  result: DesktopCommandResult,
): boolean {
  const entry = pending.get(callId);
  if (!entry) return false;
  pending.delete(callId);
  clearTimeout(entry.timer);
  entry.onAbort?.();
  try {
    entry.resolve(result);
  } catch {
    // resolve 后异常无处可抛，吞掉即可（调用方已拿到结果）
  }
  return true;
}

/** 测试用：当前挂起的 callId 数量（判据「超时后必须清理」）。 */
export function pendingCount(): number {
  return pending.size;
}

/**
 * 请桌面端执行一条命令，返回结果。
 *
 * 失败**抛错**而不是静默返回：工具需要把失败如实告诉 LLM，
 * 让它知道「没建成」而不是以为成功了。
 *
 * ⚠️ v1.0.34 / plan 092 W1 —— 新增 `opts.signal`：**回合被中止时立刻放行**。
 *   背景：建员工提案确认是**等人点按钮**的长阻塞（`PROPOSAL_CONFIRM_TIMEOUT_MS`），
 *   用户点「停止」时如果还傻等，超时前这轮就一直挂着。
 */
export async function requestDesktopCommand(
  sessionKey: string,
  kind: string,
  payload: Record<string, unknown>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  opts?: { signal?: AbortSignal },
): Promise<DesktopCommandResult> {
  const bus = getBus();
  if (!bus) {
    throw new Error(
      'ws bus 不可用 —— 无法与桌面端通信（sidecar 未正确启动）',
    );
  }

  const callId = `dc_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;

  return await new Promise<DesktopCommandResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(callId);
      reject(new Error(`桌面端 ${timeoutMs}ms 内未响应（${kind}）`));
    }, timeoutMs);
    // ⚠️ 先登记再 emit：桌面可能秒回，先 emit 会查不到 entry。
    pending.set(callId, { resolve, timer });

    // ⭐ v1.0.34 / plan 092 W1 —— 回合中止 ⇒ 立刻放行（不等超时）。
    const signal = opts?.signal;
    const onAbort = () => {
      if (!pending.has(callId)) return;
      pending.delete(callId);
      clearTimeout(timer);
      reject(new Error('回合已被中止（用户停止）'));
    };
    if (signal) {
      if (signal.aborted) {
        pending.delete(callId);
        clearTimeout(timer);
        reject(new Error('回合已被中止（用户停止）'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      // 结算时（回填 / 超时 / 抛错）都要摘掉监听器 ⇒ 不泄漏。
      const entry = pending.get(callId);
      if (entry) entry.onAbort = () => signal.removeEventListener('abort', onAbort);
    }

    try {
      bus(sessionKey, { kind, payload: { callId, ...payload } });
    } catch (err) {
      pending.delete(callId);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/* ------------------------------------------------------------------ */
/* 建员工提案确认（v1.0.34 / plan 092 W1）                              */
/* ------------------------------------------------------------------ */

/**
 * ⭐⭐ **提案确认**的 bus 事件 kind。
 *
 * ⚠️ 为什么**必须**与落库请求（`create-employee-request`）分开：
 *   · 落库 = 不可逆副作用；
 *   · 提案 = **只给人看**，什么都不写。
 *   合并成一个事件 ⇒ 「弹窗」与「写库」变成同一个动作 ⇒ 无法做到
 *   「**人点头之前一个字节都不写**」。
 *
 * ⭐ 真相源在 `shared/desktop-command-kinds.ts`（web 侧也用它）
 *   ⇒ 两侧不可能拼出两个不同的名字。
 */
export { CREATE_EMPLOYEE_PROPOSAL_KIND } from '../../shared/desktop-command-kinds';
export { CREATE_EMPLOYEE_REQUEST_KIND } from '../../shared/desktop-command-kinds';
export { PROPOSAL_CONFIRM_TIMEOUT_MS } from '../../shared/desktop-command-kinds';
import {
  CREATE_EMPLOYEE_PROPOSAL_KIND,
  CREATE_EMPLOYEE_REQUEST_KIND,
  PROPOSAL_CONFIRM_TIMEOUT_MS,
} from '../../shared/desktop-command-kinds';

/**
 * 提案确认的等待时长（毫秒）。
 *
 * ⭐ 为什么**不能**沿用 `DEFAULT_TIMEOUT_MS`（30s）：那条超时是为
 *   「桌面执行一条命令」设计的，而提案确认要**等人读完人格描述再点按钮**。
 *   30s 一到就报「桌面端未响应」⇒ 模型以为失败了 ⇒ **重新提案** ⇒
 *   而桌面那边用户其实点了 ⇒ **建出两个同名员工**（真机 2026-11-05 实测）。
 *
 * ⭐ 为什么**不能**沿用工具审批的 60s：那是给「一条命令要不要放行」用的，
 *   用户通常已经知道自己在批准什么；提案是要**读内容**的决策。
 *
 * ⇒ 取 3 分钟：够读完一段人格描述，又不至于让用户干等太久。
 *   （桌面弹窗的自毁时长**由这个值下发** —— 两侧同源，见 plan 085 G3。）
 */

/**
 * 请桌面端弹窗征求用户对**建员工提案**的确认。
 *
 * ⛔ **fail-closed**：超时 / 桌面没接 / 用户拒绝 ⇒ 一律当作「用户没同意」
 *   （返回 `ok: false`），**绝不**当成默许。
 *   （与 `ask_user_question` 的 fail-open 相反 —— 那边超时自动采纳推荐项，
 *   而「建一个不可撤销的员工」不能自动通过。）
 */
export async function requestEmployeeProposalConfirmation(
  sessionKey: string,
  draft: EmployeeDraft,
  opts?: { signal?: AbortSignal },
): Promise<DesktopCommandResult> {
  try {
    return await requestDesktopCommand(
      sessionKey,
      CREATE_EMPLOYEE_PROPOSAL_KIND,
      // ⭐ `timeoutMs` 必须**随载荷下发** ⇒ 桌面弹窗的自毁时长与 sidecar
      //   的等待时长**同源**（plan 085 G3：两端不许各猜一个数）。
      { draft, timeoutMs: PROPOSAL_CONFIRM_TIMEOUT_MS },
      PROPOSAL_CONFIRM_TIMEOUT_MS,
      opts,
    );
  } catch (err) {
    // ⛔ 抛错 = 「没能拿到人的确认」⇒ 调用方必须按「没同意」处理。
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 落库请求的**附加上下文**（v1.0.34 / plan 092 W1）。
 *
 * ⚠️ 为什么单独一个对象而不是塞进 `EmployeeDraft`：
 *   `EmployeeDraft` 是「**要写什么**」，这两个字段是「**谁批的 / 批的是哪一张**」
 *   ⇒ 传输语义 vs 业务语义，混在一起迟早被当成业务字段落库。
 */
export interface CreateEmployeeRequestOptions {
  /**
   * ⭐ `true` = **用户已经在提案弹窗里点过「同意创建」**
   * ⇒ 桌面端**不再弹第二次**确认窗（真机 2026-11-05：同一个弹窗连问两次
   * ⇒ 用户要反复说「同意」）。
   *
   * ⛔ 桌面端的默认值是 `false`（**弹窗**）⇒ 老的 sidecar 配新的桌面
   *   仍然安全（不会静默建人）。
   */
  confirmed?: boolean;
  /**
   * 提案凭据 ⇒ 桌面端用它做**幂等**：同一个 approvalId 重复 commit
   * ⇒ **返回同一个员工**，不再新建（真机 2026-11-05：一次提案建出了
   * 两个同名员工）。
   */
  approvalId?: string;
}

/** 供 create-employee 用的窄封装。 */
export async function createEmployeeViaDesktop(
  sessionKey: string,
  draft: EmployeeDraft,
  opts?: CreateEmployeeRequestOptions,
): Promise<DesktopCommandResult> {
  return await requestDesktopCommand(sessionKey, CREATE_EMPLOYEE_REQUEST_KIND, {
    draft,
    ...(opts?.confirmed ? { confirmed: true } : {}),
    ...(opts?.approvalId ? { approvalId: opts.approvalId } : {}),
  });
}
