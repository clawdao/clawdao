/**
 * v1.0.26 — 安全审批弹窗（plan 32 §6.2 / §10.2 / Stage C C-3）。
 *
 * v1.0.32 视觉改版（图1）：与 ask_user_question 同底座 InputAnchorPopover —
 * 半透明浅灰毛玻璃面板，悬浮在聊天输入框上方（底部贴输入框上边框），
 * 不再是全屏深色居中。
 *
 * ⭐ v1.0.35 / plan 131 —— **关闭策略改为「必须显式操作」**：
 *   旧行为是「Esc / 点遮罩 = 拒绝」⇒ 手一抖点空白就把授权拒了（误操作），
 *   而且 Esc 的语义是「**拒绝**」⇒ 误按 Esc = 误拒。
 *   ⇒ 现在点空白 / Esc **都不关**；只有「拒绝 / 本次允许 / 本次Session都允许」
 *     或右上角的显式 × 能结束它（× 的语义 = 拒绝）。
 *   ⚠️ 「不点就不放行」这条安全语义**没有变**：不决策 ⇒ 请求一直等着，
 *     由 sidecar 的审批超时兜底（plan 083 E6）。
 *
 * 订阅 approvalSlice 的**队首**；用户点击按钮后通过
 * `approvalService.resolvePending(id, decision)` 触发决策，service 关掉
 * **这一个**弹窗 + resolve promise（dialog 自身不直接改 Redux）。
 *
 * ⭐ v1.0.34 / plan 085 W4 —— 队列：队首之外的审批排队等待，
 * 面板顶部显示「还有 N 个待审批」（后到的**不再顶掉**前面的）。
 *
 * @module components/SecurityDialog/ApprovalDialog
 */
import React from 'react';
import { useAppSelector } from '../../store/hooks';
import { selectApprovalDialog } from '../../store/slices/approvalSlice';
import { approvalService } from '../../services/security/approval-service';
import { InputAnchorPopover } from '../common/InputAnchorPopover';
import type { ApprovalSeverity } from '@clawdao/shared-types';
// ⭐ v1.0.33 / fix-46 —— 审批请求类型扩成「共享类型 ∪ 安装请求」。
import type { AnyApprovalRequest } from '../../services/security/install-approval-request';

const SEVERITY_LABEL: Record<ApprovalSeverity, string> = {
  safe: '安全',
  sensitive: '敏感',
  dangerous: '危险',
};

const SEVERITY_TEXT: Record<ApprovalSeverity, string> = {
  safe: 'text-green-700',
  sensitive: 'text-amber-700',
  dangerous: 'text-red-700',
};

function renderSubject(req: AnyApprovalRequest): string {
  switch (req.type) {
    case 'command':
      return req.command;
    case 'file_write':
      return `写入文件: ${req.path}${req.content ? `\n\n内容预览（前 200 字）：\n${req.content.slice(0, 200)}` : ''}`;
    case 'file_read':
      return `读取文件: ${req.path}`;
    case 'network':
      return `${req.method.toUpperCase()} ${req.url}`;
    // ⭐ v1.0.33 / fix-46 —— 安装类请求：URL 与**落地目录**都要看见
    //   （目录是这份资产会不会变成「可执行」的关键）。
    case 'app_install':
      return `下载地址: ${req.url}\n\n安装到: ${req.targetDir}`;
    // ⭐ v1.0.39 / plan 172 W2-1 —— MCP 工具：server / 工具名 / 参数摘要都要看见
    //   （外部 MCP 能改外部系统 ⇒ 用户必须知道「到底要动什么」）。
    case 'mcp_tool':
      return [
        `MCP server: ${req.serverId}`,
        `工具: ${req.toolName}`,
        `参数: ${req.argsSummary || '（无）'}`,
      ].join('\n');
  }
}

function renderType(req: AnyApprovalRequest): string {
  switch (req.type) {
    case 'command':
      return '命令';
    case 'file_write':
      return '文件写入';
    case 'file_read':
      return '文件读取';
    case 'network':
      return '网络请求';
    case 'app_install':
      return '安装应用';
    case 'mcp_tool':
      return 'MCP 工具';
  }
}

