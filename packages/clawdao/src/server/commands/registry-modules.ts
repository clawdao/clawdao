/**
 * registry-modules —— 命令模块的**命名空间聚合**（从 registry.ts 拆出）。
 *
 * ## 为什么单独成文件
 *
 * `registry.ts` 撞 800 行硬门禁（`packages/web/scripts/check-file-length.mjs` 扫
 * `packages/clawdao/src`），而每加一个命令族都要多一行 import + 若干行 handler。
 * 拆出「import 块」是最小、最安全的一刀：
 *
 * · `scripts/gen-gateway-commands.mjs` 只解析 registry.ts 里的 **HANDLERS 块**
 *   （已实测：`parseImplementedCommands` / `parseNativeBypassCommands` 都只匹配
 *   `const HANDLERS ... = { ... };`）⇒ 挪 import 不影响「已实现 / 原生 / 原生旁路」三个数字；
 * · `__tests__/command-registry-integrity.test.ts` 的「导出必须被注册」守卫扫的是
 *   `export function` / `export const` ⇒ `export * as X from` 两种都不匹配，
 *   **不需要**往白名单里加任何条目（也不该加 —— 加了就是谎话）。
 *
 * ⚠️ 新增命令族时：在这里加一行 `export * as xxxCommands from "./xxx";`，
 * 再回 registry.ts 的 HANDLERS 里注册。**别**在 registry.ts 里直接 import。
 *
 * @module server/commands/registry-modules
 */
export * as fsCommands from './fs';
export * as hostInfoCommands from './host-info';
export * as proxyCommands from './proxy';
export * as orgCommands from './org';
export * as sceneCommands from './scene';
export * as memoryCommands from './memory';
export * as kbLinkVerifyCommands from './kb-link-verify';
export * as dbCommands from './db';
export * as dreamCommands from './dream';
export * as orgEdgeCommands from './org-edge';
export * as kbCommands from './kb';
export * as spaceCommands from './space';
export * as trashCommands from './trash';
export * as spaceIndexCommands from './space-index';
export * as spaceLinkCommands from './space-links';
export * as spaceRatingCommands from './space-rating';
export * as spaceOrganizeCommands from './space-organize';
export * as spaceKgCommands from './space-kg';
export * as spaceAiCommands from './space-ai-organize';
export * as spaceAiSettingsCommands from './space-ai-settings';
export * as spaceAiApplyCommands from './space-ai-apply';
export * as spaceAiDispatchCommands from './space-ai-dispatch';
export * as spaceAiPrepareCommands from './space-ai-prepare';
export * as spaceTidySessionCommands from './space-tidy-session';
export * as spaceTidyTempDirsCommands from './space-tidy-temp-dirs';
export * as spaceAiClassifyCommands from './space-ai-classify';
export * as spaceVectorCommands from './space-vector';
export * as contentSearchCommands from './fs-content-search';
export * as employeeCommands from './employee';
export * as employeeGhostCommands from './employee-ghosts';
export * as scheduledTaskCommands from './scheduled-task';
export * as agentPresetCommands from './agent-preset';
export * as voiceCommands from './voice';
export * as stageCommands from './stage';
export * as templateCommands from './templates';
export * as maintenanceCommands from './app-maintenance';
export * as projectMetaCommands from './project-meta';
export * as serviceCommands from './services';
export * as auditCommands from './audit';
export * as telemetryCommands from './telemetry';
export * as issueAgentCommands from './issue-agent';
export * as managedIssueCommands from './managed-issue';
export * as skillsCommands from './skills';
export * as imLoginCommands from './im-login';
export * as imTestCommands from './im-test';
export * as mcpCommands from './mcp';
// ⭐ v1.0.39 / plan 172 W1-1 —— 用户自建 MCP server 的清单落盘（独立职责 ⇒ 独立模块）。
export * as mcpRegistryCommands from './mcp-registry';
export * as ffmpegCommands from './ffmpeg';
export * as gatewayCommands from './gateway';
export * as agentUtilCommands from './agent-utils';
export * as agentProcessCommands from './agent-process';
export * as orgCanvasCommands from './org-canvas';
export * as projectRuntimeCommands from './project-runtime';
export * as endpointsCommands from './endpoints';
export * as webSearchCommands from './web-search';
export * as systemProbeCommands from './system-probe';
export * as orgTemplateCommands from './org-templates';
export * as delegationCommands from './delegation';
export * as teamCommands from './teams';
export * as agentBusCommands from './agent-bus';
export * as taskCommands from './tasks';
export * as aigcCommands from './aigc';
export * as aigcSttInstallCommands from './aigc-stt-install';
export * as moduleBusCommands from './module-bus';
export * as remoteProxyCommands from './remote-proxy';
export * as appResetCommands from './app-reset';
export * as attemptStateCommands from './attempt-state';
export * as marketplaceInstallCommands from './marketplace-install';
export * as goalCommands from './goal';
export * as orchestrationCommands from './orchestration';
export * as telemetryDataCommands from './telemetry-data';
