/**
 * Workflow DSL — JSON-based definition (v1.0.17).
 *
 * 见 `docs/plans/v1/06-multimodal-pipeline.md` §v1.0.17。
 */
export type NodeKind = 'skill' | 'agent' | 'mcp' | 'cron' | 'aigc' | 'output';

export interface WorkflowNode {
  id: string;
  kind: NodeKind;
  /** e.g. "summarizer", "pi", "github-automation" */
  ref: string;
  /** Static params for this node. */
  params?: Record<string, unknown>;
  /** Map of input port name → upstream node id. */
  inputs?: Record<string, string>;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
}

export interface Workflow {
  id: string;
  name: string;
  version: string;
  description?: string;
  inputs: Array<{ name: string; type: string; required?: boolean }>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  /** Optional timeout (ms) for the whole workflow. */
  timeoutMs?: number;
}

export const BUILTIN_WORKFLOWS: Workflow[] = [
  {
    id: 'podcast-to-blog',
    name: '播客转博客',
    version: '1.0.0',
    description: '将播客音频转录为博客文章',
    inputs: [
      { name: 'audioPath', type: 'string', required: true },
    ],
    nodes: [
      { id: 'transcribe', kind: 'skill', ref: 'baidu-asr', inputs: { audio: 'start' } },
      { id: 'summarize', kind: 'skill', ref: 'summarizer', inputs: { text: 'transcribe' } },
      { id: 'write', kind: 'skill', ref: 'chinese-writing', inputs: { summary: 'summarize' } },
    ],
    edges: [
      { from: 'transcribe', to: 'summarize' },
      { from: 'summarize', to: 'write' },
    ],
  },
  {
    id: 'video-clip-highlights',
    name: '视频精彩片段',
    version: '1.0.0',
    description: '检测视频精彩片段并切片',
    inputs: [
      { name: 'videoPath', type: 'string', required: true },
    ],
    nodes: [
      { id: 'detect', kind: 'aigc', ref: 'highlight-detector', inputs: { video: 'start' } },
      { id: 'cut', kind: 'aigc', ref: 'video-cutter', inputs: { highlights: 'detect' } },
    ],
    edges: [{ from: 'detect', to: 'cut' }],
  },
  {
    id: 'knowledge-base-update',
    name: '知识库更新',
    version: '1.0.0',
    description: '从 URL 抓取内容并更新知识库',
    inputs: [
      { name: 'url', type: 'string', required: true },
      { name: 'kbId', type: 'string', required: true },
    ],
    nodes: [
      { id: 'fetch', kind: 'mcp', ref: 'web-fetch', inputs: { url: 'start' } },
      { id: 'chunk', kind: 'aigc', ref: 'text-chunker', inputs: { content: 'fetch' } },
      { id: 'embed', kind: 'aigc', ref: 'embedder', inputs: { chunks: 'chunk' } },
      { id: 'save', kind: 'mcp', ref: 'kb-save', inputs: { embeddings: 'embed' } },
    ],
    edges: [
      { from: 'fetch', to: 'chunk' },
      { from: 'chunk', to: 'embed' },
      { from: 'embed', to: 'save' },
    ],
  },
];

/**
 * Validate a workflow: check for unknown references, cycles, missing inputs.
 */
export function validateWorkflow(workflow: Workflow): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const nodeIds = new Set(workflow.nodes.map((n) => n.id));
  for (const node of workflow.nodes) {
    for (const [port, upstreamId] of Object.entries(node.inputs || {})) {
      if (upstreamId === 'start') continue;
      if (!nodeIds.has(upstreamId)) {
        errors.push(`node "${node.id}" input "${port}" references unknown node "${upstreamId}"`);
      }
    }
  }
  for (const edge of workflow.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      errors.push(`edge references unknown node: ${edge.from} -> ${edge.to}`);
    }
  }
  // Cycle detection
  const adj = new Map<string, string[]>();
  for (const n of workflow.nodes) adj.set(n.id, []);
  for (const e of workflow.edges) adj.get(e.from)?.push(e.to);
  const colour = new Map<string, 'white' | 'grey' | 'black'>();
  for (const n of workflow.nodes) colour.set(n.id, 'white');
  const dfs = (id: string): void => {
    const c = colour.get(id);
    if (c === 'black') return;
    if (c === 'grey') {
      errors.push(`cycle detected at node "${id}"`);
      return;
    }
    colour.set(id, 'grey');
    for (const next of adj.get(id) || []) dfs(next);
    colour.set(id, 'black');
  };
  for (const n of workflow.nodes) dfs(n.id);
  return { valid: errors.length === 0, errors };
}

export function getWorkflowById(id: string): Workflow | undefined {
  return BUILTIN_WORKFLOWS.find((w) => w.id === id);
}