export const ApprovalDialog: React.FC = () => {
  const { id, request, pendingCount } = useAppSelector(selectApprovalDialog);

  if (!id || !request) return null;

  const decide = (decision: 'approved' | 'approved_session' | 'denied') => {
    // service 会把**这一个** id 从队列移除并 resolve。
    // ⚠️ 以前这里在 denied 时额外 dispatch resetDialog —— 队列化之后那样会
    //   把**其它**待审批一起清掉（它们再也没人回答）⇒ 现在只走 service。
    approvalService.resolvePending(id, decision);
  };

  return (
    <InputAnchorPopover
      open
      onDismiss={() => decide('denied')}
      ariaLabel="安全审批"
      maxWidth={560}
      layer="approval"
      // ⭐ v1.0.35 / plan 131 —— **决策类弹窗**：点空白 / Esc **都不关**
      //   （误点空白 = 误拒授权，是最典型的误操作）。
      //   ⇒ 只有「拒绝 / 本次允许 / 本次Session都允许」三个显式按钮能结束它，
      //     外加右上角的显式 ×（语义 = 拒绝）。
      dismissPolicy="explicit"
      showCloseButton
      closeLabel="拒绝本次请求并关闭"
    >
      <div className="px-5 py-3.5">
        <div className="flex items-center gap-2 pb-2.5 pop-rule pr-8" style={{ borderBottomWidth: 1, borderBottomStyle: 'solid' }}>
          <span className="text-amber-500" style={{ fontSize: 16 }}>⚠️</span>
          <h2 className="pop-text" style={{ fontSize: 14, fontWeight: 600 }}>安全审批</h2>
          {pendingCount > 0 && (
            <span
              className="ml-2 px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary"
              style={{ fontSize: 11 }}
              data-testid="approval-queue-badge"
            >
              还有 {pendingCount} 个待审批
            </span>
          )}
          <span className={`ml-auto text-xs font-medium ${SEVERITY_TEXT[request.severity]}`}>
            ⚡ {SEVERITY_LABEL[request.severity]}
          </span>
        </div>

        <div className="pt-3 space-y-2.5">
          <div>
            <div className="pop-faint" style={{ fontSize: 11 }}>
              数字员工请求执行 {renderType(request)}：
            </div>
            <pre
              className="pop-inset pop-text mt-1 px-3 py-2 rounded-lg border-0"
              style={{ fontSize: 12, fontFamily: 'ui-monospace, monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
            >
              {renderSubject(request)}
            </pre>
          </div>

          {/* ⭐ v1.0.39 / plan 172 W2-1 —— MCP 工具的**只读 / 可写徽标**。 */}
          {request.type === 'mcp_tool' && (
            <div className="flex items-center gap-2">
              <span
                className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                  request.readOnly
                    ? 'bg-green-500/15 text-green-700'
                    : 'bg-red-500/15 text-red-700'
                }`}
                data-testid="mcp-tool-access-badge"
              >
                {request.readOnly ? '只读工具' : '可写工具（会改动外部系统）'}
              </span>
              <span className="pop-faint" style={{ fontSize: 11 }}>
                {request.basis}
              </span>
            </div>
          )}

          <div>
            <div className="pop-faint" style={{ fontSize: 11 }}>命中策略</div>
            <p className="pop-muted mt-0.5" style={{ fontSize: 12 }}>
              {request.justification || '（无）'}
            </p>
          </div>

          {request.type === 'command' && request.matchedRules.length > 0 && (
            <div>
              <div className="pop-faint" style={{ fontSize: 11 }}>匹配规则</div>
              <ul className="mt-0.5 space-y-0.5" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {request.matchedRules.map((rule) => (
                  <li key={rule.id} className="pop-muted" style={{ fontSize: 11, fontFamily: 'ui-monospace, monospace' }}>
                    • {rule.target} {rule.pattern} → {rule.decision}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-3 mt-1 pop-rule" style={{ borderTopWidth: 1, borderTopStyle: 'solid' }}>
          <button
            type="button"
            onClick={() => decide('denied')}
            className="px-3 py-1.5 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
          >
            拒绝
          </button>
          <button
            type="button"
            onClick={() => decide('approved')}
            className="px-3 py-1.5 text-xs rounded border border-claude-accent text-claude-accent hover:bg-claude-accent/10 transition-colors"
          >
            本次允许
          </button>
          <button
            type="button"
            onClick={() => decide('approved_session')}
            className="px-3 py-1.5 text-xs font-semibold rounded bg-claude-accent text-white hover:bg-claude-accentHover transition-colors"
          >
            本次Session都允许
          </button>
        </div>
      </div>
    </InputAnchorPopover>
  );
};
