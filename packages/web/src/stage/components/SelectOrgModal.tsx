/**
 * SelectOrgModal.tsx — plan 159
 *
 * 渲染 selectOrg.slice 的 current 请求：可搜索的组织单选列表（选项可 >4 个，
 * 因此不能用 AskUserQuestionModal 的 2~4 选项底座）。用户点选一个组织 →
 * 提交 daoId 给 sidecar 的 select_tenant 工具；取消 / 超时 fail-closed。
 *
 * 底座复用 InputAnchorPopover（与 AskUserQuestionModal 同款，贴输入框上方）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import { InputAnchorPopover } from '../../components/common/InputAnchorPopover';
import {
  selectActiveSelectOrg,
  type SelectOrgRequest,
} from '../../store/slices/selectOrg.slice';
import { submitSelectOrgAnswer } from '../../services/bus/selectOrgBridge';

/** 弹窗家族统一 accent（与 AskUserQuestionModal 同源，带 fallback 防主题变量缺失）。 */
const ACCENT = 'var(--claude-accent, #D97757)';
/** 选中行底色：与 AskUserQuestionModal OptionButton 的选中 tint 同款。 */
const SELECTED_BG = 'rgba(217, 119, 87, 0.08)';

interface SelectOrgModalProps {
  request?: SelectOrgRequest | null;
}

export const SelectOrgModal: React.FC<SelectOrgModalProps> = ({ request: override }) => {
  const fromStore = useSelector(selectActiveSelectOrg) as SelectOrgRequest | null;
  const request = override !== undefined ? override : fromStore;
  const [selectedId, setSelectedId] = useState<string>('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    setSelectedId('');
    setQuery('');
  }, [request?.callId]);

  // ⭐⭐ 2026-12-09 真机事故修复（同族缺陷 C）—— **到点自毁**。
  //
  // sidecar 的 `selectTenant()` 在 timeoutMs 到点就删掉 pending 项并 fail-closed，
  // 而这个弹窗**从不消费** request.timeoutMs（对比 AskUserQuestionModal 的
  // 倒计时自毁）⇒ 服务端早就不等了，弹窗却永远挂着 ⇒ 之后每次点击都只是在
  // 一个死 callId 上重试（404）。
  useEffect(() => {
    if (!request) return;
    const timeoutMs = request.timeoutMs;
    if (typeof timeoutMs !== 'number' || timeoutMs <= 0) return;
    const deadline = (request.publishedAt ?? Date.now()) + timeoutMs;
    const left = deadline - Date.now();
    if (left <= 0) {
      void submitSelectOrgAnswer(request.callId, { kind: 'timeout' });
      return;
    }
    const timer = setTimeout(() => {
      void submitSelectOrgAnswer(request.callId, { kind: 'timeout' });
    }, left);
    return () => clearTimeout(timer);
  }, [request]);

  const filtered = useMemo(() => {
    const options = request?.options || [];
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(o =>
      o.daoName.toLowerCase().includes(q) || o.daoId.toLowerCase().includes(q));
  }, [request?.options, query]);

  const cancel = () => {
    if (request) void submitSelectOrgAnswer(request.callId, { kind: 'cancelled' });
  };
  const submit = () => {
    const chosen = request?.options.find(o => o.daoId === selectedId);
    if (!request || !chosen) return;
    void submitSelectOrgAnswer(request.callId, {
      kind: 'selected',
      daoId: chosen.daoId,
      daoName: chosen.daoName,
    });
  };

  return (
    <InputAnchorPopover
      open={!!request}
      onDismiss={cancel}
      ariaLabel="Select target organization"
      maxWidth={520}
      layer="question"
      dismissPolicy="explicit"
      showCloseButton
      closeLabel="取消选择组织"
    >
      <div className="px-5 py-4">
        <div className="pop-faint" style={{ fontSize: 11, letterSpacing: 0.5 }}>
          选择本次操作的目标组织
        </div>
        <div style={{ fontSize: 14, fontWeight: 500, margin: '6px 0 10px' }}>
          后续操作都将作用在你选中的组织上
        </div>

        {request?.hint && (
          <div className="pop-faint" style={{ fontSize: 12, marginBottom: 8 }}>
            你在对话里提到了「{request.hint}」，但没有唯一匹配的组织，请从下面确认：
          </div>
        )}

        <input
          autoFocus
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索组织名称…"
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '7px 10px',
            marginBottom: 8,
            fontSize: 13,
          }}
        />

        {/* ⭐ 2026-12-19 真机修复（用户截图：点组织行无任何选中反馈）：
            原引用 --color-border-tertiary / --color-background-info / --color-border-primary /
            --color-text-info 四个**本仓主题不存在**的变量 —— var() 无定义且无 fallback 时
            整条声明 invalid at computed-value time ⇒ 圆点 / 分隔线 / 选中高亮全部不渲染，
            点击后 state 更新了但视觉零反馈。统一改用弹窗家族真实 token
            （--pop-* + --claude-accent，与 AskUserQuestionModal 同源）。 */}
        <div style={{ maxHeight: 256, overflowY: 'auto', border: '1px solid var(--pop-border)', borderRadius: 8 }}>
          {filtered.length === 0 && (
            <div className="pop-faint" style={{ padding: 12, fontSize: 13 }}>没有匹配的组织</div>
          )}
          {filtered.map(o => {
            const isSelected = selectedId === o.daoId;
            return (
              <button
                key={o.daoId}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => setSelectedId(o.daoId)}
                className="pop-hover"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  textAlign: 'left',
                  padding: '9px 12px',
                  border: 'none',
                  borderBottom: '1px solid var(--pop-border)',
                  // 未选中不写 inline background ⇒ pop-hover 的悬停反馈能生效；
                  // 选中 tint 用 inline 压住 hover，保证选中态不被悬停盖掉。
                  background: isSelected ? SELECTED_BG : undefined,
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                <span aria-hidden="true" style={{
                  width: 12, height: 12, borderRadius: '50%',
                  border: `1.5px solid ${isSelected ? ACCENT : 'var(--pop-muted)'}`,
                  background: isSelected ? ACCENT : 'transparent',
                  flexShrink: 0,
                }} />
                <span style={{ flex: 1 }}>{o.daoName}</span>
                {o.roleLabel && <span className="pop-faint" style={{ fontSize: 11 }}>{o.roleLabel}</span>}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button type="button" onClick={cancel} style={{ fontSize: 13 }}>取消</button>
          <button
            type="button"
            onClick={submit}
            disabled={!selectedId}
            style={{
              fontSize: 13,
              fontWeight: 500,
              padding: '6px 14px',
              borderRadius: 8,
              border: 'none',
              // 禁用 / 可用视觉与选中态联动（同款 AskUserQuestionModal 提交按钮）。
              background: selectedId ? ACCENT : 'var(--pop-inset)',
              color: selectedId ? '#fff' : 'var(--pop-faint)',
              cursor: selectedId ? 'pointer' : 'not-allowed',
            }}
          >
            使用此组织
          </button>
        </div>
      </div>
    </InputAnchorPopover>
  );
};

export default SelectOrgModal;
