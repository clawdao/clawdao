# 安全管控（Security Control）

> 版本：v1.0.26 · B4 工作线 · 计划文档 32-security-control-system.md

## 这是什么

三档安全模式（trusted / review / restricted）控制数字员工的 Bash / 文件
写 / 网络请求三类副作用：危险命令 / 敏感目录 / 内网地址 / 写密钥文件
会按当前模式被放行 / 询问 / 拒绝，重要决策点通知用户在审批弹窗确认。

## 5 层纵深防御

1. **SecurityMode** 全局模式（trusted 0 检查 / review 推荐 / restricted 危险直拒）
2. **CommandPolicy / FileWritePolicy / NetworkPolicy** 策略引擎（决策最严格优先）
3. **Approval** 审批流程（弹窗 + session 缓存 + cancelAll 紧急中止）
4. **SecretGuard** 密钥掩码（≥ 4 字符串自动前 4 + `****`）
5. **AuditLog** 审计日志（command / file_write / network / approval / mode_change /
   secret_masked / file_read 7 类事件，循环 500 条 + localStorage 持久化）

## 核心概念

| 概念 | 说明 |
|------|------|
| 规则（securityRule） | target=command/file_write/file_read/network 四选一 + pattern=glob/前缀 + decision=allow/prompt/forbidden + enabled 开关 |
| 决策（PolicyVerdict） | subject（命令/路径/URL）+ decision + matchedRules + justification |
| 文件策略（FilePolicyConfig） | allowedPaths / forbiddenPaths / needsApproval 三段判定（forbidden > needsApproval > allowed > 默认拒绝） |
| 审批（ApprovalRequest） | command / file_write / file_read / network 四种 + severity=safe/sensitive/dangerous |
| 决策缓存（approved_session） | session 级「批准」，下次同类请求直接放行；approved 单次不进缓存 |

## 工作流

1. 拦截入口（SafetyInterceptor.checkBash / checkFileWrite）→ 评估策略
2. forbidden → 直接拒绝 + 写审计
3. prompt → approvalService.requestApproval → 用户弹窗决策
4. allowed → 执行（注入 mock 或 tauri shell）→ 写审计
5. 模式切换 / 审批结果 / 安全事件全部进 auditLog → UI 面板可见

## 用户入口

| 入口 | 位置 | 能力 |
|------|------|------|
| 安全设置面板 | Settings → 安全 | 三档模式切换 / 密钥掩码开关 / 默认策略查看 / 自定义规则增删 / 恢复默认 / 审计日志 |
| 审批弹窗 | 全局（App 根部挂载） | 危险操作弹窗确认 [拒绝 / 本次允许 / 本次Session都允许] |
| 审计日志 | Settings → 安全 底部 | 最近 50 条事件 / 类型筛选 / 清空 |

## 与 plan 的语义偏差（按安全默认原则）

1. **review 的 `~/**` needsApproval 移除** —— 与 `~/Documents/**` allowed 冲突，会让所有 home 下写入必须审批，覆盖了合法路径。改为默认拒绝（未匹配 allowed 时）。
2. **restricted 的 `forbiddenPaths: ['**']` 移除** —— 与 allowedPaths 冲突，会让所有写入直接被 forbidden 拦截。改为具体系统目录列表 + 默认拒绝。
3. **`rm -rf node_modules → allow` 例外规则删除** —— 引擎按最严格优先，allow 永远被 `rm -rf → prompt` 覆盖，属死规则。

## 模块地图

| 层 | 位置 |
|----|------|
| 持久化/配置 | `packages/shared-types/src/security.ts` + `store/slices/securitySlice.ts` + `store/slices/approvalSlice.ts` |
| 策略引擎 | `services/security/command-policy.ts` + `file-policy.ts` + `network-policy.ts` + `default-policies.ts` |
| 审批 | `services/security/approval-store.ts`（session 缓存） + `approval-service.ts`（流程管理） |
| 拦截 | `services/security/safety-interceptor.ts`（bash + filewrite） |
| 密钥 | `services/security/secret-guard.ts` |
| 审计 | `services/security/audit-log.ts`（500 条循环 + localStorage 持久化） |
| UI | `components/SettingsPanel/SecurityTab.tsx` + `components/SecurityDialog/ApprovalDialog.tsx` + `components/SecurityDialog/AuditLogPanel.tsx` |

## 紧急中止

```typescript
import { approvalService } from '@/services/security';
approvalService.cancelAll(); // 清缓存 + pending + 关闭弹窗
import { store } from '@/store';
store.dispatch(setMode('restricted')); // 1. 强制受限
// 2. 清缓存已在 cancelAll 里
// 3. 中断运行中的 Agent：调现有 piRuntimeManager.cancelAllRunning()
// 4. 通知用户在审批弹窗（自动关闭）
```
