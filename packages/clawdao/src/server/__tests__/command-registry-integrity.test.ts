/**
 * plan 076 W3 —— **命令注册表完整性**守卫。
 *
 * ⭐ 它守的是 2026-10-22 真实踩到的两类事故：
 *
 * ① **文件被覆盖** ⇒ registry 里某个 handler 变成 `undefined`
 *    （新建 `commands/templates.ts` 时覆盖了同名的「员工模板」文件
 *     ⇒ `employee_template_write` 的 handler 消失 ⇒ 运行时才炸）。
 *
 * ② ⭐⭐ **「遍历所有命令」的守卫绝不能真的执行它们**
 *    —— 第一版这么写了：把每条命令用**空参数**跑一遍
 *    ⇒ `remove_directory` 拿到空路径 ⇒ **把工作目录整个删了**
 *    （那次真的把 `packages/clawdao/` 删没了）。
 *    ⇒ 现在只**查表**（`handlerFor`），**一个命令都不执行**。
 *
 * ## 两条断言
 *
 * ① **每个注册的命令，handler 都得是个函数**（只查表）
 * ② **`commands/` 下每个文件导出的函数，都得被注册**
 *    —— 覆盖「导出了但没人用 ⇒ 功能悄悄消失」。
 *    （有少量内部辅助函数不注册，用 `ALLOWED_UNREGISTERED` 显式登记。）
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { handlerFor, implementedCommands } from '../commands/registry';

/* ---------------------------------------------------------- 读命令文件 */

/** `commands/` 目录里每个文件导出的函数名。 */
function exportedFunctions(dir: string): Array<{ file: string; names: string[] }> {
  const out: Array<{ file: string; names: string[] }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.ts')) continue;
    if (entry.name.endsWith('.d.ts')) continue;
    const src = readFileSync(join(dir, entry.name), 'utf8');
    const names = new Set<string>();
    // export function foo / export async function foo / export const foo = ...
    const fnRe = /export\s+(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    let m: RegExpExecArray | null;
    while ((m = fnRe.exec(src)) !== null) names.add(m[1]);
    const constRe = /export\s+const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g;
    while ((m = constRe.exec(src)) !== null) names.add(m[1]);
    out.push({ file: entry.name, names: [...names] });
  }
  return out;
}

/* --------------------------------------------------- 允许不注册的导出 */

/**
 * ⭐ 明确登记「导出了但**不是**命令」的内部辅助。
 *
 * ⚠️ 这张表是**白名单**：新加一个不注册的实现时，必须在这里登记理由 ——
 *   否则守卫会红 ⇒ 「为什么它没被注册」必须有人回答。
 */
