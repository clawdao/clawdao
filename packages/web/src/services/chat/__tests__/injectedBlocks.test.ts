/**
 * injectedBlocks.test.ts — v1.0.33 / fix-41（用户消息注入块剥离器）
 *
 * ## 它守什么
 *
 * 用户截图报：**重启客户端后聊天里多出一大坨「本轮相关技能详解」**。
 * ⇒ 根因是「落盘的内容 ≠ 展示的内容」：注入块被拼进**用户消息正文尾部**，
 *   落进 JSONL，而读侧只剥了**头部**（`stripInjectedProjectContext`）。
 *
 * ⇒ 本守卫钉住四件事：
 *
 *   1. ⭐ **剥离行为**：真机形态的样本 ⇒ 剥完只剩用户原话（**逐字相等**）；
 *   2. ⭐ **探针不误伤**：用户正文里出现同样的字样 ⇒ **不被误切**
 *      （用户**正在**讨论这个 bug ⇒ 他很可能把自己的分析粘进聊天）；
 *   3. ⭐⭐ **标记与生产端逐字对齐**：探针是**契约** —— 生产端改了格式而
 *      剥离端没改 ⇒ 剥离**静默失效**（bug 原样复现）⇒ 这里拿生产端的
 *      **真实产出**比对，把漂移变成红；
 *   4. ⭐ **跨端唯一性**：sidecar 侧不得再产出旧标记（`[本轮相关技能]`），
 *      也必须用 `shared/` 里的常量。
 *
 * @see docs/plans/v1/v1.0.33/fix-41-injected-block-stripping.md
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  stripTailInjectedBlocks,
  stripHeadInjectedBlocks,
  stripAttachmentPromptSuffix,
  stripAllInjectedBlocks,
  TAIL_INJECTED_MARKERS,
  LEGACY_SIDEcar_ON_DEMAND_TITLE,
} from '../injectedBlocks';
import { stripInjectedProjectContext, toRenderableMessage } from '../types';
import {
  INSTRUCTION_BLOCKS,
  INSTRUCTION_BLOCK_TITLES,
} from '../onDemandInstructions';
import {
  buildSkillDetailBlock,
  SKILL_DETAIL_BLOCK_TITLE,
  SELECTED_SKILLS_BLOCK_TITLE,
} from '@clawdao/clawdao/shared/skill-detail-block';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

// __dirname = packages/web/src/services/chat/__tests__
// ⇒ 上 5 级到 packages/ ⇒ 再进 clawdao 即 sidecar 包
const SIDECAR_ROOT = resolve(__dirname, '../../../../..', 'clawdao');
const PI_RUNTIME_SRC = resolve(SIDECAR_ROOT, 'src/server/pi-runtime.ts');
const SHARED_BLOCK_SRC = resolve(SIDECAR_ROOT, 'src/shared/skill-detail-block.ts');

/**
 * ⭐⭐ **真机样本**（`~/ClawDao/sessions/ceo/ceo-1793109106481-4.jsonl` 第 5 行，
 * len=12601）—— 结构逐字保留（AGENTS.md 正文为节省体积做了截断）：
 *
 * ```
 * <project cwd="…">
 * <context from …/AGENTS.md>
 * …AGENTS.md 正文…
 * </context>
 * </project>
 * ## 项目目录规则
 * - 规则一
 * - 规则二
 *
 * <用户原话>
 *
 * ## 本轮相关技能详解
 *
 * ### clawdao/skills@warm-needs-doc
 * …描述…
 *
 * ## 🧠 记忆任务 — 强制使用 memory_add 工具（不要派给员工）
 * …指令正文…
 * ```
 */
const REAL_HEAD =
  '<project cwd="/Users/devuser/Documents/projects/Agents/clawdao-image-factory">\n' +
  '<context from /Users/devuser/Documents/projects/Agents/clawdao-image-factory/AGENTS.md>\n' +
  '# ClawDao 图像工厂\n' +
  'AI 驱动的直播间视觉素材生成器。\n' +
  '</context>\n' +
  '</project>\n' +
  '## 项目目录规则\n' +
  '- 源代码放 `src/`。\n' +
  '- 明确禁止：用绝对路径写到 cwd 之外。\n\n';

const REAL_USER_TEXT =
  '@"/Users/devuser/Documents/projects/Agents/运营管理/直播间-产品介绍/AI Coding 直播话术脚本.md" ' +
  '@/Users/devuser/Documents/projects/Agents/运营管理/直播间-产品介绍/直播脚本旧版本.md \n' +
  '请参考这两个直播脚本，并参考我们的产品介绍：@outputs/shop-listing-v8/v.md  ，制作一份新的直播脚本\n\n' +
  '把 文哥 改成 顺道大叔，其他细节根据你的记忆进行修改  ';

