/**
 * sidecar 侧的 **Tauri 命令注册表** —— plan 076 W0。
 *
 * ## 它替代了什么
 *
 * 迁移前，`POST /api/tauri/:cmd` 的流程是：
 *
 * ```
 * 前端 invoke(cmd) → sidecar → fetch("http://127.0.0.1:5292/tauri/<cmd>")
 *                                   ↑ 这条路由**从来就不存在**（Rust 侧零命中）
 *                                 → 连接被拒 → 落到 7 条兜底命令 → 其余全抛错
 * ```
 *
 * ⇒ web 形态下 297 个前端命令里只有 7 个能用。
 *
 * 现在：命令**由 sidecar 自己实现**（本注册表）⇒ 不再依赖那条不存在的通道。
 *
 * ## 三类命令
 *
 * | 类别 | 处理 | 例子 |
 * |---|---|---|
 * | **本注册表已实现** | 直接执行 | `list_directory` / `read_text_file` / `write_text_file` / … |
 * | **原生能力**（Tauri 专属） | 返回 **503** + `webMode: true` | 托盘 / 浮窗 / 快捷键 / Updater / 深链 / 截屏 |
 * | **未实现** | 返回 **501** + 明确说明「这个命令还没搬过来」 | — |
 *
 * ⭐ 为什么要把「原生能力」和「未实现」**分开**：
 *   它们都不可用，但**原因不同** ——
 *   「原生能力」是**设计如此**（浏览器里没有托盘，不需要实现）；
 *   「未实现」是**欠的债**（命令该在 web 形态可用，只是还没搬）。
 *   混成一种状态 ⇒ 这条债就永远看不见。
 */

import { NATIVE_ONLY_COMMANDS } from './native-only';
import type { Context } from 'hono';

// ⭐ 命令模块的命名空间聚合拆到 `registry-modules.ts`（registry.ts 撞 800 行硬门禁；
//   生成器只解析 HANDLERS 块 ⇒ 挪 import 不影响任何数字）。新增命令族加在那里。
import {
  fsCommands, hostInfoCommands, proxyCommands,
  orgCommands, sceneCommands, memoryCommands, kbLinkVerifyCommands,
  dbCommands, dreamCommands, orgEdgeCommands,
  kbCommands, spaceCommands, trashCommands,
  spaceIndexCommands, spaceLinkCommands, spaceRatingCommands, spaceOrganizeCommands, spaceKgCommands, spaceAiCommands, spaceAiSettingsCommands, spaceAiApplyCommands, spaceAiDispatchCommands, spaceAiPrepareCommands, spaceTidySessionCommands, spaceTidyTempDirsCommands, spaceAiClassifyCommands, spaceVectorCommands, contentSearchCommands,
  employeeCommands, employeeGhostCommands, scheduledTaskCommands,
  agentPresetCommands, voiceCommands, stageCommands,
  templateCommands, maintenanceCommands, projectMetaCommands,
  serviceCommands, auditCommands, telemetryCommands,
  issueAgentCommands, managedIssueCommands, skillsCommands,
  imLoginCommands, imTestCommands, mcpCommands, mcpRegistryCommands,
  ffmpegCommands, gatewayCommands, agentUtilCommands,
  agentProcessCommands, orgCanvasCommands, projectRuntimeCommands,
  endpointsCommands, webSearchCommands, systemProbeCommands,
  orgTemplateCommands, delegationCommands, teamCommands,
  agentBusCommands, taskCommands, aigcCommands,
  aigcSttInstallCommands, moduleBusCommands, remoteProxyCommands,
  appResetCommands, attemptStateCommands, marketplaceInstallCommands,
  goalCommands, orchestrationCommands, telemetryDataCommands,
} from './registry-modules';
import { setGatewayEndpointInfo } from '../gateway-endpoint';
import { nowRfc3339 } from '../time';

export type CommandHandler = (args: Record<string, unknown>) => unknown | Promise<unknown>;



