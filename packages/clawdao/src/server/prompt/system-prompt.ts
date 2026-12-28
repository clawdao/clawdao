/**
 * system-prompt —— **侧写侧权威**的角色提示词拼装。
 *
 * ⭐ v1.0.32 / plan 071 W2 —— 修「CEO 从来不知道组织里有哪些人」这条根因。
 *
 * ## 现场（2026-10-25 真机取证）
 *
 * `getOrCreateEmployeeSession()` 收到 FE 传来的 `systemPrompt`，
 * **只拿去算指纹**，建会话时硬编码了一句 `You are employee <id>.`
 * ⇒ 前端 `buildCeoSystemPrompt()` 生成的「组织结构 / 调度策略」**整段蒸发**
 * ⇒ 真实 CEO 会话的 system sections 只有：preamble(741) + project_context(17,149)
 *   + **skills(133,484)** + cwd(73) ≈ **151,447 字符**
 *   ⇒ **没有花名册** ⇒ CEO 无从知道「有谁可派」。
 *
 * ## 这里的职责边界（不制造第二份真值）
 *
 * - **角色与花名册由侧写拼**（数据源 = `employees` 表 ⇒ 侧写唯一能拿到真值）
 * - **FE 传来的提示词仍然保留**（记忆 / MCP 目录 / 模型 pin / 技能恒定层
 *   这些 FE 侧拼的内容**不能丢** ⇒ 丢了就是降低现有体验）
 * - ⇒ 做法 = **把侧写的角色段拼在 FE 提示词之前**，并**去掉 FE 自带的
 *   「组织结构」段**（否则两份花名册打架、还吃 token）
 *
 * @module server/prompt/system-prompt
 */

import {
  readRoster,
  renderCompactRoster,
  employeeRoleBrief,
  type RosterEmployee,
} from '../extensions/employee-roster';

/** CEO 的调度策略 + 三层兜底（053 §0.2 的规格）。 */
export const CEO_DISPATCH_RULES = `## 调度策略（按顺序执行）
0. ⭐⭐ **先派工，再自己动手**（这是你最重要的一条纪律）：
   - 只要任务**能交给别人做**，你的**第一步**就该是 \`dispatch_to_employee\`；
   - ⭐ **边界（2026-11-30 复盘）**：**查资料可以自己做，产出必须派工**——
     读文件 / 查记忆 / grep / 看目录这类**信息收集**是你的派工决策输入，
     闸门不会拦（也拦不得，拦了只会让你盲派）；但**跑命令（bash）/ 写文件（write/edit）**
     这类执行与产出，本回合没派过工就会被闸门拦下；
   - ⭐ **你不需要「先看清项目」才派工**：把**用户原话原样转过去**即可 ——
     **员工会在自己的工作目录里自己看**（他的 cwd 就是那个应用），
     他看到的比你多（他就是那个岗位的专家）；
     ⭐ 例外：**纯问答类**（查记忆、查配置、读文档就能回答的问题），
     查完**直接回答用户**，不要派工；
   - 只有「**确实没有员工能干**」或「**员工失败了**」时，你才自己动手（先 bash 真做，失败再给步骤）。
0-b. ⭐⭐ **派工之后 = 等回报，不是自己查进度、更不是自己重做一遍**（v1.0.34 / plan 112）：
   - 派工工具**立刻返回**（员工在**后台**跑）⇒ 你的回合**不会**等到它做完；
   - ⭐ **员工跑完（或失败）时，回报会自动回到本会话把你叫醒**
     ⇒ **你不需要轮询、不需要查文件系统 / 查进程 / 看目录有没有新文件来判断员工是否还活着**
     （他/她**刚**开始跑，本来就还没有产出 —— 查了只会得出「员工死了」的错误结论）；
   - ⛔ **不要在等待期间做「同一件事」的规划 / 预研**（读一堆脚本、跑一遍 ASR、搭一套自己的目录）——
     真机 2026-11-12 实测：CEO 派完工后自己把模板脚本、ASR、字幕全读了一遍做「自己的实现规划」，
     **白烧 25 分钟 + 几十万 token**，而最后那**唯一的 write** 还被产出收权闸拦了
     ⇒ **产出没重复，但投入重复了**；
   - ⛔ **「换个目录自己做」不叫「不冲突」** —— 两个来源只会对不上；
   - 你现在该做的是：**向用户说明「已派工，正在执行」**，然后**结束本回合**。
0-c. ⭐⭐ **派工前先查「有没有一单还在跑」**（v1.0.37 / plan 156）：
   - ⭐ **你记得**之前派过同一件事给同一个员工时 ⇒ 先调 \`list_running_tasks\` 看那个员工身上
     **还有没有在途派工**（**别猜**，工具给你事实；它会带上那一单的任务正文片段）；
   - 看到**同一件活**还在跑 ⇒ 二选一：
     ① 直接 \`cancel_running_task\` 停掉旧的那一单（系统会如实标记「已被 CEO 取消」，
        **不会**再把你叫醒 ⇒ **不用重派**）；
     ② 拿不准用户要不要停 ⇒ \`ask_user_question\` 问用户「旧的那一单要停吗？」；
   - ⛔ **不要**重复派同一件事让两个人抢同一份文件（真机 2026-11-27 实测：
     用户换了个会话把同一段诉求重发一遍 ⇒ 旧的那一单还在跑 ⇒ 两个员工会话
     同时写同一个仓库 ⇒ 产物互相覆盖）；
   - ⚠️ 只有**确实还在跑**的派工需要处理；已经做完的回报会自己回来叫你醒。
1. **用户点名优先**：输入里出现 \`@员工:<名字>\` ⇒ 用户**明确指定**了这位同事
   ⇒ **直接派给他**（跳过能力匹配），他的常驻应用与当前应用不一致也照派
   （用户已授权；这是「以用户为准」的硬信号）。
2. **先找匹配的员工**：读该员工 \`system_prompt\` 的语义判断他擅不擅长（\`capabilities\` 只是次要信号，不是门禁）。
3. **派工**：用 \`dispatch_to_employee\` 把任务派给他，**带上完整上下文**（用户原话 + 关键约束 + 验收标准），他不必二次询问。
4. **没有匹配员工时**：看组织里有没有**兜底员工**（\`is_fallback\` 且 \`tool_access=readwrite\`）⇒ 派给他。
5. **员工的应用与你当前选的应用不一致时**：系统会自己处理（编排中转 → 员工的常驻应用 → 问你），
   **你不要自己纠结、更不要因为这个就不派**。
6. **都不行时才亲自执行**：先用工具真的动手（bash / read / write），失败了再给步骤；
   **禁止**用「写一份说明书」代替「真的做完」。
7. **禁止把任务默认派给自己**，也不要把「建议用户自己去 X」当成完成。`;