const REAL_SKILL_BLOCK =
  '\n\n## 本轮相关技能详解\n\n' +
  '### clawdao/skills@warm-needs-doc\n' +
  '温暖叙事文写作技能。Use when user needs OCR text extraction from images.\n';

const REAL_MEMORY_BLOCK =
  '\n\n## 🧠 记忆任务 — 强制使用 memory_add 工具（不要派给员工）\n\n' +
  '当用户要求把信息**存入长期记忆**时，你**必须**直接调用 `memory_add` 工具。\n';

/** 真机形态的完整 user 消息。 */
const REAL_MESSAGE = REAL_HEAD + REAL_USER_TEXT + REAL_SKILL_BLOCK + REAL_MEMORY_BLOCK;

describe('stripAllInjectedBlocks — 真机样本', () => {
  it('⭐⭐ 头块 + 技能详解 + 记忆指令 ⇒ 剥完只剩用户原话（逐字相等）', () => {
    expect(stripAllInjectedBlocks(REAL_MESSAGE)).toBe(REAL_USER_TEXT);
  });

  it('⭐ 剥尾部不碰头部（头块仍在）', () => {
    const out = stripTailInjectedBlocks(REAL_MESSAGE);
    expect(out).toContain('<project cwd=');
    expect(out).toContain('## 项目目录规则');
    expect(out).not.toContain('## 本轮相关技能详解');
    expect(out).not.toContain('## 🧠 记忆任务');
  });

  it('⭐ 剥头部不碰尾部（尾部块仍在）', () => {
    const out = stripHeadInjectedBlocks(REAL_MESSAGE);
    expect(out).not.toContain('<project cwd=');
    expect(out).not.toContain('## 项目目录规则');
    expect(out).toContain('## 本轮相关技能详解');
    expect(out).toContain('## 🧠 记忆任务');
  });

  it('⭐ 头部剥离与历史函数 `stripInjectedProjectContext` 等价（不许行为漂移）', () => {
    for (const sample of [REAL_MESSAGE, REAL_HEAD + REAL_USER_TEXT, '普通用户输入']) {
      expect(stripHeadInjectedBlocks(sample)).toBe(stripInjectedProjectContext(sample));
    }
  });

  it('⭐ 纯注入轮次（整条都是注入块）⇒ 空串（由投影层决定是否丢弃）', () => {
    expect(stripAllInjectedBlocks(REAL_HEAD)).toBe('');
  });

  it('⭐ 无注入块 ⇒ 原样返回（零改写）', () => {
    const plain = '帮我把这个内容整理成一份周报';
    expect(stripAllInjectedBlocks(plain)).toBe(plain);
    expect(stripTailInjectedBlocks(plain)).toBe(plain);
  });
});

describe('⭐ 探针：不得误伤用户正文', () => {
  it('⭐⭐ 用户正文里出现「## 本轮相关技能详解」字样 ⇒ **不被误切**', () => {
    // ⭐ 这不是假想：用户**正在**讨论这个 bug ⇒ 他很可能把自己的分析粘进聊天。
    const userText =
      '## 本轮相关技能详解\n\n这条是我自己写的标题，不该被切掉。\n\n后面还有正常内容。';
    expect(stripTailInjectedBlocks(userText)).toBe(userText);
  });

  it('⭐ 用户正文里的旧标记 `[本轮相关技能]` ⇒ 不被误切', () => {
    const userText = '我看日志里有 [本轮相关技能] 这个标记，说明注入块没剥干净。';
    expect(stripTailInjectedBlocks(userText)).toBe(userText);
  });

  it('⭐ 真注入块在**用户正文之后** ⇒ 仍然被剥（探针成立）', () => {
    const mixed = REAL_USER_TEXT + REAL_SKILL_BLOCK;
    expect(stripTailInjectedBlocks(mixed)).toBe(REAL_USER_TEXT);
  });

  it('⭐⭐ 前有假标记、后有真注入块 ⇒ 真块也要剥（必须扫描**所有**出现位置）', () => {
    // ⚠️ 只看第一次出现会漏掉真块 ⇒ 剥离器必须逐个出现位置校验探针。
    const tricky =
      '## 本轮相关技能详解\n\n我自己写的标题。\n\n' +
      REAL_USER_TEXT +
      REAL_SKILL_BLOCK;
    const out = stripTailInjectedBlocks(tricky);
    // ⭐ 真注入块（`### <id>` + 描述）被剥掉了；
    //   用户**自己写的**那个标记保留（它不是注入块 ⇒ 不该动）。
    expect(out).not.toContain('### clawdao/skills@warm-needs-doc');
    expect(out).not.toContain('温暖叙事文写作技能');
    expect(out).toContain('我自己写的标题');
    expect(out.endsWith(REAL_USER_TEXT)).toBe(true);
  });

  it('📝 已知取舍：正文里的标记**恰好**后接 `\n\n### ` ⇒ 会被当成注入块切掉', () => {
    // ⭐ 这条是**有意接受的误伤**：探针要求「标记后紧跟 `\n\n### `」，
    //   而真实注入块正是这个结构 ⇒ 用户若手写一模一样的内容会被切掉尾部。
    //   ⭐ 取舍理由：漏切（bug 复现）比误切（少显示一截）严重得多；
    //   且真机 958 条 user 消息里**没有一条**命中这个形态。
    const ambiguous = '我自己写的\n\n## 本轮相关技能详解\n\n### 我自己写的标题\n内容';
    expect(stripTailInjectedBlocks(ambiguous)).toBe('我自己写的');
  });
});

