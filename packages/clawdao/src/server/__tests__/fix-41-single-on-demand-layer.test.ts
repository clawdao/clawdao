/**
 * fix-41-single-on-demand-layer.test.ts — v1.0.33 / fix-41
 *
 * ## 它守什么
 *
 * fix-41 的核心问题：**按需层（命中技能的完整说明）有两份实现**
 * —— FE 侧一份（`skillRelevance.ts` + `buildSkillDetailForIntent`），
 * sidecar 侧一份（`skill-layers.ts` + `buildOnDemandSkillsBlock`）。
 *
 * ⭐ 而 FE 那份不只是「重复」，它还**更弱**（真实目录 + 真实中文意图实测 28 条）：
 *
 * | 打分器 | 召回率 |
 * |---|---|
 * | FE 侧（已删除） | 17/28 = 60.7% |
 * | sidecar 侧（唯一实现） | **28/28 = 100%** |
 *
 * ⭐⭐ 顺带挖出 sidecar 那份「真机命中 0 次」的**根因**：
 *   SDK 的 `resourceLoader.getSkills()` 返回的是**收窄之后**的副本
 *   （真机只剩「用户自建技能」0~3 条）⇒ 覆盖掉了完整清单 ⇒
 *   按需层对着近乎空的目录打分、`load_skill` 也只能取到那几条。
 *
 * ⇒ 本守卫钉住：
 *   1. ⭐ **预筛器行为**（确定性 / 中文命中 / 不误伤 / topN / minScore / 无重复）；
 *   2. ⭐ **排除清单**（用户禁用的技能不许进按需层）；
 *   3. ⭐⭐ **完整清单优先**（`pickAuthoritativeSkillCatalog`）—— 行为级断言，
 *      不是源码正则；
 *   4. ⭐ **按需层只有一个注入点**（FE 不再注入 + sidecar 用 shared 常量）。
 *
 * @see docs/plans/v1/v1.0.33/fix-41-injected-block-stripping.md
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  selectRelevantSkills,
  pickAuthoritativeSkillCatalog,
  tagsForSkillId,
  categoryForSkillId,
  scoreSkill,
  type SkillLike,
} from '../skills/skill-layers';
import { SKILL_CATALOG } from '../skills/skill-catalog.generated';
import { measureRecall } from '../skills/measure-recall';
import {
  buildSkillDetailBlock,
  SKILL_DETAIL_BLOCK_TITLE,
} from '../../shared/skill-detail-block';
import { stripComments } from './helpers/strip-comments';

// __dirname = packages/clawdao/src/server/__tests__
// ⇒ 上 4 级到 packages/ ⇒ 再进 web 即前端包
const REPO_PACKAGES = resolve(__dirname, '../../../..');
const WEB_SRC = resolve(REPO_PACKAGES, 'web/src');
const PI_RUNTIME_SRC = resolve(__dirname, '../pi-runtime.ts');
const SKILL_LAYERS_SRC = resolve(__dirname, '../skills/skill-layers.ts');

/* ------------------------------------------------- 夹具（复刻真实数据形态） */

/**
 * ⭐ 夹具刻意复刻真实形态：**英文 description + 中文 tags**。
 * （实测：185 条里 164 条带中文 tags；只靠英文 description 做中文意图匹配无效。）
 */
const POOL: SkillLike[] = [
  { name: 'browser-navigate', description: 'Navigate browser to specified URL to open a webpage.', tags: ['浏览器'], category: 'browser' },
  { name: 'browser-click', description: 'Click page elements by CSS selector or text content.', tags: ['浏览器'], category: 'browser' },
  { name: 'schedule-task', description: '创建一个定时任务，按 cron 表达式周期执行。', tags: ['定时'], category: 'scheduled-tasks' },
  { name: 'list-scheduled-tasks', description: '列出所有定时任务。', tags: ['定时'], category: 'scheduled-tasks' },
  { name: 'add-memory', description: '把信息写入系统长期记忆。', tags: ['记忆', '长期'], category: 'memory' },
  { name: 'create-todo', description: '创建一个待办事项。', tags: ['待办'], category: 'uncategorized' },
  { name: 'read-file', description: 'Read file contents.', tags: ['文件', '代码'], category: 'file-system' },
  { name: 'write-file', description: 'Write content to file.', tags: ['文件', '代码'], category: 'file-system' },
  { name: 'web-search', description: '在网络上搜索信息。', tags: ['搜索'], category: 'web-search' },
  { name: 'send-wechat-message', description: '发送微信消息。', tags: ['消息'], category: 'communication' },
  { name: 'xlsx', description: 'Process Excel spreadsheets.', tags: ['表格'], category: 'productivity' },
  { name: 'code-review', description: '审查代码变更。', tags: ['代码'], category: 'developer' },
];