/** 已实现的命令 → 处理函数。 */
const HANDLERS: Record<string, CommandHandler> = {
  // ── fs 族（Rust `commands/fs.rs` 的契约对齐实现）────────────────────
  list_directory: fsCommands.listDirectory,
  read_text_file: fsCommands.readTextFile,
  read_file_binary: fsCommands.readFileBinary,
  read_file_bytes_unrestricted: fsCommands.readFileBytesUnrestricted,
  write_text_file: fsCommands.writeTextFile,
  create_directory: fsCommands.createDirectory,
  delete_entry: fsCommands.deleteEntry,
  rename_entry: fsCommands.renameEntry,
  get_metadata: fsCommands.getMetadata,
  resolve_relative_path: fsCommands.resolveRelativePath,
  save_data_url_file: fsCommands.saveDataUrlFile,
  search_files: fsCommands.searchFiles,
  search_content: contentSearchCommands.searchContent,
  allow_fs_scope_directory: fsCommands.allowFsScopeDirectory,
  home_directory: fsCommands.homeDirectory, // v1.0.33 fix-15：同机 sidecar 版的 homeDir()（浏览器形态用它算默认项目目录）
  // ── v1.0.33 fix-16：宿主环境信息族 ────────────────────────────────
  // 这 4 条 Rust 侧一直有、sidecar 一直缺 ⇒ 浏览器形态 gateway 回 501
  // ⇒ 前端拿到内部哨兵对象 ⇒ 工作区根目录变成对象 ⇒ 「空间」页 React #31。
  get_clawdao_home: hostInfoCommands.getClawdaoHomeCommand,
  get_clawdao_config_home: hostInfoCommands.getClawdaoConfigHomeCommand,
  get_app_version: hostInfoCommands.getAppVersion,
  get_system_info: hostInfoCommands.getSystemInfo,

  // ── `commands/system.rs` 的三条（无 root 语义）──────────────────────
  ensure_directory: fsCommands.ensureDirectory,
  remove_directory: fsCommands.removeDirectory,
  path_exists: fsCommands.pathExists,

  // ── 代理族（plan 076 W3/W4：从 Rust 迁过来，契约逐字对齐）──────────
  proxy_http_request: proxyCommands.proxyHttpRequest,
  proxy_http_request_binary: proxyCommands.proxyHttpRequestBinary,

  // ── DB-backed 族（plan 076 W3：schema 已就绪，业务数据读写搬过来）──
  // ⭐ 走**主数据库**（`clawdao.db`，与 Rust 侧**同一个文件**）⇒
  //   桌面端与浏览器端看到的是**同一份**组织/场景数据。
  org_create: orgCommands.orgCreate,
  org_get: orgCommands.orgGet,
  org_list: orgCommands.orgList,
  org_update: orgCommands.orgUpdate,
  org_delete: orgCommands.orgDelete,

  scene_create: sceneCommands.sceneCreate,
  scene_get: sceneCommands.sceneGet,
  scene_list: sceneCommands.sceneList,
  scene_update: sceneCommands.sceneUpdate,
  scene_delete: sceneCommands.sceneDelete,

  // ── Memory v2 族（plan 076 W3：5 张表，24 条命令）─────────────────────
  // ⚠️ 这族的接口字段是 **snake_case**（Rust 侧 record 没有 camelCase rename）
  //   —— 与 org/scene 族**不同**，别「顺手统一」。
  memv2_upsert: memoryCommands.memv2Upsert,
  memv2_get: memoryCommands.memv2Get,
  memv2_list_all: memoryCommands.memv2ListAll,
  memv2_list_by_scope: memoryCommands.memv2ListByScope,
  memv2_find_by_subject_predicate: memoryCommands.memv2FindBySubjectPredicate,
  memv2_fts_search: memoryCommands.memv2FtsSearch,
  memv2_increment_access: memoryCommands.memv2IncrementAccess,
  memv2_delete: memoryCommands.memv2Delete,
  memv2_delete_expired: memoryCommands.memv2DeleteExpired,
  memv2_clear_all: memoryCommands.memv2ClearAll,

  episode_upsert: memoryCommands.episodeUpsert,
  episode_list_all: memoryCommands.episodeListAll,
  episode_list_by_session: memoryCommands.episodeListBySession,
  episode_delete: memoryCommands.episodeDelete,

  scratchpad_upsert: memoryCommands.scratchpadUpsert,
  scratchpad_get: memoryCommands.scratchpadGet,

  mklink_upsert: memoryCommands.mklinkUpsert,
  mklink_list_for_memory: memoryCommands.mklinkListForMemory,
  mklink_list_for_memories: memoryCommands.mklinkListForMemories,
  mklink_list_for_kb: memoryCommands.mklinkListForKb,
  mklink_delete_for_memory: memoryCommands.mklinkDeleteForMemory,
  mklink_verify: kbLinkVerifyCommands.mklinkVerify,
  mklink_verify_all: kbLinkVerifyCommands.mklinkVerifyAll,

  extraction_enqueue: memoryCommands.extractionEnqueue,
  extraction_list_pending: memoryCommands.extractionListPending,
  extraction_set_status: memoryCommands.extractionSetStatus,

  // ── db 族（plan 076 W3：8 张表 / 33 条命令）───────────────────────────
  // ⚠️ 这族里**字段命名混用**：agents/instances/logs/memories/telemetry/
  //   real_avatar_models 是 snake_case，voice_entries/tts_history 是
  //   camelCase（Rust 侧带 rename_all）⇒ 别「顺手统一」。
  db_save_agent: dbCommands.dbSaveAgent,
  db_list_agents: dbCommands.dbListAgents,
  db_delete_agent: dbCommands.dbDeleteAgent,

  db_save_instance: dbCommands.dbSaveInstance,
  db_list_instances: dbCommands.dbListInstances,
  db_clear_instances: dbCommands.dbClearInstances,

  db_add_log: dbCommands.dbAddLog,
  db_get_logs: dbCommands.dbGetLogs,
  db_list_all_logs: dbCommands.dbListAllLogs,
  db_clear_logs: dbCommands.dbClearLogs,

  db_add_memory: dbCommands.dbAddMemory,
  db_search_memories: dbCommands.dbSearchMemories,
  db_list_all_memories: dbCommands.dbListAllMemories,
  db_clear_memories: dbCommands.dbClearMemories,

  db_list_all_telemetry: dbCommands.dbListAllTelemetry,
  db_clear_telemetry: dbCommands.dbClearTelemetry,

  db_save_real_avatar_model: dbCommands.dbSaveRealAvatarModel,
  db_list_real_avatar_models: dbCommands.dbListRealAvatarModels,
  db_get_real_avatar_model: dbCommands.dbGetRealAvatarModel,
  db_delete_real_avatar_model: dbCommands.dbDeleteRealAvatarModel,

  db_save_voice_entry: dbCommands.dbSaveVoiceEntry,
  db_update_voice_entry: dbCommands.dbUpdateVoiceEntry,
  db_get_voice_entry: dbCommands.dbGetVoiceEntry,
  db_list_voice_entries: dbCommands.dbListVoiceEntries,
  db_delete_voice_entry: dbCommands.dbDeleteVoiceEntry,
  db_search_voice_entries: dbCommands.dbSearchVoiceEntries,
  db_list_voice_entries_by_source: dbCommands.dbListVoiceEntriesBySource,

  db_save_tts_history: dbCommands.dbSaveTtsHistory,
  db_update_tts_history: dbCommands.dbUpdateTtsHistory,
  db_get_tts_history: dbCommands.dbGetTtsHistory,
  db_list_tts_history: dbCommands.dbListTtsHistory,
  db_delete_tts_history: dbCommands.dbDeleteTtsHistory,
  db_search_tts_history: dbCommands.dbSearchTtsHistory,

  // ── 梦境族（plan 076 W3：memory_recall_events + dream_runs）──────────
  dream_insert_recall_event: dreamCommands.dreamInsertRecallEvent,
  dream_recall_stats: dreamCommands.dreamRecallStats,
  dream_run_insert: dreamCommands.dreamRunInsert,
  dream_run_update: dreamCommands.dreamRunUpdate,
  dream_run_get: dreamCommands.dreamRunGet,
  dream_run_latest: dreamCommands.dreamRunLatest,
  dream_run_latest_executed: dreamCommands.dreamRunLatestExecuted,

  // ── 组织关系族（plan 076 W3：org_edges）──────────────────────────────
  org_edge_create: orgEdgeCommands.orgEdgeCreate,
  org_edge_list: orgEdgeCommands.orgEdgeList,
  org_edge_get: orgEdgeCommands.orgEdgeGet,
  org_edge_update: orgEdgeCommands.orgEdgeUpdate,
  org_edge_delete: orgEdgeCommands.orgEdgeDelete,

  // ── 知识库族（plan 076 W3：knowledge_bases / documents / chunks）──────
  // ⚠️ record 是 **snake_case**，命令参数是 **camelCase**（Tauri v2 的规则）。
  kb_create: kbCommands.kbCreate,
  kb_list: kbCommands.kbList,
  kb_get: kbCommands.kbGet,
  kb_update: kbCommands.kbUpdate,
  kb_update_status: kbCommands.kbUpdateStatus,
  kb_delete: kbCommands.kbDelete,

  kb_add_document: kbCommands.kbAddDocument,
  kb_list_documents: kbCommands.kbListDocuments,
  kb_delete_document: kbCommands.kbDeleteDocument,

  kb_add_chunk_meta: kbCommands.kbAddChunkMeta,
  kb_list_chunk_metas: kbCommands.kbListChunkMetas,

  kb_insert_chunks: kbCommands.kbInsertChunks,
  kb_get_chunk_count: kbCommands.kbGetChunkCount,
  kb_delete_chunks_by_kb: kbCommands.kbDeleteChunksByKb,
  // ⭐ v1.0.38 / plan 166 W0-2 —— 删文档 / 删文件路径时把向量一起删掉（否则变孤儿且永远删不掉）
  kb_delete_chunks_by_document: kbCommands.kbDeleteChunksByDocument,
  kb_delete_chunks_by_path: kbCommands.kbDeleteChunksByPath,
  kb_search_similar: kbCommands.kbSearchSimilar,

  space_get_root: spaceCommands.spaceGetRoot,
  space_set_root: spaceCommands.spaceSetRoot,
  space_index_scan: spaceIndexCommands.spaceIndexScan,
  space_index_status: spaceIndexCommands.spaceIndexStatus,
  space_backlinks: spaceLinkCommands.spaceBacklinks,
  space_tags: spaceLinkCommands.spaceTags,
  space_file_meta: spaceLinkCommands.spaceFileMeta,
  space_rate_file: spaceRatingCommands.spaceRateFile,
  space_file_rating: spaceRatingCommands.spaceFileRating,
  space_organize_scan: spaceOrganizeCommands.spaceOrganizeScan,
  kg_sync: spaceKgCommands.kgSync,
  kg_graph: spaceKgCommands.kgGraph,
  kg_status: spaceKgCommands.kgStatus,
  space_ai_settings_get: spaceAiSettingsCommands.spaceAiSettingsGet,
  space_ai_settings_set: spaceAiSettingsCommands.spaceAiSettingsSet,
  space_ai_due: spaceAiSettingsCommands.spaceAiDue,
  space_ai_run_begin: spaceAiCommands.spaceAiRunBegin,
  space_ai_run_finish: spaceAiCommands.spaceAiRunFinish,
  space_ai_dispatch: spaceAiDispatchCommands.spaceAiDispatch,
  space_ai_prepare: spaceAiPrepareCommands.spaceAiPrepare,
  space_ai_run_cancel: spaceTidySessionCommands.spaceAiRunCancel,
  space_tidy_temp_dirs: spaceTidyTempDirsCommands.spaceTidyTempDirs,
  space_ai_runs_list: spaceAiCommands.spaceAiRunsList,
  space_ai_proposals_list: spaceAiCommands.spaceAiProposalsList,
  space_ai_proposal_decide: spaceAiCommands.spaceAiProposalDecide,
  space_ai_proposal_apply: spaceAiApplyCommands.spaceAiProposalApply,
  space_ai_l2_get: spaceAiClassifyCommands.spaceAiL2Get,
  space_ai_l2_set: spaceAiClassifyCommands.spaceAiL2Set,
  space_ai_classify_begin: spaceAiClassifyCommands.spaceAiClassifyBegin,
  space_ai_classify_finish: spaceAiClassifyCommands.spaceAiClassifyFinish,
  space_ai_classify_status: spaceAiClassifyCommands.spaceAiClassifyStatus,
  space_ai_classify_runs_list: spaceAiClassifyCommands.spaceAiClassifyRunsList,
  space_vector_get_settings: spaceVectorCommands.spaceVectorGetSettings,
  space_vector_set_settings: spaceVectorCommands.spaceVectorSetSettings,
  space_vector_pending: spaceVectorCommands.spaceVectorPending,
  space_vector_search: spaceVectorCommands.spaceVectorSearch,
  space_vector_status: spaceVectorCommands.spaceVectorStatus,
  space_vector_mark_root: spaceVectorCommands.spaceVectorMarkRoot,

  // ── 垃圾箱族（plan 166 W0-4，详见 trash.ts 文件头）──
  trash_list: trashCommands.trashList,
  trash_restore: trashCommands.trashRestore,
  trash_delete: trashCommands.trashDelete,
  trash_empty: trashCommands.trashEmpty,
  trash_purge_expired: trashCommands.trashPurgeExpired,

  // ── 数字员工族（plan 076 W3：employees 表 52 列）────────────────────
  // ⚠️ record 是 snake_case，接口是 camelCase（EmployeeResponse 带 rename_all）。
  employee_create: employeeCommands.employeeCreate,
  employee_list: employeeCommands.employeeList,
  employee_get: employeeCommands.employeeGet,
  employee_update: employeeCommands.employeeUpdate,
  employee_delete: employeeCommands.employeeDelete,
  // v1.0.32 / plan 071 W3 —— 清理幽灵员工行（全空残留行）。
  employee_prune_ghosts: employeeGhostCommands.employeePruneGhosts,
  employee_start: employeeCommands.employeeStart,
  employee_stop: employeeCommands.employeeStop,

  // ── 定时任务族（plan 076 W3：scheduled_tasks + task_executions）──────
  // ⚠️ 这族带**真实业务逻辑**（触发器校验 + cron 下次执行时间计算）。
  scheduled_task_create: scheduledTaskCommands.scheduledTaskCreate,
  scheduled_task_list: scheduledTaskCommands.scheduledTaskList,
  scheduled_task_list_all: scheduledTaskCommands.scheduledTaskListAll,
  scheduled_task_get: scheduledTaskCommands.scheduledTaskGet,
  scheduled_task_update: scheduledTaskCommands.scheduledTaskUpdate,
  scheduled_task_delete: scheduledTaskCommands.scheduledTaskDelete,
  scheduled_task_toggle: scheduledTaskCommands.scheduledTaskToggle,
  scheduled_task_list_executions: scheduledTaskCommands.scheduledTaskListExecutions,
  scheduled_task_trigger: scheduledTaskCommands.scheduledTaskTrigger,
  scheduled_task_record_execution: scheduledTaskCommands.scheduledTaskRecordExecution,

  // ── 模板族（plan 076 W3：agent_presets）+ GPU 显存 ────────────────────
  agent_preset_create: agentPresetCommands.agentPresetCreate,
  agent_preset_list: agentPresetCommands.agentPresetList,
  agent_preset_get: agentPresetCommands.agentPresetGet,
  agent_preset_update: agentPresetCommands.agentPresetUpdate,
  agent_preset_delete: agentPresetCommands.agentPresetDelete,

  // ⭐ Rust 侧恒返回 null（v1 不做平台探测）⇒ 逐字照搬。
  gpu_vram_info: agentPresetCommands.gpuVramInfo,

  // ── 声音克隆历史（plan 076 W3：voice_clone_history 表）────────────────
  // ⚠️ 同族的唤醒词命令依赖 Tauri 原生服务 ⇒ 浏览器形态不可用（不在此实现）。
  voice_clone_history_list: voiceCommands.voiceCloneHistoryList,
  voice_clone_history_add: voiceCommands.voiceCloneHistoryAdd,
  voice_clone_history_remove: voiceCommands.voiceCloneHistoryRemove,

  // ── 舞台族（plan 076 W3：stages 表）──────────────────────────────────
  stage_get: stageCommands.stageGet,
  stage_update: stageCommands.stageUpdate,
  stage_set_mode: stageCommands.stageSetMode,

  // ── 员工模板文件（plan 076 W3：~/.clawdao/employee-templates/）──────────
  employee_template_write: templateCommands.employeeTemplateWrite,
  employee_template_read: templateCommands.employeeTemplateRead,
  local_template_list: templateCommands.localTemplateList,

  // ── 应用级维护（plan 076 W3：日志清理 / 老数据迁移）──────────────────
  // ⚠️ reset_app_state / restart_app 要重启**桌面应用** ⇒ Tauri 原生能力，不在此实现。
  clear_log_files: maintenanceCommands.clearLogFiles,
  detect_legacy_data: maintenanceCommands.detectLegacyData,
  perform_legacy_migration: maintenanceCommands.performLegacyMigration,

  // ── 项目元数据（plan 076 W3：<projectRoot>/.clawdao/project.json）──────
  read_project_meta: projectMetaCommands.readProjectMeta,
  write_project_meta: projectMetaCommands.writeProjectMeta,
  project_meta_exists: projectMetaCommands.projectMetaExists,

  // ── 第三方服务清单（plan 076 W3：~/.clawdao/services/*.json）──────────
  add_service: serviceCommands.addService,
  list_services: serviceCommands.listServices,
  remove_service: serviceCommands.removeService,
  probe_service_url: serviceCommands.probeServiceUrl,

  // ── 审计日志（plan 076 W3：~/.clawdao/audit/YYYY-MM-DD.jsonl）──────────
  audit_list: auditCommands.auditList,
  // ⭐ 写路径（Rust `audit/mod.rs:337`）：CSP 违规上报。
  //   Rust 侧「写失败只记日志、不抛」⇒ 这里同样吞掉写失败。
  // ⚠️ 参数 camelCase（`blockedUri` / `sourceFile`）—— Tauri v2 的规则。
  audit_record_csp_violation: auditCommands.auditRecordCspViolation,
  // ⭐ v1.0.33 plan 061 W1：**通用**审计事件写入（行为埋点的唯一出口）。
  //   改造前只有 csp 那一条 ⇒ PageView / SessionStart / AppSwitch … 无处可写
  //   （Rust 的通用 `audit_record` 随 `audit/` 模块在 plan 076 W4/W6 退役了）。
  //   写路径统一走 `../audit-store`（含轮转 / 上限 / 保留期）⇒ 单一机制。
  audit_record: auditCommands.auditRecord,

  // ── 客户端遥测（plan 099 / Phase 1）──────────────────────────────────
  telemetry_status: telemetryCommands.telemetryStatus,
  telemetry_flush: telemetryCommands.telemetryFlush,
  telemetry_set_opt_in: telemetryCommands.telemetrySetOptIn,
  // ⭐ v1.0.39 P0-3 —— 首启同意弹窗的决定（政策同意与否，带版本号）；
  //   参数 `{ accepted: boolean }`。与 `telemetry_set_opt_in`（类别开关）不是同一条。
  telemetry_set_consent: telemetryCommands.telemetrySetConsent,
  telemetry_set_account: telemetryCommands.telemetrySetAccountCmd,
  telemetry_reset_identity: telemetryCommands.telemetryResetIdentity,

  // ── 修复终端（plan 099 / Phase 3）───────────────────────────────────
  issue_agent_pair: issueAgentCommands.issueAgentPair,
  // ⭐ plan 113 —— 登录即自动签发设备令牌（配对码那条路留给后台）。
  issue_agent_auto_pair: issueAgentCommands.issueAgentAutoPair,
  issue_agent_status: issueAgentCommands.issueAgentStatus,
  issue_agent_unpair: issueAgentCommands.issueAgentUnpair,
  issue_agent_start: issueAgentCommands.issueAgentStart,
  issue_agent_stop: issueAgentCommands.issueAgentStop,
  issue_agent_runner_status: issueAgentCommands.issueAgentRunnerStatusCmd,

  // ── 修复终端 · 客户端反馈工作台（plan 099 / §22 W-B）─────────────────
  // ⭐ 这组命令**不返回**设备令牌 / 租约令牌明文（租约由 sidecar 持有）。
  issue_agent_list: issueAgentCommands.issueAgentList,
  issue_agent_detail: issueAgentCommands.issueAgentDetail,
  issue_agent_claim: issueAgentCommands.issueAgentClaim,
  issue_agent_claim_by_no: issueAgentCommands.issueAgentClaimByNo,
  issue_agent_heartbeat: issueAgentCommands.issueAgentHeartbeat,
  issue_agent_release: issueAgentCommands.issueAgentRelease,
  issue_agent_comment: issueAgentCommands.issueAgentComment,
  issue_agent_ask: issueAgentCommands.issueAgentAsk,
  issue_agent_progress: issueAgentCommands.issueAgentProgress,
  issue_agent_request_close: issueAgentCommands.issueAgentRequestClose,
  issue_agent_triage: issueAgentCommands.issueAgentTriage,

  // ── 托管承接单（v1.0.35 / plan 122 W7 · 池 B）────────────────────────
  // ⭐ 只读：本机 instanceId + 池 B 容量/占用/排队 + 本机执行侧列表（形状已与前端定死）。
  managed_issue_list: managedIssueCommands.managedIssueList,
  // ⭐ 「托管后本机纳管」：前端**先**写服务端 auto_manage 成功，再调本命令登记执行态。
  managed_issue_enqueue: managedIssueCommands.managedIssueEnqueue,
  // ⭐ 「立即执行」：前端已写 mgMode='urgent' ⇒ 唤醒长轮询，≤1s 接走。
  managed_issue_execute_now: managedIssueCommands.managedIssueExecuteNow,
  // ⭐ 2026-12-11 —— 承接单的**执行历史**（形状对齐 scheduled_task_list_executions）。
  managed_issue_list_executions: managedIssueCommands.managedIssueListExecutions,
  // ⭐ 2026-12-11 —— 把承接单绑定到本机某个项目仓库（客户端绑定工具）。
  managed_issue_bind_project: managedIssueCommands.managedIssueBindProject,

  // ── IM 扫码登录（plan 076 W3：钉钉 / 飞书 / POPO / NIM / 微信 / 企业微信）──
  // ⚠️ 这些会**直接访问第三方厂商公网接口**（URL 硬编码，与 Rust 侧同一出口）。
  // ⚠️ 结果字段是 **snake_case**（那几个 struct 没有 rename_all）。
  dingtalk_qr_login_start: imLoginCommands.dingtalkQrLoginStart,
  dingtalk_qr_login_poll: imLoginCommands.dingtalkQrLoginPoll,
  feishu_qr_login_start: imLoginCommands.feishuQrLoginStart,
  feishu_qr_login_poll: imLoginCommands.feishuQrLoginPoll,
  popo_qr_login_start: imLoginCommands.popoQrLoginStart,
  popo_qr_login_poll: imLoginCommands.popoQrLoginPoll,
  nim_qr_login_start: imLoginCommands.nimQrLoginStart,
  nim_qr_login_poll: imLoginCommands.nimQrLoginPoll,
  wechat_qr_login_start: imLoginCommands.wechatQrLoginStart,
  wechat_qr_login_poll: imLoginCommands.wechatQrLoginPoll,
  wecom_qr_login_start: imLoginCommands.wecomQrLoginStart,
  wecom_qr_login_poll: imLoginCommands.wecomQrLoginPoll,

  // ── IM 连通性测试（plan 076 W3）────────────────────────────────────
  // ⚠️ 与扫码登录同源：会**把用户 token 发给第三方厂商**（与 Rust 侧同一出口）。
  // ⚠️ 结果字段是 **snake_case**（那几个 struct 没有 rename_all）。
  im_test_connection: imTestCommands.imTestConnection,

  // ── MCP（plan 076 W3：stdio JSON-RPC，复用 sidecar 已有的 MCP 客户端）──
  mcp_start_server: mcpCommands.mcpStartServer,
  mcp_stop_server: mcpCommands.mcpStopServer,
  mcp_list_servers: mcpCommands.mcpListServers,
  mcp_is_running: mcpCommands.mcpIsRunning,
  mcp_initialize_server: mcpCommands.mcpInitializeServer,
  mcp_list_tools: mcpCommands.mcpListTools,
  mcp_call_tool: mcpCommands.mcpCallTool,
  mcp_substitute_env: mcpCommands.mcpSubstituteEnv,
  // ⭐ v1.0.39 / plan 172 W1-1 —— 用户自建 MCP server 的清单落盘。
  //   ⚠️ 路径由 sidecar 用 getClawdaoConfigHome() 解析（命令不接受 path 参数）。
  mcp_registry_upsert_user_server: mcpRegistryCommands.mcpRegistryUpsertUserServer,
  mcp_registry_remove_user_server: mcpRegistryCommands.mcpRegistryRemoveUserServer,

  // ── ffmpeg（plan 076 W3：探测 / 硬件加速 / 转换 / 合并）───────────────
  detect_ffmpeg: ffmpegCommands.detectFfmpeg,
  detect_hwaccel: ffmpegCommands.detectHwaccel,
  ffmpeg_convert: ffmpegCommands.ffmpegConvert,
  ffmpeg_merge: ffmpegCommands.ffmpegMerge,

  // ── agent 运行时辅助（plan 076 W3：不需要进程管理器的那几条）──────────
  get_available_port: agentUtilCommands.getAvailablePort,
  detect_agent: agentUtilCommands.detectAgent,
  ping_local_service: agentUtilCommands.pingLocalService,

  // ── agent / local service 进程管理（plan 076 W3）───────────────────────
  spawn_agent: agentProcessCommands.spawnAgent,
  kill_agent: agentProcessCommands.killAgent,
  get_agent_status: agentProcessCommands.getAgentStatus,
  list_agents: agentProcessCommands.listAgents,
  start_local_service: agentProcessCommands.startLocalService,
  stop_local_service: agentProcessCommands.stopLocalService,
  get_local_service_status: agentProcessCommands.getLocalServiceStatus,

  // ── 组织画布族（plan 076 W3：org_canvas_nodes / org_canvas_edges）──────
  org_canvas_node_create: orgCanvasCommands.orgCanvasNodeCreate,
  org_canvas_node_list: orgCanvasCommands.orgCanvasNodeList,
  org_canvas_node_get: orgCanvasCommands.orgCanvasNodeGet,
  org_canvas_node_update: orgCanvasCommands.orgCanvasNodeUpdate,
  org_canvas_node_delete: orgCanvasCommands.orgCanvasNodeDelete,
  org_canvas_edge_create: orgCanvasCommands.orgCanvasEdgeCreate,
  org_canvas_edge_list: orgCanvasCommands.orgCanvasEdgeList,
  org_canvas_edge_get: orgCanvasCommands.orgCanvasEdgeGet,
  org_canvas_edge_update: orgCanvasCommands.orgCanvasEdgeUpdate,
  org_canvas_edge_delete: orgCanvasCommands.orgCanvasEdgeDelete,
  org_canvas_save_all: orgCanvasCommands.orgCanvasSaveAll,

  // ── 用户项目运行时（plan 076 W3：Rust `project_runtime.rs` 的契约对齐）──
  // ⚠️ `ProjectStateDto` 带 rename_all ⇒ 字段是 camelCase（entryUrl / startedAt）。
  // ⚠️ 命令参数也是 camelCase（projectPath / declaredPort / declaredPorts）。
  project_start: projectRuntimeCommands.projectStart,
  project_stop: projectRuntimeCommands.projectStop,
  project_status: projectRuntimeCommands.projectStatus,
  project_list_running: projectRuntimeCommands.projectListRunning,
  project_open_terminal: projectRuntimeCommands.projectOpenTerminal,

  // ── 端点监控（plan 076 W3：Rust `endpoints/` 的契约对齐）───────────────
  // ⚠️ 清理动作**默认拒绝**：只杀能证明是自家进程的端口。
  endpoints_snapshot: endpointsCommands.endpointsSnapshot,
  endpoints_probe: endpointsCommands.endpointsProbe,
  endpoints_clean_orphan: endpointsCommands.endpointsCleanOrphan,

  // ── 用户技能（plan 076 W3：Rust `commands/skills.rs` 的契约对齐）──────
  // ⚠️ 迁移前这两条在 `src/tauri-fallback.ts`（旧 web 兜底）—— 但那份实现
  //   **读的是另一个目录**（`~/ClawDao/skills` 而非 Rust 的 `~/.clawdao/skills`）
  //   且只扫扁平布局 ⇒ 浏览器形态下「装进去的技能列不出来」。
  //   ⇒ 7 条**一起**搬到 `commands/skills.ts`（单一实现，coding-standards §10）。
  // ⚠️ `SkillFile` **没有** rename_all ⇒ 响应字段是 snake_case（`modified_at`）。
  load_user_skills: skillsCommands.loadUserSkills,
  ensure_user_skills_dir: skillsCommands.ensureUserSkillsDir,
  read_user_skill: skillsCommands.readUserSkill,
  install_user_skill: skillsCommands.installUserSkill,
  install_user_skill_files: skillsCommands.installUserSkillFiles,
  update_user_skill: skillsCommands.updateUserSkill,
  delete_user_skill: skillsCommands.deleteUserSkill,

  // ── 网关自身状态（迁移前由 `handleTauriCommandFallback` 提供）──────
  // v1.0.25-pi Stage 2.1：曾误报 18790（server-runtime 的端口），
  // 实际是 5291（agent-server 本体）⇒ 健康探针会指错服务。
  // ── pi gateway（plan 076 W3：sidecar **就是** gateway ⇒ 代理目标是**自己**）──
  gateway_status: gatewayCommands.gatewayStatus,
  gateway_start: gatewayCommands.gatewayStart,
  gateway_prompt: gatewayCommands.gatewayPrompt,
  gateway_post: gatewayCommands.gatewayPost,

  // ── 补齐「此前从未工作过」的 4 条（Rust 侧**没有**同名实现）────────────
  // ⚠️ 这几条在**桌面端也是坏的**（Tauri IPC 找不到命令）⇒ 是补齐，不是迁移。
  web_search_execute: webSearchCommands.webSearchExecute,
  db_ping: systemProbeCommands.dbPing,
  get_server_runtime_status: systemProbeCommands.getServerRuntimeStatus,
  resolve_canonical_path: systemProbeCommands.resolveCanonicalPath,

  // ── 组织模板库（补齐，4 条）─────────────────────────────────────────
  // ⚠️ 前端 `features/preset-library/` 一直是空的（Rust 无同名命令）。
  // ⭐ 存 `~/.clawdao/templates.json`（共享 schema 里没有对应表 ⇒ 不动 schema）。
  // ⚠️ 文件名是 `org-templates.ts` —— `templates.ts` 已被「员工模板」占用。
  template_list: orgTemplateCommands.templateList,
  template_create: orgTemplateCommands.templateCreate,
  template_update: orgTemplateCommands.templateUpdate,
  template_delete: orgTemplateCommands.templateDelete,

  // ── 委派链 + 任务队列（补齐，8 条）──────────────────────────────────
  // ⚠️ 前端 `features/role-settings/components/RuntimeMonitor.tsx` 一直是空的。
  delegation_chain_list: delegationCommands.delegationChainList,
  delegation_chain_create: delegationCommands.delegationChainCreate,
  delegation_chain_update: delegationCommands.delegationChainUpdate,
  delegation_chain_delete: delegationCommands.delegationChainDelete,
  delegation_chain_start: delegationCommands.delegationChainStart,
  delegation_chain_stop: delegationCommands.delegationChainStop,
  task_queue_list: delegationCommands.taskQueueList,
  task_queue_create: delegationCommands.taskQueueCreate,

  // ── 团队 + 组织模板导入导出（补齐，4 条）────────────────────────────
  // ⭐ 团队存**已有的** `teams` 表（2026-10-22 补了 `employee_ids` 列）。
  team_create: teamCommands.teamCreate,
  team_list: teamCommands.teamList,
  org_export_template: teamCommands.orgExportTemplate,
  org_import_template: teamCommands.orgImportTemplate,

  // ── 模块总线（补齐，4 条）──────────────────────────────────────────
  // ⭐ 总线上的 agent = **数字员工**（`employees` 表）⇒ 不另造注册表。
  airi_bus_connect: agentBusCommands.airiBusConnect,
  airi_bus_disconnect: agentBusCommands.airiBusDisconnect,
  airi_bus_list_agents: agentBusCommands.airiBusListAgents,
  airi_bus_send_message: agentBusCommands.airiBusSendMessage,

  // ── 本地 AI 任务（plan 076 W3：Rust `task/` 的契约对齐）──────────────
  // ⭐ 存**已有的** `local_ai_tasks` 表 ⇒ 桌面端与浏览器端看到同一批任务。
  // ⚠️ `LocalAiTask` 带 rename_all ⇒ 字段 camelCase（bizType / modelKey …）。
  task_submit: taskCommands.taskSubmit,
  task_cancel: taskCommands.taskCancel,
  task_get: taskCommands.taskGet,
  task_list: taskCommands.taskList,
  task_delete: taskCommands.taskDelete,
  task_run_real_avatar_synthesis: taskCommands.taskRunRealAvatarSynthesis,

  // ── 模型服务（plan 076 W3：Rust `aigc/` 的契约对齐）──────────────────
  // ⚠️ `ModelPackageConfig.model_type` 在 Rust 侧显式 rename 成 `type`。
  // ⚠️ `PinoLogLine` **没有** rename_all ⇒ 字段是 snake_case。
  aigc_scan_models: aigcCommands.aigcScanModels,
  aigc_start_model: aigcCommands.aigcStartModel,
  aigc_stop_model: aigcCommands.aigcStopModel,
  aigc_get_model_status: aigcCommands.aigcGetModelStatus,
  aigc_list_instances: aigcCommands.aigcListInstances,
  aigc_get_logs: aigcCommands.aigcGetLogs,
  aigc_health_check: aigcCommands.aigcHealthCheck,
  // ── 一键下载本地语音模型（v1.0.37 / plan 150 F5）────────────────────
  // ⭐ 找 FunASR 运行时 + 从 ModelScope 拉 SenseVoice/标点/VAD + 落桥接脚本。
  //   返回 `{ ok, runtimePath, installedModels, configJson }`；失败给**人话**原因。
  aigc_install_stt_model: aigcSttInstallCommands.aigcInstallSttModel,

  // ── 模块总线（plan 076 W3：Rust `commands/bus.rs` + `dao_bus.rs` 的契约对齐）──
  // ⚠️ `BusState` / `BusHealth` / `ModuleInfo` **没有** rename_all ⇒ snake_case。
  // ⭐ sidecar 侧是**本地模块总线**（外部总线 server-runtime 是另一个服务）。
  get_module_bus_status: moduleBusCommands.getModuleBusStatus,
  module_bus_reconnect: moduleBusCommands.moduleBusReconnect,
  get_bus_health: moduleBusCommands.getBusHealth,
  send_module_event: moduleBusCommands.sendModuleEvent,
  register_module_consumer: moduleBusCommands.registerModuleConsumer,
  get_registered_modules: moduleBusCommands.getRegisteredModules,

  // ── 远端模型代理（plan 076 W3：Rust `remote_proxy/` 的契约对齐）──────
  // ⚠️ `RemoteEndpoint` **没有** rename_all ⇒ snake_case（api_key / timeout_seconds）。
  remote_proxy_add_endpoint: remoteProxyCommands.remoteProxyAddEndpoint,
  remote_proxy_start_server: remoteProxyCommands.remoteProxyStartServer,
  remote_proxy_remove_endpoint: remoteProxyCommands.remoteProxyRemoveEndpoint,
  remote_proxy_list_endpoints: remoteProxyCommands.remoteProxyListEndpoints,
  remote_proxy_stop_server: remoteProxyCommands.remoteProxyStopServer,
  remote_proxy_get_port: remoteProxyCommands.remoteProxyGetPort,
  remote_proxy_get_health: remoteProxyCommands.remoteProxyGetHealth,
  remote_proxy_submit: remoteProxyCommands.remoteProxySubmit,

  // ── 应用状态重置 + 服务启动（plan 076 W3）────────────────────────────
  // ⚠️ `ResetStateResult` **没有** rename_all ⇒ 字段是 snake_case。
  reset_app_state: appResetCommands.resetAppState,
  start_service: appResetCommands.startService,

  // ── 员工自演化 attempt 状态机（plan 076 W3）─────────────────────────
  // ⭐⭐ 本族是「两套命名规则并存」的典型：
  //   命令参数 camelCase（promotionId / reviewerId / attemptId），
  //   而 struct 字段 snake_case（session_id / promotion_tier / …）。
  attempt_state_create: attemptStateCommands.attemptStateCreate,
  attempt_state_review: attemptStateCommands.attemptStateReview,
  attempt_state_apply: attemptStateCommands.attemptStateApply,
  attempt_state_list_pending: attemptStateCommands.attemptStateListPending,
  attempt_state_list_history: attemptStateCommands.attemptStateListHistory,

  // ── 应用市场安装（plan 076 W3：Rust `commands/marketplace_install.rs`）──
  // ⚠️ 三个 struct 都带 rename_all ⇒ 字段 camelCase。
  // ⭐ fix-09 的核心：没装 Git 时**必须**有「下载源码包」这条兜底路。
  install_source_info: marketplaceInstallCommands.installSourceInfo,
  install_remote_app: marketplaceInstallCommands.installRemoteApp,

  // ── 目标族（plan 076 W3：session_goals + goal_continuation_deferrals）──
  // ⚠️ 响应字段 camelCase（Rust `SessionGoal` 带 rename_all），
  //   但**状态枚举值是 snake_case**（`usage_limited` / `budget_limited`）。
  create_goal: goalCommands.goalCreate,
  get_goal: goalCommands.goalGet,
  list_goals: goalCommands.goalList,
  update_goal: goalCommands.goalUpdate,
  pause_goal: goalCommands.goalPause,
  resume_goal: goalCommands.goalResume,
  update_goal_objective: goalCommands.goalUpdateObjective,
  clear_goal: goalCommands.goalClear,
  account_goal_usage: goalCommands.goalAccountUsage,
  has_goal_deferral: goalCommands.goalHasDeferral,
  set_goal_deferral: goalCommands.goalSetDeferral,
  clear_goal_deferral: goalCommands.goalClearDeferral,

  // ── 数字员工编排族（plan 076 W3：orchestration_strategies + 子策略表）──
  // ⚠️ 三个 struct 都带 rename_all ⇒ 响应字段 camelCase（subStrategies / goalId …）。
  // ⚠️ 状态枚举值仍是 snake_case（`awaiting_ceo`）。
  create_orchestration_strategy: orchestrationCommands.orchestrationCreateStrategy,
  create_orchestration_sub_strategy: orchestrationCommands.orchestrationCreateSubStrategy,
  get_orchestration_strategy: orchestrationCommands.orchestrationGetStrategy,
  list_orchestration_strategies: orchestrationCommands.orchestrationListStrategies,
  update_orchestration_strategy_status: orchestrationCommands.orchestrationUpdateStrategyStatus,
  mark_orchestration_sub_running: orchestrationCommands.orchestrationMarkSubRunning,
  mark_orchestration_sub_completed: orchestrationCommands.orchestrationMarkSubCompleted,
  mark_orchestration_sub_failed: orchestrationCommands.orchestrationMarkSubFailed,
  set_orchestration_sub_status: orchestrationCommands.orchestrationSetSubStatus,
  set_orchestration_sub_input_context: orchestrationCommands.orchestrationSetSubInputContext,

  // ── 遥测 + 数据导出/导入（plan 076 W3：Rust `commands/system.rs` 的 5 条）──
  // ⚠️ 这族是「两套命名规则并存」的又一处典型：
  //   命令参数 camelCase（eventType / windowHours / limit / record / data），
  //   而 record / export 结构体字段是 **snake_case**（Rust 侧无 rename_all）。
  record_telemetry: telemetryDataCommands.recordTelemetry,
  get_telemetry: telemetryDataCommands.getTelemetry,
  get_telemetry_stats: telemetryDataCommands.getTelemetryStats,
  export_data: telemetryDataCommands.exportData,
  import_data: telemetryDataCommands.importData,
};