describe('⭐⭐ 投影路径真的用了剥离器（不只是剥离器本身对）', () => {
  it('⭐⭐ toRenderableMessage：user 消息 ⇒ 气泡里只剩用户原话', () => {
    // ⚠️ 这条才是**用户真正看到的那条路**（`hydrateFromSidecar` →
    //   `bucketEntries` → `toRenderableMessage` ⇒ ChatBubble）。
    //   ⭐ 只测剥离器本身是不够的：哪天投影层忘了调用它，症状原样复现
    //   而剥离器单测**照样全绿** ⇒ 这条守卫堵的就是那个洞。
    const msg = toRenderableMessage({
      id: 'm-real-1',
      role: 'user',
      content: REAL_MESSAGE,
      createdAt: '2026-10-29T00:00:00.000Z',
    });
    expect(msg.text).toBe(REAL_USER_TEXT);
    expect(msg.text).not.toContain('本轮相关技能详解');
    expect(msg.text).not.toContain('记忆任务');
    expect(msg.text).not.toContain('<project cwd=');
  });

  it('⭐ assistant 消息**不剥**（注入块只属于 user 消息）', () => {
    const assistantText = '我先看看这个文件\n\n## 本轮相关技能详解\n\n### x\ny';
    const msg = toRenderableMessage({
      id: 'm-a-1',
      role: 'assistant',
      content: assistantText,
      createdAt: '2026-10-29T00:00:00.000Z',
    });
    expect(msg.text).toBe(assistantText);
  });
});

describe('⭐⭐ 标记与生产端逐字对齐（探针是契约）', () => {
  it('⭐ 技能块：生产端真实产出 ⇒ 标题后紧跟 `\n\n### `（探针成立）', () => {
    const block = buildSkillDetailBlock([
      { id: 'clawdao/skills@warm-needs-doc', description: '温暖叙事文写作技能。' },
    ]);
    expect(block.startsWith(SKILL_DETAIL_BLOCK_TITLE)).toBe(true);
    expect(block).toContain(`${SKILL_DETAIL_BLOCK_TITLE}\n\n### `);
    // ⭐ 剥离器对该块的探针必须真的成立（否则块会漏进气泡）。
    expect(stripTailInjectedBlocks(`用户输入\n\n${block}`)).toBe('用户输入');
  });

  it('⭐ 定时指令块：正文以标题开头且紧跟探针', () => {
    expect(INSTRUCTION_BLOCKS.scheduled.startsWith(INSTRUCTION_BLOCK_TITLES.scheduled)).toBe(true);
    expect(INSTRUCTION_BLOCKS.scheduled).toContain(`${INSTRUCTION_BLOCK_TITLES.scheduled} — 强制使用 `);
    expect(stripTailInjectedBlocks(`用户输入\n\n${INSTRUCTION_BLOCKS.scheduled}`)).toBe('用户输入');
  });

  it('⭐ 记忆指令块：正文以标题开头且紧跟探针', () => {
    expect(INSTRUCTION_BLOCKS.memory.startsWith(INSTRUCTION_BLOCK_TITLES.memory)).toBe(true);
    expect(INSTRUCTION_BLOCKS.memory).toContain(`${INSTRUCTION_BLOCK_TITLES.memory} — 强制使用 `);
    expect(stripTailInjectedBlocks(`用户输入\n\n${INSTRUCTION_BLOCKS.memory}`)).toBe('用户输入');
  });

  it('⭐ 每个标记都配了探针（不许出现无探针条目）', () => {
    for (const m of TAIL_INJECTED_MARKERS) {
      expect(m.probe.length, `标记「${m.marker}」必须有结构探针`).toBeGreaterThan(0);
    }
  });

  it('⭐⭐ sidecar 用的是 shared 常量（不是自己抄一份字面量）', () => {
    const src = stripSourceComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    expect(src).toContain('SELECTED_SKILLS_BLOCK_TITLE');
    expect(src).toContain('buildSkillDetailBlock');
    // ⭐ 旧标记只允许出现在「历史数据」语境 ⇒ 生产代码里不许再出现。
    expect(src).not.toContain(LEGACY_SIDEcar_ON_DEMAND_TITLE);
  });

  it('⭐⭐ 块标题是**磁盘格式契约**（历史数据靠它剥离 ⇒ 不许改）', () => {
    // ⚠️⚠️ 真机历史数据（958 条 user 消息，47 条带这个块）用的就是这个字面量
    //   ⇒ 改它 ⇒ **老会话**剥不掉 ⇒ 用户截图的 bug 在老会话上原样复现
    //   （且只在新会话不复现 ⇒ 更难查、更像"偶发"）。
    // ⭐ 断言**对着字面量**（对着常量自身 ⇒ 恒绿 ⇒ 变异直接漏过）。
    expect(SKILL_DETAIL_BLOCK_TITLE).toBe('## 本轮相关技能详解');
  });

  it('⭐⭐ shared 里只有一个技能块标题常量（不许出现第二份字面量）', () => {
    const src = stripSourceComments(readFileSync(SHARED_BLOCK_SRC, 'utf-8'));
    const occurrences = src.split(SKILL_DETAIL_BLOCK_TITLE).length - 1;
    // 1 次定义 + 1 次注释引用（`@module` 之外的说明不算）⇒ 允许 ≤2。
    expect(occurrences).toBeLessThanOrEqual(2);
    expect(src).toContain(`'${SELECTED_SKILLS_BLOCK_TITLE}'`);
  });
});

