/**
 * src/extensions/load-skill.ts — v1.0.33 / plan 074 W2：`load_skill` 工具
 *
 * ## 它解决什么
 *
 * W0 实测：完整技能目录 **48,205 字符**（185 条）占 CEO system prompt 的
 * **86%** ⇒ 每轮白送 ~12,000 token。
 *
 * W2 的形态：system prompt 里只留「恒定层」（id + 一句话），完整说明按需取：
 *   ① 每轮 prompt 尾部的「技能详解」段（FE 侧预筛，命中才带）；
 *   ② ⭐ **本工具** —— LLM 看到某个技能 id 但需要完整说明时主动调它。
 *
 * ## 为什么不需要新协议
 *
 * sidecar 的 `createSession` 里 `createAgentSessionServices()` 返回值**含
 * `resourceLoader`**（pi-coding-agent `core/agent-session-services.js`），
 * 而 `resourceLoader.getSkills()` 直接给出
 * `{ name, description, filePath, baseDir, … }` —— 并且**已经包含**我们
 * 通过 `resourceLoaderOptions.additionalSkillPaths` 指向的全部技能目录
 * （`apps/desktop/src/skills/` + 用户安装目录）。
 *
 * ⇒ 本工具**不新建任何目录索引**，直接用 SDK 自己的发现结果
 * （coding-standards §10 单一机制：技能清单只有 SDK 这一份真值）。
 *
 * ## 与 SDK 内建技能机制的关系
 *
 * Pi SDK 自己也会把技能写进 system prompt（`formatSkillsForPrompt`，
 * 含 name/description/location，并提示「用 read 工具读技能文件」）。
 * 我们之所以要自己拼目录，是因为 ClawDao 用 `resourceLoaderOptions.
 * systemPrompt` **整体替换**了 SDK 的默认 prompt（SDK 的技能段就没了）。
 * 本工具是那条路径的补齐：让 LLM 在**我们的**目录形态下也能按需取全文。
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { readFileSync } from 'node:fs';
import { Type } from 'typebox';

/** SDK 的 Skill 形状（只取我们要用的字段）。 */
interface SdkSkill {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation?: boolean;
}

export const LOAD_SKILL_TOOL_NAME = 'load_skill';

export interface LoadSkillOptions {
  /** 技能正文最多返回多少字符（默认 20000）。 */
  maxContentChars?: number;
  /** 找不到技能时的提示里最多列多少个候选 id。 */
  maxCandidates?: number;
}

/**
 * 构造 `load_skill` 工具的 execute。
 *
 * ⭐ 抽成独立函数是为了**可单测**（工具本体依赖 Pi 的 ExtensionAPI）。
 */
/**
 * ⭐⭐ v1.0.33 / fix-46 —— 技能清单**现读**（而不是建会话时拍一张快照）。
 *
 * ## 为什么必须现读
 *
 * 之前是 `loadSkillExtension(pi, skillCatalogRef.skills)` ——
 * **数组按值传进闭包** ⇒ 闭包永远看到**建会话那一刻**的数组。
 * ⇒ 之后即便 `skillCatalogRef.skills` 被整体替换（新技能装好了），
 *   `load_skill` **仍然找不到那个新技能** ⇒ 「装完即用」不成立。
 *
 * ⇒ 改成传**取值函数** ⇒ 每次调用都读最新的清单。
 *
 * ⚠️ 数组**原地 mutate** 也行（那闭包能看到），但「整体替换」是
 *   `trimSkillDescriptions` 的既有做法（它 `skillCatalogRef.skills = [...]`）
 *   ⇒ 两边都稳妥 ⇒ **取值函数**是唯一不会漏的写法。
 *
 * ## 为什么不重建会话
 *
 * SDK 的 `session.systemPrompt` **在创建时钉死、没有 setter**
 * （见 `pi-runtime.ts` 的会话指纹注释）⇒ 恒定层（新装的用户技能）
 * 进不了**当前会话**的 system prompt。
 * ⇒ 但 `load_skill`（现读）与**每轮按需层**（也是现读 `skillCatalogRef`）
 *   都能立刻看到新技能 ⇒ 当前会话**够用**。
 *   （下一个会话建起来时，新技能自然进恒定层。）
 */