const ALLOWED_UNREGISTERED: Record<string, string> = {
  // 路径与存储helper（被别的命令文件复用）
  templatesDir: '员工模板目录helper（被 employee_template_* 用）',
  resolveTemplatePath: '员工模板路径解析helper（被 employee_template_* 用）',
  // 测试专用
  __setTemplateStorePathForTests: '测试专用：换存储位置',
  __setDelegationStorePathsForTests: '测试专用：换存储位置',
  __resetAgentBusForTests: '测试专用：重置连接状态',
  __resetProjectRuntimeForTests: '测试专用：清空进程登记表',
  // 分类/判定helper（不是命令）
  classifyEndpoint: '端点状态判定helper（被 endpoints_snapshot 用）',
  validateNoInjection: 'shell 注入校验helper（被 project_start 用）',
  isBusConnected: '总线连接状态查询helper',
  listAllEmployees: '跨组织员工查询helper（被 airi_bus_list_agents 用）',
  cosineSimilarity: '余弦相似度helper（kb 搜索内部用）',
  // ⭐ v1.0.38 / plan 166 W0-1 —— **chunk 主键的唯一实现**（kb_insert_chunks 内部用；
  //   W1-2 索引下沉后空间索引器也调它）。不是前端命令。
  makeChunkId: 'chunk 主键派生helper（hash(file_path)+index；kb_insert_chunks 内部用）',
  // ⭐ v1.0.38 / plan 166 W0-4 —— 垃圾箱内部 helper（delete_entry / trash_* 调用；不是前端命令）
  moveToTrash: '移入垃圾箱helper（commands/fs.ts#deleteEntry 调用）',
  isInsideTrash: '是否在垃圾箱内判定helper（delete_entry 用：删垃圾箱里的东西 = 彻底删除）',
  removeTrashRowsUnder: '清垃圾箱记录行helper（delete_entry 删垃圾箱子目录时用）',
  // ⭐ 安全审计 2026-12-07 —— 路径安全 helper（ensure_directory / remove_directory / path_exists 用；不是前端命令）
  guardUserHomePath: 'renderer 路径安全校验helper（与 Rust path_guard.rs 判据同源；写侧命令内部用）',
  TRASH_DIR_NAME: '垃圾箱目录名常量（.trash；fs.ts 列表/搜索隐藏用）',
  TRASH_RETENTION_DAYS: '垃圾箱保留期常量（30 天；trash_list 默认值）',
  // ⭐ v1.0.38 / plan 166 W2-6 —— L4 AI 整理的内部 helper / 常量（不是前端命令）
  readProposal: '读单条提案helper（space_ai_proposal_decide / apply 共用）',
  failStaleRunningRuns: '陈旧 running 标失败helper（space_ai_due / space_ai_run_begin 共用）',
  toProposalRow: '提案行 → 接口形状helper（列表 / decide / apply 共用）',
  addTagsToContent: 'frontmatter 补标签纯函数（apply 内部用 + 单独测边界）',
  SPACE_AI_FREQUENCIES: '周期取值常量（settings 校验 + 前端文案）',
  SPACE_AI_TRIGGERS: '触发方式常量（run_begin 校验）',
  SPACE_AI_PROPOSAL_KINDS: '提案 kind 白名单（finish 校验的唯一真值）',
  SPACE_AI_MAX_FILES: '单次候选上限（超出的排队到下次）',
  SPACE_AI_SUMMARY_CHARS: '短摘要长度上限（不灌全文）',
  SPACE_AI_MAX_HEADINGS: '每文件送进模型的标题数上限',
  SPACE_AI_MAX_LINKS: '每文件送进模型的链接数上限',
  SPACE_AI_MAX_TAGS: '每文件标签数上限 / 单条提案标签数上限',
  SPACE_AI_MAX_PROPOSALS: '单次运行提案条数上限',
  SPACE_AI_TITLE_MAX_CHARS: '提案标题长度上限',
  SPACE_AI_REASON_MAX_CHARS: '提案理由长度上限',
  SPACE_AI_TAG_MAX_CHARS: '单个标签长度上限',
  SPACE_AI_BODY_MAX_CHARS: '新建主题页正文长度上限',
  SPACE_AI_PAYLOAD_MAX_CHARS: '仅提示类提案载荷序列化长度上限',
  SPACE_AI_MAX_OUTPUT_TOKENS: '建议给模型的输出 token 上限（脚本与 begin 的 budget 共用）',
  SPACE_AI_WEEKLY_MS: '每周窗口毫秒数（space_ai_due 用）',
  SPACE_AI_MONTHLY_MS: '每月窗口毫秒数（space_ai_due 用）',
  SPACE_AI_RUNNING_STALE_MS: 'running 超过多久算中断（不永久挡路）',
  SPACE_AI_DECISIONS: '提案决定取值（ignored / acknowledged）',
  // ⭐ v1.0.38 / plan 166 W2-3 —— L2 分类 / L3 深度 / 共享摘录的内部 helper 与常量（不是前端命令）
  readCachedSummary: 'L2 缓存摘要唯一读点helper（space-ai-organize.ts#readSummary 调用）',
  failStaleClassifyRuns: '陈旧 classify running 标失败helper（begin / due 共用）',
  isDeepTrigger: '是否 deep 触发判定helper（budgetForTrigger 用）',
  budgetForTrigger: '按 trigger 选输入预算helper（run_begin 用）',
  isTempArtifact: '临时产物文件名判定helper（L1 规则 + L2 候选集共用；单一机制）',
  readSpaceFileExcerpt: '空间文件短摘录唯一读取helper（L2 / L4 共用）',
  deriveSpaceFileTitle: '文件显示标题派生helper（L2 / L4 共用）',
  SPACE_AI_DEEP_MAX_FILES: 'L3 深度整理候选上限',
  SPACE_AI_DEEP_SUMMARY_CHARS: 'L3 深度整理摘要长度上限',
  SPACE_AI_DEEP_MAX_HEADINGS: 'L3 深度整理每文件标题数上限',
  SPACE_AI_DEEP_MAX_LINKS: 'L3 深度整理每文件链接数上限',
  SPACE_AI_DEEP_MAX_TAGS: 'L3 深度整理每文件标签数上限',
  SPACE_AI_DEEP_MAX_OUTPUT_TOKENS: 'L3 深度整理输出 token 上限',
  SPACE_AI_CLASSIFY_CATEGORIES: 'L2 分类白名单（finish 校验的唯一真值）',
  SPACE_AI_CLASSIFY_TRIGGERS: 'L2 触发方式常量（begin 校验）',
  SPACE_AI_CLASSIFY_MAX_FILES: 'L2 单次候选上限（超出的排队到下次）',
  SPACE_AI_CLASSIFY_EXCERPT_CHARS: 'L2 送进模型的摘录长度上限（不灌全文）',
  SPACE_AI_CLASSIFY_SUMMARY_CHARS: 'L2 落库摘要长度上限',
  SPACE_AI_CLASSIFY_MAX_HEADINGS: 'L2 每文件送进模型的大纲数上限',
  SPACE_AI_CLASSIFY_MAX_TAGS: 'L2 每文件送进模型的标签数上限',
  SPACE_AI_CLASSIFY_MAX_OUTPUT_TOKENS: 'L2 建议给模型的输出 token 上限',
  SPACE_AI_CLASSIFY_RUNNING_STALE_MS: 'L2 running 超过多久算中断（不永久挡路）',
  // 既有 helper（迁移前就在，不是命令）
  __resetAgentProcessesForTests: '测试专用：重置 agent 进程登记表',
  __resetMcpServersForTests: '测试专用：重置 MCP 服务器表',
  // ⭐ v1.0.39 / plan 172 W1-1 —— 用户清单条目的字段裁剪helper
  //   （`mcp_registry_upsert_user_server` 内部用；不是前端命令）。
  sanitizeUserServerEntry: '清单条目字段白名单裁剪helper（mcp_registry_upsert_user_server 用；不是前端命令）',
  __setGitAvailableForTests: '测试专用：钉死「有没有 Git」（fix-09 的无 Git 兜底路径要能离线测）',
  __setDownloadOverrideForTests: '测试专用：替换下载实现（fix-09 的兜底路径要能离线测）',
  __resetInstallOverridesForTests: '测试专用：清掉安装族的注入缝',
  resolvePath: '路径归一化helper（fs-path 模块的公共入口）',
  // ⭐ v1.0.38 / plan 166 W0-8 —— **空间根的唯一读取入口**（不是前端命令）。
  //   W1-2 索引下沉 / W1-8 提示词段 / W1-9 空间工具面都只能调它，
  //   不许各自 `getClawdaoHome()` 冒充空间根（用户自定义过之后会指错目录，
  //   而且永远不会变红）。W0-8 阶段尚无调用点，W1 接入。
  resolveSpaceRoot: '空间根唯一读取入口helper（plan 166 W1-2/W1-8/W1-9 调用；不是前端命令）',
  // ⭐ v1.0.39 / plan 184 —— 空间根落点迁移（启动时调，不是前端命令）
  defaultSpaceRoot: '默认空间根（= <clawdaoHome>/workspace）唯一实现；plan 184 D1',
  migrateSpaceRootToWorkspace:
    '启动时一次性把「旧默认根」迁到 <clawdaoHome>/workspace；plan 184 D3（幂等；用户自定义根不动）',
  isWithin: '路径是否在根内helper（fs-path 模块的公共入口）',
  isAllowedProxyPath: '代理路径白名单helper（pi gateway 用）',
  parseField: '触发器字段解析helper（定时任务用）',
  validateTriggerConfig: '触发器配置校验helper（定时任务用）',
  sanitizeRuntimePrefs: '执行参数净化helper（定时任务用；v1.0.35 plan 133）',
  calculateNextRunFrom: 'cron 下次执行时间计算helper（定时任务用）',
  calculateNextRun: 'cron 下次执行时间计算helper（定时任务用）',
  formatTime: '时间格式化helper（fs 命令用）',
  tokenizeForFts: 'FTS 分词helper（memory 全文检索用）',
  auditDir: '审计目录helper',
  auditRecent: '最近审计记录helper',
  urlHostSlug: 'URL → slug helper（服务清单用）',
  // task / aigc 族内部 helper（不是命令）
  updateTaskStatus: '任务状态推进helper（供调度器调用，不是前端命令）',
  __resetAigcRuntimeForTests: '测试专用：重置模型实例登记表',
  __resetRemoteProxyForTests: '测试专用：重置代理端点与服务器状态',
  __resetModuleBusForTests: '测试专用：重置模块总线状态',
  aigcModelsDir: '模型目录查询helper（诊断用）',
  scanModelPackages: '模型包扫描helper（aigc_scan_models 的实现体）',
  // 解析 / 判定helper（不是命令）
  parseSourceUrl: '源码地址解析helper（install_remote_app / install_source_info 共用）',
  archiveCandidates: '归档直链推导helper',
  gitAvailable: '本机 Git 探测helper',
  tierToApprovalMode: 'tier → approval_mode 映射helper',
  remoteProxyStatus: '端点状态helper（代理服务器 /status 路由用）',
  proxyRequest: '代理转发helper（remote_proxy_submit 的实现体）',
  proxyHealth: '端点健康检查helper（代理服务器 /health 路由用）',
  BUS_MESSAGE_TOPIC: '总线消息 topic 常量（前端按它订阅）',
  BUS_SELF_ID: 'sidecar 在总线上的身份常量',
  // ⭐ v1.0.37 / plan 150 —— 本地模型服务的**端口归属判定**helper
  //   （aigc_start_model / aigc_get_model_status 共用；不是前端命令）。
  //   为什么单独成文件：这条判据（端口有没有注入进启动参数）是「本地模型
  //   连得上」的唯一真值，必须**只有一份** ⇒ 单独成模块 + 单独可测。
  PORT_PLACEHOLDER: '端口占位符常量（${PORT}，sidecar 分配端口后替换进启动参数）',
  usesPortPlaceholder: '端口注入判定helper（aigc_start_model 用）',
  parseServicePort: 'stdout 端口解析helper（aigc_start_model 用）',
  createServicePortParser: 'stdout 行缓冲端口发现器helper（aigc_start_model 用）',
  // ⭐ v1.0.38 / plan 166 W1-1 —— 空间索引的内部实现（不是前端命令）
  //   `space_index_scan` / `space_index_status` 已注册；下面是它们与
  //   `search_content` 候选筛选共用的纯函数 / 常量（守卫与测试直接调）。
  segmentCjk: '字符级切分（索引写入与查询串**共用**的唯一实现，W0-7 裁决）',
  hasAsciiAlnum: 'ASCII 判定helper（buildFtsMatchQuery 用：含 ASCII ⇒ 不走 FTS）',
  buildFtsMatchQuery: 'FTS MATCH 表达式构造helper（ftsCandidatePaths 用）',
  parseSpaceFile: 'frontmatter / 标签 / 标题 / 链接解析helper（space_index_scan 用）',
  ftsCandidatePaths: 'search_content 的候选文件集提供者（模块尾注册进 fs.ts）',
  SPACE_INDEX_EXTENSIONS: '索引白名单扩展名常量（space_index_status 如实回报）',
  SPACE_INDEXABLE_EXTENSIONS: 'W1-6 可索引扩展名（= 链接可解析 + csv/docx；space_index_status 如实回报）',
  SPACE_INDEX_EXTRACTED_EXTENSIONS: 'W1-6 需要抽取的扩展名（扫描与内容检索共用）',
  // ⚠️ 2026-12-07 / plan 167 N2：`EXTRACT_MAX_INPUT_BYTES` 随 `commands/extract-text.ts`
  //   一起删除（该命令在 W0-4 后零调用方）。守卫 ② 会抓僵尸白名单条目 ⇒ 必须摘掉。
  SPACE_INDEX_MAX_FILE_BYTES: '单文件上限常量（与 search_content 默认一致）',
  SPACE_INDEX_MAX_FILES: '单次扫描文件数闸门常量',
  // ⭐ v1.0.38 / plan 166 W1-1 —— fs.ts 为索引候选筛选新增的两个导出
  SEARCH_SKIPPED: '搜索跳过目录集（space-index.ts 复用，保证两边跳同一批目录）',
  setContentCandidateProvider: '候选文件集提供者的**唯一注册点**（space-index.ts 模块尾调用）',
  setContentBoostProvider: '评价加权提供者的**唯一注册点**（space-rating.ts 模块尾调用；W2-4）',
  statOf: 'stat helper（fs-content-search.ts 复用，避免第二份实现）',
  __spaceIndexTestHooks: '测试专用：扫描事务进行中的钩子（验证单飞，不嵌套事务）',
  rootOnly: '只取 root 的入参 helper（fs-content-search.ts 复用）',
  // ⭐ v1.0.38 / plan 166 W1-3 —— 链接 / 标签 / 大纲查询的内部实现（不是前端命令）。
  //   `space_backlinks` / `space_tags` / `space_file_meta` 已注册
  //   （`space_link_graph` 已于 2026-12-07 / plan 167 W0-1 删除：实测零调用的僵尸）；
  //   下面是它们共用、且被守卫直接调的纯函数 / 常量。
  toRelativeSpacePath: '入参归一helper（绝对/相对 → 相对根；越界抛错）',
  resolveSpaceLinkTarget: '链接解析纯函数（wiki/md 两套规则；边集的唯一解析来源）',
  buildSpaceEdges: '边集构造helper（反向链接与图谱**共用**，不许各写一份）',
  SPACE_TAG_FILES_LIMIT: '单标签文件数上限常量（防热门标签把响应撑爆）',
  SPACE_GRAPH_MAX_NODES: '图谱节点数上限常量（防超大空间把渲染进程拖死）',
  // ⭐ v1.0.38 / plan 166 W1-4 —— 向量层的常量（6 条 space_vector_* 命令已注册）
  SPACE_VECTOR_KB_ID: '空间向量块的 knowledge_base_id 常量（不把根路径编进去，否则换根后老向量永远删不掉）',
  SPACE_VECTOR_PENDING_LIMIT: '单次待处理文件数上限常量',
  // ⭐ v1.0.38 / plan 166 W2-3 / W2-4 —— 评价与成稿判定的内部实现
  //   （`space_rate_file` / `space_file_rating` 已注册；下面是它们共用、且被守卫直接调的）。
  SPACE_RATINGS: '用户能给的三个评价常量（rating 写入前的取值白名单）',
  // ⭐ plan 166 §4.29 —— 整理派工的非命令导出（buildTidyDispatchPrompt 由
  //   space_ai_dispatch 内部调用；常量与解析器供测试断言）
  ensureTidier: '整理员解析/创建 helper（space_ai_dispatch / space_ai_prepare 共用，单独导出便于单测）',
  buildTidyPrompt: '⭐ v1.0.38 整理任务说明的**唯一**组装实现（派工与 prepare 共用；纯函数）',
  TIDY_EMPLOYEE_NAME: '固定整理员的名字常量（解析与创建的唯一真值）',
  TIDY_EMPLOYEE_SYSTEM_PROMPT: '整理员 system_prompt（创建时写入的唯一真值）',
  // ⭐ v1.0.38 —— 整理链路的内部 helper / 常量（都不是前端命令）
  toRuleCovered: 'L1 候选 → 说明里的「规则层已覆盖」清单（纯函数）',
  TIDY_RULE_COVERED_MAX: '「已覆盖」清单最多列多少条（防说明膨胀）',
  tidySessionKeyFor: '整理员固定会话 key 的唯一拼法（派工 / prepare 共用）',
  markTidySessionPrepared: '打「只读整理轮」标记（space_ai_prepare 用）',
  clearTidySessionPrepared: '清「只读整理轮」标记（回合结束用）',
  isTidySessionPrepared: '读「只读整理轮」标记（pi-runtime 算工具面用）',
  clearAllTidySessionsPrepared: '清全部标记（取消运行时用；一次最多一轮在飞）',
  settleTidyRunIfRunning: '把还在 running 的运行如实收口成 failed（派工 / 回合结束共用）',
  settleTidyRunsOnTurnEnd: '回合结束收口钩子（pi-runtime 的 finally 调它）',
  isUnderTempDir: '⭐ 路径是否落在临时目录里（L1 规则 + 候选排序共用；名字表白名单在 workspace-hygiene）',
  shallowBudget: '浅处理预算（不灌摘要 / 覆盖面更大；spaceAiRunBegin 的 shallow 分支用）',
  buildPriorityContext: '排序与元数据需要的边统计（唯一实现）',
  priorityScore: '单文件「值得整理」优先级（只影响顺序，不产出建议）',
  sortByPriority: '按优先级排序（同分按路径 ⇒ 确定性）',
  // ⭐ v1.0.38（真机 2026-12-08）—— 提示词体积预算（不是命令；run_begin / buildTidyPrompt 共用）
  SPACE_AI_PROMPT_MAX_CHARS: '任务说明字符硬上限（真机 649 候选 ≈ 18.3 万 token 挤爆本地 6.5 万窗口）',
  formatTidySize: '人类可读大小（任务说明里的候选行用）',
  tidyFileLine: '任务说明里一行候选的**唯一**格式（体积估算与真正发出去的文本共用，防漂）',
  takeWithinPromptBudget: '按「条数 + 字符」双闸门取候选（惰性；预算外的一个都不求值）',
  supersedeStaleTidyRun: '⭐⭐ 新一轮 prepare 前：会话没有在飞回合 ⇒ 顶掉上一轮 running（真机：重启后内存标记丢失 ⇒ 按钮变一次性）',
  TEMP_DIR_PROTECTED_SAMPLES: '临时目录清单里最多回几个受保护文件例子（只给用户看原因）',
  tempDirOf: '一个索引路径属于哪个**最外层**临时目录（纯函数；与 L1 的 isUnderTempDir 同口径）',
  SPACE_AI_SHALLOW_MAX_FILES: '浅处理候选上限（元数据便宜 ⇒ 覆盖面更大）',
  SPACE_AI_SHALLOW_MAX_HEADINGS: '浅处理每文件标题数上限',
  SPACE_AI_SHALLOW_MAX_LINKS: '浅处理每文件链接数上限',
  SPACE_AI_SHALLOW_MAX_TAGS: '浅处理每文件标签数上限',
  SPACE_AI_SHALLOW_SUMMARY_CHARS: '浅处理摘要长度（恒 0 = 不读盘不送模型）',
  SPACE_AI_READ_MAX_FILES: '标准档深读文件数上限（任务说明里的硬预算）',
  SPACE_AI_READ_MAX_FILES_DEEP: 'deep 档深读文件数上限',
  SPACE_AI_READ_MAX_BYTES: '每次 space_read 的 maxBytes 上限',
  PRIORITY_STALE_DAYS: '排序用的「久未修改」天数（与 L1 默认同口径）',
  deriveSpaceMaturity: '⭐ 成稿判定的**唯一**实现（纯函数；maturity 是派生值，不落库）',
  // ⭐ v1.0.38 / plan 166 W2-3 —— L1 规则层的常量（`space_organize_scan` 已注册）
  SPACE_ORGANIZE_REASONS: 'L1 规则清单（按建议强度排序；候选排序主键）',
  SPACE_ORGANIZE_DEFAULT_STALE_DAYS: '孤立草稿默认超期天数常量（180 天）',
  SPACE_ORGANIZE_MAX_CANDIDATES: '单次候选数上限常量（预算闸门）',
  SPACE_ORGANIZE_MAX_CANDIDATES_CEILING: '调用方能把候选上限调到多大（防参数把响应撑爆）',
  SPACE_ORGANIZE_MAX_STALE_DAYS: '超期天数上限常量（十年；再大等于关掉这条规则）',
  loadSpaceIndexRows: '⭐ kb_file_index 整行的**唯一**读取实现（space-links 导出；L1 规则层复用，不许第二份 SQL）',
  // ⭐ v1.0.38 / plan 166 W2-5 —— 链接校验的内部实现（`mklink_verify` / `mklink_verify_all` 已注册）
  collectKbIdentities: '链接校验的真值收集helper（fail-closed：空集/未知库一律跳过，守卫直接调它）',
  // ⭐ v1.0.38 / plan 166 W2-1 —— 持久化图谱的常量（`kg_sync` / `kg_graph` / `kg_status` 已注册）
  KG_FILE_PREFIX: '文件节点 id 前缀常量（file:<相对路径>；不把根路径编进 id）',
  KG_MEMORY_PREFIX: '记忆节点 id 前缀常量（memory:<记忆 id>）',
  // ⭐ v1.0.39 / plan 179 —— 换账号换本机 instanceId 的内部实现
  //   （issue 注册命令在 409 冲突时调用；导出仅为让 plan179 测试注入 register）。
  rebindInstanceIfConflict: '实例身份冲突重绑helper（issue 注册命令内部用；plan179 测试注入 register）',
};

