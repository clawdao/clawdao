/**
 * components/chat/TreeView.tsx — v1.0.27-pi plan 19 stage 3
 *
 * Renders a session's tree (from `SessionManager.getTree()`) as the
 * ASCII-style tree Claude Code uses for `/tree`. Each node shows the
 * entry type + first line of content; clicking a non-leaf sets the
 * leaf pointer on the server (via `getSessionBranch` + reload).
 *
 * The tree shape comes straight from the SDK:
 *
 *   interface SessionTreeNode {
 *     entry: SessionEntry;
 *     children: SessionTreeNode[];
 *     label?: string;
 *     labelTimestamp?: string;
 *   }
 *
 * ponytail: the visual idiom is deliberately plain ASCII. Real-time
 * selection / cross-session navigation live behind a future `/branch`
 * command — for plan 19 this is read-only.
 */
import React, { useEffect, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { getSessionTreeViaGateway } from '../../services/http/gatewayService';

export interface SessionTreeNode {
  entry: {
    type: string;
    id: string;
    parentId: string | null;
    timestamp: string;
    /** Free-form payload — depends on entry type. */
    [k: string]: unknown;
  };
  children: SessionTreeNode[];
  label?: string;
  labelTimestamp?: string;
}

export interface TreeViewProps {
  sessionKey: string;
  /** Current leaf id — the row is highlighted. */
  activeLeafId?: string | null;
  onClose?: () => void;
}

/** One-line preview per entry type, best-effort. */
function previewEntry(node: SessionTreeNode): string {
  const e = node.entry;
  switch (e.type) {
    case 'message': {
      const msg = (e as { message?: { role?: string; content?: unknown } }).message;
      const role = msg?.role ?? '?';
      const content = typeof msg?.content === 'string'
        ? msg.content
        : JSON.stringify(msg?.content ?? '');
      return `${role}: ${content.split('\n')[0].slice(0, 60)}`;
    }
    case 'compaction': {
      const c = e as { summary?: string; tokensBefore?: number };
      return `[compaction] ${c.tokensBefore ?? '?'} tokens → "${(c.summary ?? '').slice(0, 40)}"`;
    }
    case 'branch_summary': {
      const b = e as { summary?: string };
      return `[branch] "${(b.summary ?? '').slice(0, 60)}"`;
    }
    case 'model_change': {
      const m = e as { provider?: string; modelId?: string };
      return `[model] ${m.provider ?? '?'}/${m.modelId ?? '?'}`;
    }
    case 'label': {
      const l = e as { targetId?: string; label?: string };
      return `[label] ${l.label ?? '(cleared)'}`;
    }
    case 'session_info': {
      const s = e as { name?: string };
      return `[info] ${s.name ?? '(unset)'}`;
    }
    default:
      return `[${e.type}]`;
  }
}

const NodeRow: React.FC<{
  node: SessionTreeNode;
  depth: number;
  isLeaf: boolean;
  isActive: boolean;
}> = ({ node, depth, isLeaf, isActive }) => {
  const [open, setOpen] = useState(depth < 2);
  const hasChildren = node.children.length > 0;
  return (
    <div>
      <div
        className={`flex items-start gap-1 py-0.5 text-[12px] font-mono ${
          isActive ? 'text-claude-accent' : 'text-claude-textSecondary'
        }`}
        style={{ paddingLeft: depth * 16 }}
      >
        {hasChildren ? (
          <button
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 p-0.5 hover:bg-claude-surfaceInset rounded"
          >
            {open ? <ChevronDownIcon className="w-3 h-3" /> : <ChevronRightIcon className="w-3 h-3" />}
          </button>
        ) : (
          <span className="w-3 h-3 inline-block shrink-0" />
        )}
        <span className="shrink-0 text-claude-textTertiary">{isLeaf && isActive ? '●' : isLeaf ? '○' : '├'}</span>
        <span className="truncate">{previewEntry(node)}</span>
        {node.label && (
          <span className="ml-2 px-1.5 py-0 text-[10px] bg-claude-accent/15 text-claude-accent rounded">
            {node.label}
          </span>
        )}
      </div>
      {open && node.children.map((child) => (
        <NodeRow
          key={child.entry.id}
          node={child}
          depth={depth + 1}
          isLeaf={child.children.length === 0}
          isActive={false}
        />
      ))}
    </div>
  );
};

export const TreeView: React.FC<TreeViewProps> = ({ sessionKey, activeLeafId, onClose }) => {
  const [tree, setTree] = useState<SessionTreeNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { tree } = await getSessionTreeViaGateway(sessionKey);
        if (!cancelled) setTree(tree as SessionTreeNode[]);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionKey]);

  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center" onClick={onClose}>
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl w-[640px] max-h-[80vh] overflow-y-auto p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold text-claude-text">会话树 · {sessionKey}</h3>
          <button
            onClick={onClose}
            className="text-claude-textSecondary hover:text-claude-text text-[12px]"
          >
            关闭 (Esc)
          </button>
        </div>
        {error && (
          <div className="text-red-500 text-[12px] mb-2">加载失败：{error}</div>
        )}
        {!tree && !error && (
          <div className="text-claude-textTertiary text-[12px]">加载中…</div>
        )}
        {tree && tree.length === 0 && (
          <div className="text-claude-textTertiary text-[12px]">(空会话)</div>
        )}
        {tree && tree.map((root) => (
          <NodeRow
            key={root.entry.id}
            node={root}
            depth={0}
            isLeaf={root.children.length === 0}
            isActive={root.entry.id === activeLeafId}
          />
        ))}
      </div>
    </div>
  );
};

export default TreeView;