export function makeLoadSkillExecute(
  skills: SdkSkill[] | (() => SdkSkill[]),
  options: LoadSkillOptions = {},
) {
  const maxContent = options.maxContentChars ?? 20_000;
  const maxCandidates = options.maxCandidates ?? 20;
  /** ⭐ 现读清单（数组 or 取值函数都支持）。 */
  const readSkills = (): SdkSkill[] =>
    typeof skills === 'function' ? skills() : skills;

  return async (toolCallId: string, params: unknown): Promise<unknown> => {
    void toolCallId;
    const raw = (params ?? {}) as { skill?: unknown };
    const id = typeof raw.skill === 'string' ? raw.skill.trim() : '';
    if (!id) {
      return {
        content: [{ type: 'text' as const, text: 'load_skill 需要参数 skill（技能 id）。' }],
        details: { error: true, code: 'MISSING_ARG' },
        isError: true,
      };
    }

    // ⭐ 现读（不是建会话时的快照）⇒ 刚装好的技能**立刻**能被取到。
    const current = readSkills();

    // 匹配：先精确（name 或 id），再大小写不敏感，再前缀。
    //
    // ⭐ v1.0.33 / plan 075 W5：**短名也要能命中**。
    // 恒定层（system prompt）里的技能 id 去掉了命名空间前缀
    // （`clawdao/skills@baidu-deep-research` → `baidu-deep-research`，
    // 前缀占 1,140 字符是纯噪音）⇒ LLM 手里只有短名 ⇒ 侧写必须认它。
    // （实测短名无重复、互不为前缀 ⇒ 匹配无歧义。）
    const lower = id.toLowerCase();
    const shortOf = (n: string): string => {
      const at = n.indexOf('@');
      return at >= 0 ? n.slice(at + 1).toLowerCase() : n.toLowerCase();
    };
    const hit =
      current.find((s) => s.name === id) ??
      current.find((s) => s.name.toLowerCase() === lower) ??
      current.find((s) => shortOf(s.name) === lower) ??
      current.find((s) => s.name.toLowerCase().startsWith(lower)) ??
      current.find((s) => shortOf(s.name).startsWith(lower));
    if (!hit) {
      const candidates = current.slice(0, maxCandidates).map((s) => s.name);
      return {
        content: [
          {
            type: 'text' as const,
            text:
              `找不到技能「${id}」。` +
              (candidates.length > 0
                ? `可用技能 id 示例：${candidates.join(', ')}（用 load_skill 传准确的 id）。`
                : '当前没有可用技能。'),
          },
        ],
        details: { error: true, code: 'NOT_FOUND', skill: id },
        isError: true,
      };
    }

    // 读正文（SKILL.md）。读不到也要把 description 给出去 —— 那已经够用。
    let body = '';
    try {
      body = readFileSync(hit.filePath, 'utf-8');
    } catch (err) {
      body = '';
      void err;
    }
    const truncated = body.length > maxContent;
    const content = truncated ? body.slice(0, maxContent) : body;

    const text =
      `# 技能：${hit.name}\n\n` +
      `## 说明\n${hit.description}\n\n` +
      (content ? `## 正文（SKILL.md）\n${content}\n` : '## 正文\n（文件读取失败，仅提供上面的说明）\n') +
      (truncated ? `\n（正文过长，已截断至 ${maxContent} 字符；需要全文请直接 read ${hit.filePath}）\n` : '') +
      `\n技能目录：${hit.baseDir}`;

    return {
      content: [{ type: 'text' as const, text }],
      details: { error: false, skill: hit.name, filePath: hit.filePath, truncated },
    };
  };
}

export default function loadSkillExtension(
  pi: ExtensionAPI,
  skills: SdkSkill[] | (() => SdkSkill[]),
) {
  pi.registerTool({
    name: LOAD_SKILL_TOOL_NAME,
    label: 'Load Skill',
    description:
      '取某个系统技能的完整说明（id + 全文）。' +
      '当你需要某个技能的详细步骤、参数、注意事项，而当前上下文里只有它的一句话摘要时调用。' +
      '参数 skill = 技能 id（例如 browser-navigate、schedule-task、add-memory）。',
    promptSnippet: 'load_skill · 取技能完整说明',
    parameters: Type.Object({
      skill: Type.String({
        description: '技能 id（见「可用技能」清单里的 **id**）',
      }),
    }),
    execute: makeLoadSkillExecute(skills) as never,
  });
}
