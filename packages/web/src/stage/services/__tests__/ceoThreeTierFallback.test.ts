/**
 * ceoThreeTierFallback.test.ts — CEO 三层兜底派工的守卫
 *
 * v1.0.33 / plan 053 §0.2（C-7）
 *
 * ⚠️ 这条测试守卫的是**一次真实事故的回归**：
 * 用户在 CEO 页说「帮我安装环境和模型，并告诉我如何将其运行起来」，
 * CEO 输出一份详尽的 Markdown 安装手册，**一个工具都没调用**。
 *
 * 根因（已实证排除官方 key 改动 / 工具链 / 模型能力）：
 *   · 提示词写着「名册中显示『无』说明不适合此类任务」⇒ capabilities 成了**硬门禁**
 *   · 提示词写着「禁止默认使用特定工具或服务」⇒ CEO 字面遵守，结果什么都不干
 *   · 实测名册（直播/客服/文档配置）**没有任何一名员工的标签覆盖「装环境」**
 *   ⇒ CEO 落进「该派活但无人能干 + 不许自己干」的死角 ⇒ 退化成写说明书
 *
 * 守卫方式：**静态钉住三层结构必须都在提示词里**，
 * 且「说明书禁令 / 不许问用户谁来」这两条反退化条款必须存在。
 * （prompt 的实际行为由 LLM 决定，不可用单测断言；
 *   能确定断言的是**规则不许被再次删掉**。）
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '../ceo-chat-service.ts'),
  'utf-8',
);

describe('053 C-7：CEO 三层兜底派工', () => {
  it('① ⭐⭐ 三层结构必须同时存在于提示词里', () => {
    // L1 语义匹配
    expect(SRC).toMatch(/###\s*L1\s*[—-]/);
    // L2 兜底员工
    expect(SRC).toMatch(/###\s*L2\s*[—-]/);
    // L3 CEO 自执行
    expect(SRC).toMatch(/###\s*L3\s*[—-]/);
  });

  it('② ⭐⭐ 旧的硬门禁规则必须已被删除（它就是事故根因）', () => {
    // 这句原话把 capabilities 变成硬门禁 ⇒ 标签没命中就彻底不派工
    expect(SRC).not.toMatch(/名册中显示为["“]无["”]，说明该员工不适合此类任务/);
    // 这句让 CEO 字面遵守到什么都不干
    expect(SRC).not.toMatch(/禁止默认使用特定工具或服务/);
  });

  it('③ ⭐⭐ L1 必须以「语义优先」为匹配依据', () => {
    expect(SRC).toMatch(/先读那段描述|系统提示词.*优先|匹配依据是「系统提示词」/);
  });

  it('④ ⭐ 反退化条款：禁止拿说明书充当执行', () => {
    expect(SRC).toMatch(/说明书/);
    expect(SRC).toMatch(/你要的答案是\*\*装好了\*\*|不是\*\*怎么装\*\*/);
  });

  it('⑤ ⭐ 反退化条款：禁止反问用户「让谁来装」', () => {
    expect(SRC).toMatch(/反问用户/);
  });

  it('⑥ ⭐ L2 必须与 is_fallback 字段挂钩（而非"某个特定员工名"）', () => {
    expect(SRC).toMatch(/is_fallback/);
    // 兜底不该是硬编码某个名字
    expect(SRC).not.toMatch(/派给「?夏至「?/);
  });

  it('⑦ 名册必须携带语义描述，不能只有标签', () => {
    // roster 里必须有 description / roleBackstory 之类的语义来源
    expect(SRC).toMatch(/blurb/);
    expect(SRC).toMatch(/description\?\.trim\(\)/);
  });

  it('⑧ ⭐ 名册不得再渲染「能力：无」这种毒文案', () => {
    // 旧实现：`能力：${tags || '无'}` —— 标签为空就渲染成"无"，
    // 与提示词的硬门禁叠加 ⇒ CEO 直接判定全员不适合
    expect(SRC).not.toMatch(/能力：\$\{[^}]*\|\|\s*['"]无['"]\}/);
  });

  it('⑨ ⭐⭐⭐ 派工协议必须**只有** sidecar 工具一条（fix-39：旧标签协议已退役）', () => {
    // ⚠️⚠️ v1.0.33 / fix-39 —— 这条断言**方向反了**。
    //
    // 旧版（⑨）：「`<<tasks>>` 格式教学必须保留（解析器依赖 LLM 输出的 <<tasks>>）」。
    //   它守的正是**第二条派工链路** ⇒ 而那条链路与 sidecar 的
    //   `dispatch_to_employee` 并存 ⇒ 同一个任务被做两遍（真机：同一目标被派 12 次）。
    //
    // ⇒ 现在：CEO 派工**只有** sidecar 原生工具一条 ⇒ **提示词模板体**里
    //   不得再出现任何旧派工标签（`<<tasks>>` / `<<delegate>>` / `<<escalate>>`）。
    //
    // ⚠️ 判据范围 = **提示词模板体**，不是整个文件 ——
    //   文件里的**历史说明注释**（讲「过去为什么坏」）可以、也应该提到旧标签；
    //   但**进模型上下文的内容**里一个字都不能有（把旧标签留在上下文里就是在喂它复活）。
    //
    // ⚠️ 连「反面提一句」都不行 —— 提示词里写「不要用 <<tasks>>」等于把它又教了一遍。
    const start = SRC.indexOf('const instruction = `');
    expect(start, '找不到 instruction 模板').toBeGreaterThan(-1);
    const body = SRC.slice(start + 'const instruction = `'.length);
    const m = body.match(/\n[^\n]*?`;/);
    expect(m, '找不到 instruction 模板结尾').not.toBeNull();
    const promptText = body.slice(0, m!.index!);

    expect(promptText).not.toMatch(/<<tasks>>/);
    expect(promptText).not.toMatch(/<<delegate>>/);
    expect(promptText).not.toMatch(/<<escalate>>/);
    // ⇒ 派工机制必须明确指向 sidecar 工具
    expect(promptText).toMatch(/dispatch_to_employee/);

    // ⇒ 且**不得**有解析器被重新引入（那会把标签又变成可执行任务）
    expect(SRC).not.toMatch(/new RegExp\(['"]<<(tasks|delegate|escalate)>>/);
  });

  it('⑩ 「不要伪造执行结果」要同时覆盖两个方向', () => {
    // 正向：别编造已完成的产出
    expect(SRC).toMatch(/不要伪造执行结果/);
    // 反向：真做了也不能说成"打算做"（对称要求）
    expect(SRC).toMatch(/真的做了就报告真的做了什么|把"我打算做"说成"已完成"/);
  });

  it('⑪ ⭐⭐ 「第一动作」硬规则必须存在（2026-10-11 实测补）', () => {
    // ⚠️ 这条来自**真实模型实测**，不是推测：
    //   场景：团队名册为空 + 用户说「帮我安装环境和模型」
    //   模型输出：「好的，我将为您安装⋯⋯请稍等片刻」+ 一份 Markdown 清单
    //   ⇒ finish_reason=stop，**零工具调用** —— 原始事故被完整复现。
    //
    // 根因：L3 写成「若 L1、L2 都不可用时才触发」，
    // 但空名册时模型仍按 L1 的**回答惯性**走 ⇒ 永远够不到 L3。
    // 修法：把「第一个动作必须是工具调用」写成不可跳过的硬顺序。
    expect(SRC).toMatch(/第一动作/);
    // 必须点名真实退化形态，否则规则太抽象、模型认不出来
    expect(SRC).toMatch(/请稍等/);
    // 必须给出「不确定就先探一下」的兜底动作
    expect(SRC).toMatch(/先调 bash 探一下|不确定的时候/);
  });

  it('⑫ ⭐⭐ 提示词模板字符串内不得有裸反引号（会提前闭合模板）', () => {
    // ⚠️ 本轮实测踩了三次同一个坑：往模板字符串里写 `code` 片段，
    //   轻则 tsc 报错，重则静默截断 prompt。
    // 判据：`instruction` 模板内部（不含首尾界定符）出现奇数个反引号即失败。
    const start = SRC.indexOf('const instruction = `');
    expect(start, '找不到 instruction 模板').toBeGreaterThan(-1);
    const body = SRC.slice(start + 'const instruction = `'.length);
    // 模板以「反引号 + 分号」结束（同一行或独占一行都算）
    const m = body.match(/\n[^\n]*?`;/);
    expect(m, '找不到 instruction 模板结尾').not.toBeNull();
    const inner = body.slice(0, m!.index!);
    // ⚠️ 刻意**不用** `(?<!\\)` 负向后顾断言 —— WebKit 不支持 lookbehind，
    //    `legacy-regex-safety.test.ts` 会把它判为违规（实测踩过一次）。
    //    改用「去掉已转义反引号后再数」的等价写法。
    const ticks = (inner.replace(/\\`/g, '').match(/`/g) ?? []).length;
    expect(ticks, `instruction 模板内有 ${ticks} 个裸反引号 —— 必须成对转义或改用中文引号`)
      .toBe(0);
  });
});