const names = (skills: readonly SkillLike[]): string[] => skills.map((s) => s.name);

/* ------------------------------------------------- ① 预筛器行为 */

describe('fix-41 —— 预筛器（唯一实现）', () => {
  test('⭐ 确定性：同样输入两次调用结果完全相同', () => {
    expect(names(selectRelevantSkills('帮我打开网页看看新闻', POOL))).toEqual(
      names(selectRelevantSkills('帮我打开网页看看新闻', POOL)),
    );
  });

  test('⭐ 候选池顺序打乱 ⇒ 结果集合不变', () => {
    const shuffled = [...POOL].reverse();
    expect(names(selectRelevantSkills('创建一个定时任务', POOL)).slice().sort()).toEqual(
      names(selectRelevantSkills('创建一个定时任务', shuffled)).slice().sort(),
    );
  });

  test('⭐ 中文意图命中 browser 类技能', () => {
    expect(names(selectRelevantSkills('帮我打开这个网址并点击按钮', POOL))).toContain(
      'browser-navigate',
    );
  });

  test('⭐ 「打开网址」命中 browser 而不是无关的中文技能', () => {
    const hit = names(selectRelevantSkills('帮我打开这个网址看看里面的内容', POOL));
    expect(hit).toContain('browser-navigate');
    expect(hit.slice(0, 2).every((n) => n.startsWith('browser'))).toBe(true);
  });

  test('⭐ 文件 / 定时 / 记忆 / 待办 / 表格意图都能命中', () => {
    expect(names(selectRelevantSkills('帮我读一下这个文件的内容', POOL))).toContain('read-file');
    expect(names(selectRelevantSkills('每天早上八点定时跑一次这个任务', POOL))).toContain('schedule-task');
    expect(names(selectRelevantSkills('记住这个偏好，以后都要这样做', POOL))).toContain('add-memory');
    expect(names(selectRelevantSkills('帮我建个待办事项', POOL))).toContain('create-todo');
    expect(names(selectRelevantSkills('帮我处理一下这个表格', POOL))).toContain('xlsx');
  });

  test('⭐ 英文 id 直接出现在意图里 ⇒ 强命中', () => {
    expect(names(selectRelevantSkills('帮我跑一下 code-review', POOL))[0]).toBe('code-review');
  });

  test('⭐ 空意图 / 空池 ⇒ 空结果', () => {
    expect(selectRelevantSkills('', POOL)).toEqual([]);
    expect(selectRelevantSkills('   ', POOL)).toEqual([]);
    expect(selectRelevantSkills('打开网页', [])).toEqual([]);
  });

  test('⭐ 无关意图 ⇒ 命中数很少（不是硬凑）', () => {
    expect(selectRelevantSkills('今天天气真不错啊', POOL).length).toBeLessThanOrEqual(2);
  });

  test('⭐ topN 生效（不会一轮带 20 个技能全文）', () => {
    expect(
      selectRelevantSkills('打开网页读取文件搜索发送消息创建待办', POOL, { topN: 3 }).length,
    ).toBeLessThanOrEqual(3);
  });

  test('⭐ minScore 门槛生效', () => {
    const loose = selectRelevantSkills('读取文件', POOL, { minScore: 0 });
    const strict = selectRelevantSkills('读取文件', POOL, { minScore: 999 });
    expect(loose.length).toBeGreaterThan(strict.length);
    expect(strict).toEqual([]);
  });

  test('⭐ 结果不含重复', () => {
    const hit = names(selectRelevantSkills('打开网页点击按钮读取文件', POOL));
    expect(new Set(hit).size).toBe(hit.length);
  });
});

/* ------------------------------------------------- ② 排除清单 */

describe('fix-41 —— 用户禁用的技能不进按需层', () => {
  test('⭐ 排除清单里的技能不进结果', () => {
    const hit = names(
      selectRelevantSkills('帮我读一下这个文件的内容', POOL, {
        excludeIds: ['read-file'],
      }),
    );
    expect(hit).not.toContain('read-file');
  });

  test('⭐ 排除清单按「短名」也认（前端可能传全名或短名）', () => {
    const hit = names(
      selectRelevantSkills('帮我读一下这个文件的内容', POOL, {
        excludeIds: ['clawdao/skills@read-file'],
      }),
    );
    expect(hit).not.toContain('read-file');
  });

  test('⭐ 空排除清单 ⇒ 行为不变', () => {
    expect(names(selectRelevantSkills('帮我读一下这个文件的内容', POOL, { excludeIds: [] }))).toEqual(
      names(selectRelevantSkills('帮我读一下这个文件的内容', POOL)),
    );
  });
});

