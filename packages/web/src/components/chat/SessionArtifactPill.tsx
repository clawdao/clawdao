/**
 * SessionArtifactPill — v1.0.30+（2026-09-16 用户批注）。
 *
 * 把 session 级产物胶囊从消息流（ChatBubble 内部）搬到 TokenUsageStrip
 * 右侧，永远显示在 CEO chat / SessionPanel 的输入框上方。
 *
 * 数据来源（双轨）：
 *   1. 当前 session 的 messages —— 通过 `deriveArtifactsFromToolCalls`
 *      扫所有 toolCalls 的 file_path 拿到产物列表。bus-event 是否写
 *      artifact.slice 都能覆盖（实时 + 重载两条路径都走 toolCalls）。
 *   2. `state.artifact.entries` —— bus-event / fileWatcher 主动写入的
 *      registry，覆盖模型从未发出 tool_call（比如通过 MCP 直写文件）的产物。
 *
 * 合并去重后喂给内联的 ArtifactGroupPill（胶囊 + Popover 列表）。
 *
 * Ponytail ceiling:
 *   - 不跨 session 聚合（用户要求的是当前 session 视角）
 *   - 不做实时排序/分组（按 chat 时间 / artifact slice 注册顺序）
 *   - 不再读 msg.artifacts 结构化字段（无生产者，删）
 */
import React, { useCallback, useMemo } from 'react';
import { Popover } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectActiveProject } from '../../store/slices/project.slice';
import { selectFileRootPath } from '../../store/slices/file.slice';
import { selectArtifactEntries } from '../../store/slices/artifact.slice';
import { selectCeoChatSessions, selectActiveCeoSessionId, type CeoChatSession } from '../../store/slices/ceoChat.slice';
import { openProductTarget } from '../../services/appDock/dockOpener';
import { deriveArtifactsFromToolCalls } from '../../services/chat/artifactDerivation';
import { toCeoSessionKey } from '../../services/pi/ceoSessionKey';
import type { ArtifactRef } from '../../services/chat/types';

function inferKind(path: string): ArtifactRef['kind'] {
  const lower = path.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) return 'image';
  if (/\.(mp4|mov|webm|m4v)$/.test(lower)) return 'video';
  if (/\.(svg)$/.test(lower)) return 'svg';
  if (/\.(md|markdown)$/.test(lower)) return 'markdown';
  if (/\.(html?)$/.test(lower)) return 'html';
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(lower)) return 'audio';
  return 'file';
}

const FALLBACK_LABEL = '（未命名产物）';

/** 文件名 + 所在目录（目录只留末两段，避免撑爆消息流）。
 *  ponytail: 内联自原 ArtifactInline.tsx —— 现已删除。 */
function splitArtifactPath(path: string): { name: string; dir: string } {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const name = parts.pop() || FALLBACK_LABEL;
  const dir = parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
  return { name, dir };
}

export interface SessionArtifactPillProps {
  /** FE 裸 CEO session id（CEO chat 用 activeSessionId）。 */
  sessionId: string | null;
}

export const SessionArtifactPill: React.FC<SessionArtifactPillProps> = ({ sessionId }) => {
  const dispatch = useAppDispatch();
  const activeProject = useAppSelector(selectActiveProject);
  // v1.0.31 — only `rootPath` was read off the projection; subscribing
  // to the whole file scope re-rendered this pill (one per message) on
  // every directory listing write.
  const spaceRootPath = useAppSelector(selectFileRootPath);
  const entries = useAppSelector(selectArtifactEntries);
  const ceoSessions = useAppSelector(selectCeoChatSessions);
  const activeCeoSessionId = useAppSelector(selectActiveCeoSessionId);

  const currentAppPath = activeProject?.path ?? null;

  const refs = useMemo<ArtifactRef[]>(() => {
    const targetSessionId = sessionId ?? activeCeoSessionId;
    if (!targetSessionId) return [];
    const ceoSession = ceoSessions.find((s: CeoChatSession) => s.id === targetSessionId);
    const msgs = ceoSession?.messages ?? [];

    const seen = new Set<string>();
    const out: ArtifactRef[] = [];
    const push = (path: string) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      out.push({ artifactId: path, kind: inferKind(path) });
    };

    // 1) 当前 ceo session 的 messages：从 toolCalls 派生 file_path。
    for (const m of msgs) {
      const derived = deriveArtifactsFromToolCalls(m.toolCalls ?? []);
      for (const r of derived) push(r.artifactId);
    }
    // 2) artifact.entries 兜底（bus-event / fileWatcher 注册的）—— 同时匹配
    //    裸 id 和 BE key (`clawdao:ceo:<id>`)
    //    v1.0.30 — the canonical key keeps the `ceo-` prefix, i.e.
    //    `clawdao:ceo:ceo-<ts>-<n>` (matches the on-disk filename stem).
    const beKey = toCeoSessionKey(targetSessionId);
    for (const e of entries) {
      if (e.sessionId !== targetSessionId && e.sessionId !== beKey) continue;
      if (!e.path) continue;
      push(e.path);
    }
    return out;
  }, [sessionId, activeCeoSessionId, ceoSessions, entries]);

  const deps = useMemo(
    () => ({ currentAppPath, spaceRootPath, dispatch }),
    [currentAppPath, spaceRootPath, dispatch],
  );

  const handleExpand = useCallback(
    (artifactId: string) => {
      void openProductTarget(artifactId, deps);
    },
    [deps],
  );

  const targetSessionId = sessionId ?? activeCeoSessionId;
  if (!targetSessionId || refs.length === 0) return null;
  return <ArtifactGroupPill refs={refs} onExpand={handleExpand} />;
};

/** 「产物 (N)」胶囊 + 列表 Popover。点击任一条 → 同一 onExpand
 *  （→ openProductTarget）。ponytail: 原文件 ArtifactInlineList.tsx
 *  已删除；整体内联进 SessionArtifactPill.tsx，避免新建单组件文件。 */
const ArtifactGroupPill: React.FC<{
  refs: ArtifactRef[];
  onExpand: (artifactId: string) => void;
}> = ({ refs, onExpand }) => {
  const seen = new Set<string>();
  const items = refs
    .map((r) => ({ ref: r, ...splitArtifactPath(r.artifactId) }))
    .filter((it) => (seen.has(it.ref.artifactId) ? false : (seen.add(it.ref.artifactId), true)));

  const content = (
    <div
      data-testid="artifact-group-popover-list"
      style={{ maxWidth: 360, maxHeight: 360, overflowY: 'auto', padding: 4 }}
    >
      {items.map(({ ref, name, dir }) => (
        <button
          key={ref.artifactId}
          type="button"
          data-testid="artifact-group-popover-item"
          onClick={() => onExpand(ref.artifactId)}
          className="w-full text-left px-2 py-1.5 rounded hover:bg-claude-surfaceInset transition-colors flex items-baseline gap-2"
          title={ref.artifactId}
        >
          <span className="text-[13px] text-claude-text shrink-0 truncate max-w-[160px]">{name}</span>
          {dir && (
            <span className="text-[11px] text-claude-textTertiary truncate flex-1">{dir}</span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="click"
      placement="topLeft"
      arrow={false}
    >
      <button
        type="button"
        data-testid="artifact-group-pill"
        className="self-start inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-claude-accent/10 text-claude-accent text-xs hover:bg-claude-accent/20 transition-colors"
      >
        <FolderOpenOutlined />
        <span>产物（已生成 {refs.length} 个文件）</span>
      </button>
    </Popover>
  );
};

export default SessionArtifactPill;