/* --------------------------------------------------------------- 断言 */

describe('命令注册表完整性', () => {
  test('① ⭐ 每个注册的命令，handler 都得是个函数（**只查表，不执行**）', () => {
    const bad = implementedCommands().filter((cmd) => typeof handlerFor(cmd) !== 'function');
    expect(bad).toEqual([]);
  });

  test('② ⭐ commands/ 下导出的函数都 得被注册（不许有「导出了但没人用」的）', () => {
    const commandsDir = join(import.meta.dir, '..', 'commands');
    const registrySrc = readFileSync(join(commandsDir, 'registry.ts'), 'utf8');

    // ⭐ 注册表里写的是「命令名 → 模块.导出名」⇒ 要比的是**导出名**。
    //   形如 `  kb_create: kbCommands.kbCreate,`
    const used = new Set<string>();
    const useRe = /^\s+[a-z_][a-z0-9_]*:\s+[A-Za-z_][A-Za-z0-9_]*\.([A-Za-z_][A-Za-z0-9_]*)\s*,/gm;
    let m: RegExpExecArray | null;
    while ((m = useRe.exec(registrySrc)) !== null) used.add(m[1]);

    const unregistered: string[] = [];
    for (const { file, names } of exportedFunctions(commandsDir)) {
      if (file === 'registry.ts') continue; // 注册表本身导出的都是入口函数
      for (const n of names) {
        if (used.has(n)) continue;
        if (ALLOWED_UNREGISTERED[n]) continue;
        unregistered.push(`${file}: ${n}`);
      }
    }
    expect(unregistered).toEqual([]);
  });

  test('② ⭐ 白名单里的每一条都必须**真的存在**（不许留僵尸条目）', () => {
    const dir = join(import.meta.dir, '..', 'commands');
    const all = new Set(
      exportedFunctions(dir).flatMap(({ names }) => names),
    );
    const missing = Object.keys(ALLOWED_UNREGISTERED).filter((n) => !all.has(n));
    expect(missing).toEqual([]);
  });
});