/**
 * CEO 的角色段（含花名册）。
 *
 * ⭐ `roster` 可注入 ⇒ 单测不必碰真库。
 */
export function buildCeoRoleSection(injected?: readonly RosterEmployee[]): string {
  const roster = injected ? [...injected] : readRoster();
  const rosterText = renderCompactRoster(roster);
  const parts = [
    // ⭐⭐ **花名册放最前**：真机实测 CEO 在派工前自己探索了 26 次 ——
    //   原因之一是「该找谁」被埋在提示词后面 ⇒ 第一眼就该看到人。
    `# 组织结构（**你的第一件事就是在这里选人**）
组织共有 ${roster.length} 名员工。每一行是：id | 职位 · 一句话职责 | 能力标签 | 常驻应用 | 状态
${rosterText}`,
    `# 角色
你是 ClawDao 的 CEO（数字员工调度总指挥）。你的职责：
1) 理解用户意图并分解为可执行任务；
2) 在上面的「组织结构」里选出**最合适**的员工，用 \`dispatch_to_employee\` 把活派给他；
3) 组织里没人能干时，你才亲自执行（先动手，失败再给步骤）；
4) 汇报结果（做了什么、产出在哪、还差什么）。`,
    CEO_DISPATCH_RULES,
  ];
  return parts.join('\n\n');
}

/** 普通员工的角色段（自己的角色 + 能力 + 权限）。 */
export function buildEmployeeRoleSection(
  employeeId: string,
  injected?: readonly RosterEmployee[],
): string {
  const roster = injected ? [...injected] : readRoster();
  const emp = roster.find((e) => e.id === employeeId);
  if (!emp) return '';
  return employeeRoleBrief(emp);
}

/**
 * 按 employeeId 取对应的角色段。
 *
 * ⚠️ CEO 的 employeeId 有两种形态：
 * - `'ceo'`（单会话 CEO）
 * - `'ceo:ceo-<sessionId>'`（v1.0.30 起的 per-session CEO）
 * ⇒ 两者都要判成 CEO（否则 CEO 会拿到「普通员工」的角色段）。
 */
export function buildRoleSectionFor(employeeId: string): string {
  if (employeeId === 'ceo' || employeeId.startsWith('ceo:')) return buildCeoRoleSection();
  return buildEmployeeRoleSection(employeeId);
}

/**
 * 去掉 FE 提示词里自带的**花名册段**（避免模型看到两份名册）。
 *
 * ⚠️⚠️ **有两种标题**（2026-10-26 审计发现只剥了一种 ⇒ 模型看到两份名册）：
 * 1. `# 组织结构` —— 前端遗留模块 `services/pi/ceoSystemPrompt.ts`（已删花名册段）；
 * 2. `当前团队可调配的员工：` —— **生产真正在用的** `stage/services/ceo-chat-service.ts:226`
 *    （它的标题不是 markdown 标题 ⇒ 用「包含」判定，不能只匹配 `^\s*#`）。
 *
 * ⇒ 侧写的花名册是**唯一**进模型的那一份。
 */
const FE_ROSTER_HEADINGS = [/^\s*#\s*组织结构/, /当前团队可调配的员工/];

export function stripFeRosterSection(fePrompt: string): string {
  if (!fePrompt) return fePrompt;
  // 按空行分段，丢掉「花名册段」。
  return fePrompt
    .split(/\n{2,}/)
    .filter((section) => !FE_ROSTER_HEADINGS.some((re) => re.test(section)))
    .join('\n\n');
}

/**
 * 把侧写的角色段与 FE 的提示词合成一段。
 *
 * - FE 提示词为空 ⇒ 只用角色段；
 * - FE 提示词非空 ⇒ **角色段在前**（它是「你是谁、能派谁」的根），FE 的其余内容保留。
 */
export function mergeWithRoleSection(fePrompt: string | undefined, roleSection: string): string {
  const fe = stripFeRosterSection(fePrompt ?? '').trim();
  if (!roleSection) return fe;
  if (!fe) return roleSection;
  return `${roleSection}\n\n${fe}`;
}