/** 网关自己的端口/主机（供 `gateway_status` 用，避免循环依赖 launcher）。 */
let gatewayPort: () => number = () => 5291;
let gatewayHost: () => string = () => '127.0.0.1';
export function setGatewayEndpoint(port: number, host: string): void {
  gatewayPort = () => port;
  gatewayHost = () => host;
  // ⭐ 同步写进 `gateway-endpoint.ts` —— `commands/endpoints.ts` 要用它
  //   合成端点快照，而 endpoints ⇄ registry 直接互相 import 会**循环依赖**
  //   ⇒ 两边都只依赖那个独立小模块。
  setGatewayEndpointInfo({ port, host, pid: process.pid, startedAt: nowRfc3339() });
}

/**
 * 本注册表实现的命令名（按字母序，便于 diff 与文档生成）。
 */
export function implementedCommands(): string[] {
  return Object.keys(HANDLERS).sort();
}

/** 查一个命令有没有实现。 */
export function hasCommand(cmd: string): boolean {
  return Object.hasOwn(HANDLERS, cmd);
}

/**
 * ⭐ **只读**地查一个命令的 handler（**不许调用**它）。
 *
 * ## 为什么单独给一个只读入口
 *
 * 完整性守卫需要「逐条确认每个注册的命令都有 handler」，
 * 但**绝不能**真的去执行它们 —— 命令里有破坏性的（`remove_directory` /
 * `clear_log_files` …），用空参数逐个调用会把工作目录删掉
 * （2026-10-22 真的踩过：一次守卫测试把 `packages/clawdao/` 整个删了）。
 *
 * ⇒ 守卫只**查表**，不**执行**。
 */