/* ------------------------------------------------- ③ tags / 分类补齐 */

describe('fix-41 —— 中文语义层（tags / category）已补齐', () => {
  test('⭐ 构建期目录里的技能都能查到中文标签', () => {
    // ⭐ 没有 tags ⇒ 中文意图召回整体失效（这正是「sidecar 按需层真机命中 0 次」
    //   的原因之二：SDK 发现出来的技能**不带 tags**）。
    const withTags = SKILL_CATALOG.filter((s) => tagsForSkillId(s.id).length > 0).length;
    expect(withTags / SKILL_CATALOG.length).toBeGreaterThan(0.9);
  });

  test('⭐ 分类也能查到（整类意图路由用）', () => {
    expect(categoryForSkillId('browser-navigate')).toBe('browser');
    expect(categoryForSkillId('definitely-not-a-real-skill')).toBe('');
  });

  test('⭐⭐ tags 参与 bigram ⇒ 中文意图能命中', () => {
    // 英文描述 + 中文 tags 的形态下，只有 tags 能让中文意图打中。
    const hit = names(selectRelevantSkills('帮我记一下这个备忘', POOL));
    expect(hit).toContain('add-memory');
  });
});

/* ------------------------------------------------- ④ 完整清单优先（根因） */

describe('fix-41 —— 完整技能清单**不被收窄副本覆盖**', () => {
  test('⭐⭐ 捕获到的完整清单优先（收窄副本盖不掉它）', () => {
    const captured = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    const fallback = [{ name: 'user-skill-only' }];
    expect(pickAuthoritativeSkillCatalog(captured, fallback)).toEqual(captured);
  });

  test('⭐ 捕获为空 ⇒ 用兜底（收窄钩子没跑到时不至于空目录）', () => {
    const fallback = [{ name: 'user-skill-only' }];
    expect(pickAuthoritativeSkillCatalog([], fallback)).toEqual(fallback);
  });

  test('⭐⭐ 兜底**更大**时也不采纳（收窄副本永远不是权威）', () => {
    const captured = [{ name: 'a' }];
    const fallback = [{ name: 'x' }, { name: 'y' }, { name: 'z' }];
    expect(pickAuthoritativeSkillCatalog(captured, fallback)).toEqual(captured);
  });

  test('⭐ 源码层：不得再用收窄副本直接覆盖完整清单', () => {
    const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    expect(src).not.toMatch(/skillCatalogRef\.skills\s*=\s*\(loaded\.skills/);
    expect(src).toContain('pickAuthoritativeSkillCatalog');
  });
});

/* ------------------------------------------------- ⑤ 按需层只有一个注入点 */

describe('fix-41 —— 按需层**只有一个注入点**', () => {
  test('⭐⭐ FE 侧不再注入按需层（两份镜像会同时复现 bug + 漂移）', () => {
    for (const rel of [
      'stage/services/ceo-chat-service.ts',
      'components/SessionPanel/index.tsx',
    ]) {
      const src = stripComments(readFileSync(resolve(WEB_SRC, rel), 'utf-8'));
      expect(src, `${rel} 不得再调 buildSkillDetailForIntent(`).not.toContain(
        'buildSkillDetailForIntent(',
      );
      expect(src, `${rel} 不得再调 buildSkillCatalogDetailed(`).not.toContain(
        'buildSkillCatalogDetailed(',
      );
    }
  });

  test('⭐⭐ FE 侧预筛器镜像文件已删除', () => {
    const mirror = resolve(WEB_SRC, 'services/skills/skillRelevance.ts');
    expect(() => readFileSync(mirror, 'utf-8')).toThrow();
  });

  test('⭐ sidecar 不再产出旧标记（只有一个标记常量）', () => {
    const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    expect(src).not.toContain('[本轮相关技能]');
    expect(src).toContain('buildSkillDetailBlock');
  });

  test('⭐ sidecar 侧不再有第二个「块构造器」', () => {
    const src = stripComments(readFileSync(SKILL_LAYERS_SRC, 'utf-8'));
    expect(src).not.toContain('buildOnDemandSkillsBlock');
  });

  test('⭐⭐ 块的标题与 web 读侧剥离器共用**同一个常量**', () => {
    const block = buildSkillDetailBlock([
      { id: 'read-file', description: 'Read file contents.', path: '/s/read/SKILL.md' },
    ]);
    expect(block.startsWith(SKILL_DETAIL_BLOCK_TITLE)).toBe(true);
    // ⭐ 标题之后必须紧跟 `\n\n### `（web 侧剥离器的结构探针）。
    expect(block).toContain(`${SKILL_DETAIL_BLOCK_TITLE}\n\n### `);
    expect(block).toContain('/s/read/SKILL.md');
  });

  test('⭐⭐⭐ 块标题是**磁盘格式契约**（历史数据靠它剥离 ⇒ 不许改）', () => {
    // ⚠️⚠️ 真机历史数据（`~/ClawDao/sessions/` 958 条 user 消息，其中 **47 条**
    //   带这个块）用的就是这个字面量 ⇒ **改它 ⇒ 历史数据剥不掉** ⇒
    //   用户截图的那个 bug 原样复现（而且只在老会话上复现 ⇒ 更难查）。
    // ⇒ 标题**冻结**在这里；要改标题 ⇒ 必须同时保留旧标题的剥离能力。
    //   ⭐ 注意这条断言是**对着字面量**的，不是对着常量自身
    //   （对着自己 ⇒ 恒绿 ⇒ 变异直接漏过 —— 本仓已因此踩坑三次）。
    expect(SKILL_DETAIL_BLOCK_TITLE).toBe('## 本轮相关技能详解');
  });
});

/* ------------------------------------------------- ⑥ 接线级守卫 */

describe('fix-41 —— 接线级守卫（防止根因被改回去）', () => {
  const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));

  test('⭐⭐ 按需层真的把「禁用清单」传给了预筛器', () => {
    // ⚠️ 这是**接线**：纯函数测对了，接线断了照样失效
    //   （fix-38 的教训：「同一份真相源被漏掉一处」）。
    expect(src).toContain('excludeIds: req.disabledSkillIds');
  });

  test('⭐⭐ 请求体确实声明了 `disabledSkillIds`（协议面）', () => {
    expect(src).toContain('disabledSkillIds?: string[]');
  });

  test('⭐⭐ 按需层真的调用了 shared 的块构造器', () => {
    expect(src).toContain('buildSkillDetailBlock(');
    // ⚠️ 注入点必须在**每轮 prompt 尾部**（system prompt 是会话创建时钉死的
    //   ⇒ 逐轮变它会每轮重建会话、丢对话）。
    expect(src).toMatch(/enhancedPrompt\s*=\s*`\$\{enhancedPrompt\}\\n\\n\$\{block\}`/);
  });

  test('⭐ 技能清单捕获时补上了 tags / category（中文语义层）', () => {
    expect(src).toContain('tags: tagsForSkillId(s.name)');
    expect(src).toContain('category: categoryForSkillId(s.name)');
  });
});