describe('⭐ 附件 prompt 文本剥离（UI 改版反馈③：历史消息变成一坨文本）', () => {
  const USER = '请识别箭头所示的红线标注的什么内容？';
  const IMG_SAVED =
    '[图片附件: image.png，已保存到: clawdao-uploads/att-1796966816667-01hrbd.png，请用 read 工具查看]';
  const IMG_INLINE =
    '[图片附件：photo.jpg（正文未内联图片数据 —— 图片随本消息以图片内容块发送；落盘路径：x.png）]';
  const FILE_META = '[文件: plan.md (text/markdown)]';

  it('⭐⭐ 图片落盘替身拼在正文尾部 ⇒ 剥完只剩用户原话（逐字相等）', () => {
    expect(stripAllInjectedBlocks(`${USER}\n\n${IMG_SAVED}`)).toBe(USER);
  });

  it('⭐ v1.0.39 / plan 189 新写法的图片替身也要剥（历史里新旧两种都有）', () => {
    const newWording =
      '[图片附件: image.png，已保存到: .clawdao-uploads/att-1.png，图片已随本消息发送，直接查看即可，无需用 read 工具读取]';
    expect(stripAllInjectedBlocks(`${USER}\n\n${newWording}`)).toBe(USER);
    expect(stripAllInjectedBlocks(`${USER}\n\n${newWording}\n\n${FILE_META}`)).toBe(USER);
  });

  it('⭐ 多种附件替身连排（图片 + 文件 metadata）⇒ 逐个剥掉', () => {
    expect(stripAllInjectedBlocks(`${USER}\n\n${IMG_INLINE}\n\n${FILE_META}`)).toBe(USER);
  });

  it('⭐ 附件替身 + 系统注入块混排 ⇒ 两类都剥掉', () => {
    const msg = REAL_HEAD + USER + `\n\n${IMG_SAVED}` + REAL_SKILL_BLOCK;
    expect(stripAllInjectedBlocks(msg)).toBe(USER);
  });

  it('⭐⭐ 误伤防护：用户正文里手写「[图片附件: xxx]」（非产物格式）⇒ 不剥', () => {
    const userText = `我写的 [图片附件: foo.png] 只是举例子，不该被切。`;
    expect(stripAttachmentPromptSuffix(userText)).toBe(userText);
    expect(stripAllInjectedBlocks(userText)).toBe(userText);
  });

  it('⭐ 误伤防护：产物格式但出现在正文**中间**（后面还有真实内容）⇒ 不剥', () => {
    const userText = `${IMG_SAVED}\n\n这是我自己引用的，后面还有内容。`;
    expect(stripAttachmentPromptSuffix(userText)).toBe(userText);
  });

  it('⭐ 无附件替身 ⇒ 原样返回（零改写）', () => {
    expect(stripAttachmentPromptSuffix(USER)).toBe(USER);
  });
});