export function handlerFor(cmd: string): CommandHandler | undefined {
  return HANDLERS[cmd];
}

/**
 * ⭐ 路由表：告诉前端「哪些命令现在由 sidecar 托管」。
 *
 * ## 为什么需要它
 *
 * plan 076 W3/W4 的方向是「**业务逻辑归 sidecar，Rust 退化为壳**」。
 * ⇒ 前端调用某个命令时，得知道它**现在该问谁**：
 *   - sidecar 已实现 ⇒ 走 gateway（HTTP）
 *   - 还没实现 ⇒ 走 Tauri 原生 IPC（Rust 那边还在）
 *
 * ⇒ 这份清单的**唯一事实来源**就是本注册表 ⇒ 不存在「两边各维护一份
 *   命令表然后慢慢漂移」的问题（coding-standards §10 单一机制）。
 *
 * ## 前端怎么用
 *
 * 前端启动时拉一次 `/api/tauri/commands` ⇒ 建 Set ⇒ 命中就走 gateway。
 * gateway 不可达 / 返回 501 ⇒ **回退到原生 IPC** ⇒ 桌面端不会因为
 * sidecar 没起来而白屏。
 */
export function commandRoutingTable(): {
  implemented: string[];
  nativeOnly: string[];
} {
  return {
    implemented: implementedCommands(),
    nativeOnly: [...NATIVE_ONLY_COMMANDS].sort(),
  };
}

