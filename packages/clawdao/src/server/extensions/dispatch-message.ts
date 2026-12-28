/**
 * `extensions/dispatch-message.ts` —— **派工成功后的回话渲染**（纯函数）。
 *
 * ⭐ v1.0.34 / plan 112 —— 从 `dispatch-to-employee.ts` **拆出来**的。
 *
 * ## 为什么要拆
 *
 * `dispatch-to-employee.ts` 撞了仓内 **800 行硬门槛**（拆之前 812 行）⇒
 * 按本仓纪律「**拆分而非豁免**」（plan 093 的做法）⇒ 把「回话渲染」这块
 * **纯逻辑**挪进独立文件。
 *
 * ⭐ 顺带的好处：这段文案是**行为**（CEO 拿到什么就照着做）⇒
 * 拆成纯函数后**可以行为级断言**，不必再靠「源码里有没有这句话」的文本守卫。
 *
 * ## ⭐⭐⭐ 这段文案为什么是**产品级**的东西（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派工后，
 * **CEO 与员工并行做了同一件事** ⇒ 白烧 25 分钟 + 几十万 token。
 *
 * ⭐ **真根因就是这段文案自己写的**：
 *
 * ```
 * 你现在可以：① 先向用户说明「已派给 X，正在执行」；② **继续做不冲突的其它事**。
 * **不要**自己再写一份同样的交付物。
 * ```
 *
 * ⇒ CEO 建了**另一个目录**（`ppt-share-enterprise/` vs 员工的 `ppt-share-bizdev/`）
 * ⇒ **按它自己的读法，那确实「不冲突」** ⇒ 于是它理直气壮地开工了。
 *
 * ⭐ **第二层根因**：CEO 去**查文件系统**判断「员工是否还活着」
 * （原话「No activity from the employee yet」）⇒ 员工**刚**派了 25 秒，
 * 本来就还没有产出 ⇒ CEO 得出「员工死了」的错误结论 ⇒ 决定自己干。
 *
 * ⇒ 所以这段文案必须把三件事说清楚：
 * ① **回报会自动回来把你叫醒**（v1.0.34 / plan 112 的能力）；
 * ② ⛔ **不许用「查文件系统 / 查进程」判断员工死活**；
 * ③ ⛔ **不许为「同一件事」做规划 / 预研**（重复整读白烧 token）。
 *
 * @module extensions/dispatch-message
 */

/** 渲染派工成功回话所需的输入。 */
export interface DispatchSuccessMessageInput {
  /** 目标员工名字。 */
  employeeName: string;
  /** 目标员工 id（名字为空时兜底）。 */
  employeeId: string;
  /** 被本次派工**取代**的旧派工（plan 093 的「重派必先终止上一单」）。 */
  superseded?: Array<{ dispatchId: string; taskTitle?: string | null }>;
  /** 派工起始时刻（ISO）。 */
  startedAt?: string;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— 这一单是**排队中**（员工并发已满，等空位）。
   *
   * 排队单**还没开始跑** ⇒ CEO 不能说「正在执行」。
   */
  queued?: boolean;
}

/**
 * ⭐ 渲染派工成功的回话（CEO 拿到它就照着做 ⇒ **这是行为，不是文案**）。
 *
 * ⚠️ 措辞的三条硬约束（由 `plan112-no-parallel-duplicate-work.test.ts` 钉住）：
 *
 * | # | 约束 |
 * |---|---|
 * | 1 | ⛔ **不许**出现「继续做**不冲突**的其它事」——那正是真机里 CEO 钻的漏洞 |
 * | 2 | ⛔ **必须**禁止「查文件系统 / 查进程」判断员工死活 |
 * | 3 | ⛔ **必须**禁止「为同一件事做规划 / 预研」 |
 */
export function renderDispatchSuccessMessage(input: DispatchSuccessMessageInput): string {
  const who = input.employeeName?.trim() || input.employeeId;
  const superseded = input.superseded ?? [];

  const supersededNote =
    superseded.length > 0
      ? `⚠️ **上一单已被终止**（${superseded.length} 单：` +
        superseded.map((s) => s.taskTitle || s.dispatchId).join('；') +
        `）—— 那是旧指令，现在以本单为准，别再等旧单的结果。`
      : '';

  return (
    `已把任务派给「${who}」，` +
    (input.queued
      ? `⏳ 他/她**手上还有别的活在跑**，这一单**已排队**，等有空位就自动开始（你现在不用管，也不用再派一次）。`
      : `他/她正在自己的环境里执行。`) +
    supersededNote +
    `⏳ 完成后结果会**自动回到这个会话**并**把你叫醒**` +
    `（你不需要再派一次，也不用等他/她回话，也不用你去查进度）。` +
    `⭐ 你现在该做的是：① 向用户说明「已派给 ${who}，正在执行」；② **结束本回合**。` +
    // ⛔ 三条禁止（真机 2026-11-12 实测：这么干过）。
    `⛔ **不要**做这三件事（真机实测：这么干过）：` +
    `  · **不要自己再写一份同样的交付物**（哪怕换个目录 —— 两个来源只会对不上）；` +
    `  · ⛔ **不要用「查文件系统 / 查进程 / 看目录有没有新文件」来判断员工是否还活着** —— ` +
    `他/她**刚**开始跑，本来就还没有产出；**回报会自动回来把你叫醒**；` +
    `  · ⛔ **不要为「同一件事」做规划 / 预研**（读一堆脚本、跑一遍 ASR、搭一套自己的目录）` +
    `—— 那是**白烧 token**，而且员工做的是同一件事。` +
    `若确实需要你亲自做（用户明确要求），先用 ask_user_question 说明原因再继续。`
  );
}
