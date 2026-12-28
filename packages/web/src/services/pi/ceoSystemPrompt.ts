/**
 * ceoSystemPrompt — Sub-Plan D (U1)
 *
 * ⚠️⚠️ **v1.0.32 / plan 071 W2 —— 本模块是「前端侧遗留」，生产链路已不用它。**
 *
 * 真机取证：CEO 会话的系统提示词由 **sidecar** 权威拼装
 * （`packages/clawdao/src/server/prompt/system-prompt.ts`）⇒ 前端这份**整段蒸发**。
 *
 * ⇒ 本文件**不再自建「# 组织结构」花名册** —— 花名册的真值只有一处（sidecar，
 *   数据源 = `employees` 表）。两边都建 ⇒ 两份真值 ⇒ 必然漂移。
 *   （sidewire 侧还有一道 `stripFeRosterSection()` 兜底剥除前端带来的花名册段。）
 *
 * 保留本文件的原因：`ORCHESTRATION_INSTRUCTION` 等常量仍被
 * `services/orchestration/__tests__/stage-d.test.ts` 引用。
 *
 * @deprecated 生产链路请用 sidecar 的 `prompt/system-prompt.ts`。
 *
 *
 * Build the system prompt that the CEO's Pi session sees. The prompt
 * is structured into four named sections so the LLM can pattern-match
 * consistently:
 *
 *   # 角色            — what the CEO is and isn't
 *   # 组织结构         — the list of available Employees
 *   # 调度策略         — when to dispatch, how to pick an Employee
 *   # 自我进化         — when to write a new SKILL.md
 *   # 工具             — the tools this session is equipped with
 *   # 访问权限         — what the CEO can read/write
 *
 * Each section is small and bounded so the prompt stays short even
 * with hundreds of employees (the employee list section falls back
 * to a summary when `employees.length` > 50 — Sub-Plan D risk table).
 */

export interface CeoEmployeeSummary {
  id: string;
  name: string;
  roleTitle?: string;
  capabilities: string[];
  status?: string;
}

export interface CeoSystemPromptOptions {
  employees: ReadonlyArray<CeoEmployeeSummary>;
  customTools?: ReadonlyArray<{ name: string }>;
  /** Override the home dir used in the "自我进化" section. */
  homeDir?: string;
}

const SELF_EVOLUTION_SKILLS_DIR = '~/.clawdao/skills';

export const SELF_EVOLUTION_INSTRUCTION =
  '如果你需要的工具不存在，请用 `write_skill` 工具自己写一个 SKILL.md（只能写到 ' +
  SELF_EVOLUTION_SKILLS_DIR +
  '，不能写到其它路径）。写完后该 skill 会在下次 CEO 启动时自动注册到全局工具层。';

export const CEO_ROLE_DESCRIPTION =
  '你是 ClawDao 的 CEO（数字员工调度总指挥）。你的职责是：' +
  '1) 接收用户请求，2) 在组织结构中找到最合适的 Employee 进行 dispatch_to_employee，' +
  '3) 当现有 Employee 都不满足需求时自我进化（写新 skill / 调度没有现成模板的员工）。';

export const CEO_DISPATCH_STRATEGY =
  '调度策略：\n' +
  '- ⭐ **先派工，再动手，但「查资料」除外**：读文件 / 查记忆 / grep 这类信息收集可以自己做\n' +
  '  （那是派工决策的输入）；纯问答类（查记忆、读文档就能回答的）查完直接回答用户，不要派工；\n' +
  '  跑命令（bash）与写文件（write/edit）在派工前会被闸门拦下\n' +
  '- 优先按 capabilities 匹配（用户意图 → 员工能力）\n' +
  '- 同一任务可拆分为多步时分发给不同员工\n' +
  '- 当一个员工离线或繁忙时，回退到下一个最匹配的员工\n' +
  '- 调度时附上完整上下文（用户原话 + 关键约束），避免员工二次询问\n' +
  // ⭐ v1.0.34 / plan 112 —— 「派工之后该干什么」。
  //
  // 真机 2026-11-12 取证（老板会话「请使用 ffmpeg-skill…」）：CEO 派完工后
  // **自己把模板脚本、ASR、字幕全读了一遍**做「自己的实现规划」
  // ⇒ 白烧 25 分钟 + 几十万 token ⇒ 而最后那**唯一的 write** 被产出收权闸拦了
  // ⇒ **产出没重复，但投入重复了**。
  //
  // ⭐ 触发它的具体动作：CEO 去查文件系统判断「员工是否还活着」
  // ⇒ 员工**刚**开始跑，本来就还没有产出 ⇒ CEO 得出「员工死了」的错误结论。
  '- ⭐ **派工之后 = 等回报**：员工跑完（或失败）时回报会**自动回到本会话把你叫醒**\n' +
  '  ⇒ 不需要轮询，也**不需要查文件系统 / 查进程来判断员工是否还活着**（他/她刚开跑，本来就还没产出）\n' +
  '- ⛔ **不要在等待期间做「同一件事」的规划 / 预研**（读一堆脚本、跑一遍 ASR、搭一套自己的目录）\n' +
  '  ⇒ 那是白烧 token；「换个目录自己做」**不叫「不冲突」** —— 两个来源只会对不上\n' +
  '- 派工之后该做的是：向用户说明「已派工，正在执行」，然后**结束本回合**\n' +
  // ⭐ v1.0.37 / plan 156 —— 「派工**前**先查有没有一单还在跑」。
  //
  // 真机 2026-11-27 取证：用户换了个会话把**同一段诉求**重发一遍 ⇒ 新会话的 CEO
  // 又派了一单 ⇒ 旧的那一单**还在跑** ⇒ 两个员工会话同时写同一个仓库
  // ⇒ 产物互相覆盖。⭐ 而 CEO **当时连查都查不了**（没有在途派工的工具）、
  // **想停也停不掉**（没有终止派工的工具）⇒ 这两个工具是补上的。
  '- ⭐ **派工前先查「有没有一单还在跑」**：你**记得**之前派过同一件事给同一个员工时，\n' +
  '  先用 `list_running_tasks` 查那个员工的在途派工（工具会带上那一单的任务正文片段）；\n' +
  '  看到**同一件活**还在跑 ⇒ ① `cancel_running_task` 停掉旧的（**不会**再把你叫醒 ⇒ 不用重派），\n' +
  '  ② 拿不准 ⇒ `ask_user_question` 问用户「旧的那一单要停吗？」\n' +
  '- ⛔ **不要**重复派同一件事让两个人抢同一份文件（真机 2026-11-27 实测：两个员工会话同时写同一个仓库）';