/** 这个命令是不是「Tauri 原生能力」（浏览器形态下设计上不可用）。 */
export function isNativeOnly(cmd: string): boolean {
  return NATIVE_ONLY_COMMANDS.has(cmd);
}

/**
 * 执行一个命令。
 *
 * @returns 判别联合：
 *   - `{ kind: 'ok', value }` —— 成功
 *   - `{ kind: 'native-only' }` —— 需要 Tauri 原生运行时（⇒ 503）
 *   - `{ kind: 'not-implemented' }` —— 还没搬过来（⇒ 501）
 *   - `{ kind: 'error', message }` —— 执行失败（⇒ 400/500）
 */
export async function runCommand(
  cmd: string,
  args: Record<string, unknown>,
): Promise<
  | { kind: 'ok'; value: unknown }
  | { kind: 'native-only' }
  | { kind: 'not-implemented' }
  | { kind: 'error'; message: string }
> {
  if (isNativeOnly(cmd)) return { kind: 'native-only' };
  const handler = HANDLERS[cmd];
  if (!handler) return { kind: 'not-implemented' };
  try {
    return { kind: 'ok', value: await handler(args) };
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 把 `runCommand` 的结果转成 Hono 响应。
 *
 * ⭐ 状态码的分工（前端 `services/tauri.ts` 按 503 区分「原生能力不可用」）：
 *   - 503 ⇒ 原生能力（前端**条件隐藏** UI）
 *   - 501 ⇒ 未实现（前端**报错**，因为这是欠的债，不是设计如此）
 *   - 400 ⇒ 执行失败（参数错 / 越界）
 */
export function commandResultToResponse(
  c: Context,
  cmd: string,
  result: Awaited<ReturnType<typeof runCommand>>,
): Response {
  switch (result.kind) {
    case 'ok':
      return c.json(result.value ?? null);
    case 'native-only':
      return c.json(
        {
          error: `Command "${cmd}" requires the Tauri native runtime and is not available in web mode.`,
          webMode: true,
          available: false,
        },
        503,
      );
    case 'not-implemented':
      return c.json(
        {
          error: `Command "${cmd}" is not implemented in the gateway yet.`,
          webMode: true,
          available: false,
          implemented: implementedCommands(),
        },
        501,
      );
    case 'error':
      return c.json({ error: result.message }, 400);
  }
}

// ⭐ re-export：原生能力清单已拆到 `./native-only.ts`（`registry.ts` 曾 839 行 ⇒ 撞 800 硬阻断）
//   ⇒ 对外的导出面**不变**（调用方零改动）。
export { NATIVE_ONLY_COMMANDS };