/* ------------------------------------------------- ⑦ 召回率（合并后不降） */

describe('fix-41 —— 召回率不下降', () => {
  test('⭐⭐ 真实目录 + 真实中文意图 ⇒ 召回率 ≥ 95%（FE 那套只有 60.7%）', () => {
    const report = measureRecall();
    const detail =
      `目录 ${report.catalogSize} · 计分意图 ${report.scored} · 命中 ${report.hit} ` +
      `· 召回率 ${(report.rate * 100).toFixed(1)}%` +
      (report.misses.length
        ? `\n未命中：${report.misses.map((m) => `「${m.intent}」`).join(' / ')}`
        : '');
    expect(report.rate, detail).toBeGreaterThanOrEqual(0.95);
  });

  test('⭐ 曾经两侧都漏的那条现在命中（合并补齐了别名族）', () => {
    // 「帮我写一段前端界面设计」⇒ 期望 frontend-design
    // （原先别名只有「设计稿」，而用户说的是「界面设计」⇒ 两侧都漏）。
    const hit = names(
      selectRelevantSkills(
        '帮我写一段前端界面设计',
        SKILL_CATALOG.map((s) => ({
          name: s.id,
          description: s.description,
          tags: s.tags,
          category: s.category,
        })),
      ),
    );
    expect(hit.some((n) => n.includes('frontend-design'))).toBe(true);
  });

  test('⭐ 分数是单调的：更贴近意图的技能分更高', () => {
    const pool = SKILL_CATALOG.map((s) => ({
      name: s.id,
      description: s.description,
      tags: s.tags,
      category: s.category,
    }));
    const nav = scoreSkill('帮我打开这个网址', pool.find((s) => s.name === 'browser-navigate')!);
    const far = scoreSkill('帮我打开这个网址', pool.find((s) => s.name === 'add-memory')!);
    expect(nav).toBeGreaterThan(far);
  });
});