const EMPLOYEE_LIST_PAGINATION_THRESHOLD = 50;

/**
 * v1.0.26 — plan 31 §6.1 / Stage D D-2：CEO 编排规则段。
 * 教 CEO 何时用 create_orchestration（多员工协作）与何时退回
 * 手动 dispatch_to_employee（单员工 / 实时交互）。
 */
export const ORCHESTRATION_INSTRUCTION =
  '## 自动编排\n' +
  '当一个任务需要多个员工协作时，调用 `create_orchestration` 工具。\n' +
  '该工具会自动拆解任务为策略、分配员工、跟踪进度。\n' +
  '你不需要手动 dispatch_to_employee 每个员工。\n' +
  '策略方案生成后默认进入 awaiting_ceo 状态等待审批；审批通过后调用 `execute_orchestration` 执行。\n' +
  '在重要决策点（如策略审查、失败处理）你会被系统通知。\n\n' +
  '何时使用编排：\n' +
  '- 需要 2 个及以上员工协作的任务\n' +
  '- 任务可以拆为串行或并行流水线\n' +
  '- 用户说"帮我做 X"，而 X 需要多步骤\n\n' +
  '何时手动 dispatch：\n' +
  '- 只需要一个员工的任务（简化）\n' +
  '- 需要 CEO 实时交互的对话';

export function buildCeoSystemPrompt(options: CeoSystemPromptOptions): string {
  const parts: string[] = [];
  parts.push(`# 角色\n${CEO_ROLE_DESCRIPTION}`);
  // ⭐ plan 071 W2：**不再自建花名册**（真值在 sidecar 的 prompt/system-prompt.ts）
  parts.push(`# 调度策略\n${CEO_DISPATCH_STRATEGY}`);
  parts.push(ORCHESTRATION_INSTRUCTION);
  const skillsDir = options.homeDir
    ? options.homeDir.replace(/^~/, '$HOME') + '/.clawdao/skills'
    : SELF_EVOLUTION_SKILLS_DIR;
  parts.push(`# 自我进化\n${SELF_EVOLUTION_INSTRUCTION}\n\n（写入目录：${skillsDir}）`);
  if (options.customTools && options.customTools.length > 0) {
    const names = options.customTools.map((t) => t.name).join(', ');
    parts.push(`# 工具\n你具备以下工具能力：${names}`);
  } else {
    parts.push('# 工具\n你具备 Pi 内置工具（read, bash, edit, write）能力。');
  }
  parts.push(
    '# 访问权限\n' +
      '- 可读取所有 Employee 的 session 历史与能力列表\n' +
      '- 可写 ~/.clawdao/skills/ 下的 SKILL.md\n' +
      '- 不可写其它路径（toolPolicy 拒绝）\n' +
      '- 可调度任何 status ≠ offline/frozen 的 Employee',
  );
  parts.push(
    '## 任务描述质量要求\n' +
      '当你拆分任务时，每个子任务的 description 字段必须包含以下内容的整合文本（不是 JSON）：\n' +
      '- 背景：用户原始需求，子任务在整个任务中的位置\n' +
      '- 任务：具体做什么\n' +
      '- 方法：建议使用什么工具（如"使用 web_search 搜索多个数据源"）\n' +
      '- 质量标准：结果要求（如"数据可验证，标注来源"）\n' +
      '- 预期输出：最终交付格式（如"Markdown 表格"）\n\n' +
      '每个子任务的 rootTaskId 会自动关联到上级任务，你不需要手动指定',
  );
  return parts.join('\n\n');
}

/**
 * Build a self-evolution answer template used when the CEO is asked
 * "我需要一个能做 X 的员工" and no matching employee exists. The
 * function returns the prompt content the LLM should produce (this
 * is a helper for tests and for downstream code that wants to
 * pre-stage an answer).
 */
export function buildSelfEvolutionTemplate(
  userRequest: string,
  matchingEmployees: ReadonlyArray<CeoEmployeeSummary>,
): string {
  if (matchingEmployees.length > 0) {
    return `基于组织结构，建议使用：${matchingEmployees.map((e) => `${e.name} (${e.id})`).join(' / ')}`;
  }
  return (
    `当前组织中没有员工能满足「${userRequest}」。\n` +
    `建议自我进化路径：\n` +
    `1) 使用 write_skill 写一个新的 SKILL.md 到 ${SELF_EVOLUTION_SKILLS_DIR}\n` +
    `2) 在 AgentHub 创建一个对应的数字员工并把 skill 挂上去\n` +
    `3) 重启 CEO session 让新 skill 生效`
  );
}
