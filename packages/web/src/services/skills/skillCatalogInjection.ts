/**
 * services/skills/skillCatalogInjection.ts — v1.0.33 / plan 074 W2：**技能目录注入的唯一入口**
 *
 * ## 为什么要有这一层
 *
 * plan 074 W2 把技能目录从「48,205 字符的完整目录」改成三段式：
 *
 * | 层 | 位置 | 内容 | 逐轮变化？ |
 * |---|---|---|---|
 * | **恒定层** | system prompt | 分类 + 每行 id 清单（+ browser 工具名映射） | ❌ 必须不变 |
 * | **按需层** | 每轮 prompt 尾部 | 命中技能的完整说明 | ✅ 按意图变 |
 * | `load_skill` 工具 | 工具调用 | 任意技能全文 | 按需 |
 *
 * ⚠️ **恒定层必须逐轮不变**：Pi SDK 的 system prompt 是**会话创建时钉死**
 * 的，且**进了会话指纹**（`pi-runtime.ts:sessionFingerprint`）⇒ 逐轮变它
 * 会**每轮重建会话**（对话丢失）。放尾部还额外保住 provider 的前缀缓存
 * （只认前缀）。
 *
 * ## 为什么是「唯一入口」
 *
 * 技能目录原先有**两个**注入点（CEO 的 `buildCeoSystemPrompt` 与
 * SessionPanel 的 `chatWithCharacter`），各自拼各自的 ⇒ 改一处漏一处，
 * 就会出现「一半路径用新形态、一半路径还在烧 48K」的分裂状态
 * （coding-standards §10 单一机制）。
 *
 * ⇒ 两个注入点都只调这里；拼装细节（池、排序、预筛）收在这一层。
 *
 * ## ⭐⭐ v1.0.33 / fix-41：**按需层不再由前端注入**
 *
 * ⚠️ 原来前端有一份按需层（`buildSkillDetailForIntent`）——它把命中技能的
 *   完整说明**拼进用户消息正文尾部**再发给 sidecar ⇒
 *
 *   ① 用户气泡里混进了「## 本轮相关技能详解」那一大坨（重启后尤其明显）；
 *   ② 与 sidecar 侧那份是**两份镜像实现**（两套已经漂移的算法）。
 *
 * ⇒ fix-41 把按需层**收敛到 sidecar 一处**（`server/pi-runtime.ts`），
 *   前端这份**已删除**；块格式与标记改由 `shared/skill-detail-block.ts`
 *   共享 ⇒ web 读侧剥离器与 sidecar 注入器引用**同一个常量**。
 *
 * ⭐ 前端仍然负责两件事：
 *   - **恒定层**（system prompt 里的 id 清单）—— 逐轮不变，本就该在前端；
 *   - **禁用清单**（`getDisabledSkillIds`）—— 启用/禁用是 UI 偏好状态，
 *     随请求下发给 sidecar，由 sidecar 的唯一预筛器排除。
 *
 * ## 单一真值
 *
 * 技能**内容**的真值是 `scannedSkills.ts`（构建期扫描 `src/skills/` 生成）；
 * 技能**启用状态**的真值是 `skillService`（用户可逐条开关）。
 * 本模块只做组合，不新建第二份索引。
 */
import { skillService } from './skills';
import type { Skill } from './skills';
import { buildSkillCatalogShort } from './scannedCatalog';

/**
 * 确保技能服务已初始化（幂等）。
 *
 * ## 为什么需要
 *
 * `skillService.init()` 目前**只在 UI 组件的挂载 effect 里被调**
 * （`CapabilityDropdown` / `SkillsPanel` / `SkillSelector` …）——
 * 也就是说「技能清单什么时候可用」取决于**哪个 UI 先挂载**。
 *
 * 平时没问题（`CapabilityDropdown` 在 SessionPanel 里常驻 ⇒ 启动即 init），
 * 但它终究是**竞态**：若某个会话在 init 完成前被创建，
 * 它的 system prompt 里的技能目录会是**空的** ⇒
 * LLM 完全看不到技能（而 system prompt 在 SDK 里是**会话创建时钉死**的
 * ⇒ 这个会话后续再补也补不回来）。
 *
 * ⇒ 在构造提示词前先 `await` 一次（`init()` 幂等，重复调用零成本）。
 */
export async function ensureSkillPoolReady(): Promise<void> {
  try {
    await skillService.init();
  } catch (err) {
    // 初始化失败（store 不可用 / 用户技能目录读不了）⇒ 降级为「无技能目录」，
    // 但**绝不能**因此让整个聊天失败。
    console.warn('[skills] skillService.init() failed (non-fatal):', err);
  }
}

/**
 * 已启用的技能池。
 *
 * ⚠️ 用 `getEnabledSkills()` 而不是全量 `SCANNED_SKILLS`：
 * 用户关掉的技能**不该**出现在 LLM 面前（这与 W2 之前的
 * `skillService.buildSkillCatalog()` 语义一致 —— 它内部也是
 * `this.skills.filter(s => s.enabled)`）。
 */
export function getEnabledSkillPool(): Skill[] {
  try {
    return skillService.getEnabledSkills();
  } catch {
    // SkillService 未初始化（极早期 / 单测环境）⇒ 退化为空池，
    // 调用方据此省略整段技能目录，而不是抛错打断聊天。
    return [];
  }
}

/**
 * **恒定层**：进 system prompt 的技能目录（逐轮必须不变）。
 *
 * @param pool 技能池；不传则取已启用技能
 * @param options.allowBrowser
 *   ⭐ v1.0.33 / plan 075 W3：**浏览器操控开关关掉时，不列 browser 技能**。
 *   原因：开关关掉 ⇒ sidecar 会把 browser 类工具**剥离**
 *   （`pi-runtime.ts` 的 `allowBrowser=false → browser-class tools stripped`）
 *   ⇒ 恒定层还列着 browser 技能就是在**广告一批调不通的工具**
 *   （LLM 会去调不存在的 `mcp__playwright__*`）。
 */
export function buildConstantSkillCatalog(
  pool?: Skill[],
  options: { allowBrowser?: boolean } = {},
): string {
  const p = pool ?? getEnabledSkillPool();
  if (p.length === 0) return '';
  const filtered =
    options.allowBrowser === false
      ? p.filter((s) => s.category !== 'browser' && !s.id.startsWith('browser'))
      : p;
  if (filtered.length === 0) return '';
  return buildSkillCatalogShort(filtered);
}

/**
 * ⭐ v1.0.33 / fix-41 —— **用户禁用的技能 id 清单**（供 sidecar 排除）。
 *
 * ⚠️ 为什么是「禁用清单」而不是「启用清单」：
 *   启用清单有 185 条 ⇒ 每轮请求体多 ~5KB；禁用清单通常为空 ⇒ 每轮开销可忽略。
 *
 * ⚠️ 为什么由前端算：**启用/禁用是 UI 偏好状态**（存在 Tauri store 里），
 *   sidecar（Bun 进程）读不到 ⇒ 状态归前端下发、**机制**（怎么召回）归 sidecar。
 *
 * @returns 禁用清单；技能服务未初始化时返回空数组（= 不排除任何技能）
 */
export function getDisabledSkillIds(): string[] {
  try {
    const all = skillService.getSkills();
    const enabled = new Set(skillService.getEnabledSkills().map((s) => s.id));
    return all.filter((s) => !enabled.has(s.id)).map((s) => s.id);
  } catch {
    // SkillService 未初始化（极早期 / 单测环境）⇒ 不排除任何技能，
    // 绝不能因为拿不到偏好就让技能整体失联。
    return [];
  }
}
