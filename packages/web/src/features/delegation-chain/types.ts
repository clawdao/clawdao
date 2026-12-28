export type DelegationNodeAction = 'process' | 'approve' | 'review' | 'forward';

export interface DelegationNode {
  id: string;
  agentId: string;
  role: string;
  action: DelegationNodeAction;
  condition?: string;
  timeout?: number;
}

export type DelegationEdgeType = 'sequential' | 'parallel' | 'conditional';

export interface DelegationEdge {
  id: string;
  from: string;
  to: string;
  type: DelegationEdgeType;
  condition?: string;
}

export type DelegationTrigger = 'manual' | 'event' | 'schedule';

export type DelegationStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed';

export interface DelegationChain {
  id: string;
  name: string;
  description?: string;
  trigger: DelegationTrigger;
  triggerConfig?: Record<string, unknown>;
  nodes: DelegationNode[];
  edges: DelegationEdge[];
  status: DelegationStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
}

export type TaskPriority = 'low' | 'medium' | 'high';
export type TaskStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface QueuedTask {
  id: string;
  title: string;
  description?: string;
  type: string;
  priority: TaskPriority;
  status: TaskStatus;
  assignee?: string;
  delegationChainId?: string;
  currentNodeId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type TaskEventType =
  | 'task_created'
  | 'task_assigned'
  | 'task_completed'
  | 'task_failed'
  | 'node_advanced';

export interface TaskEvent {
  id: string;
  type: TaskEventType;
  taskId: string;
  nodeId?: string;
  agentId?: string;
  timestamp: string;
  details: Record<string, unknown>;
}

export interface CreateDelegationChainInput {
  name: string;
  description?: string;
  trigger: DelegationTrigger;
  triggerConfig?: Record<string, unknown>;
  nodes: Omit<DelegationNode, 'id'>[];
  edges: Omit<DelegationEdge, 'id'>[];
}

export interface UpdateDelegationChainInput {
  id: string;
  updates: Partial<Omit<DelegationChain, 'id' | 'createdAt'>>;
}

export interface CreateQueuedTaskInput {
  title: string;
  description?: string;
  type: string;
  priority: TaskPriority;
  assignee?: string;
  delegationChainId?: string;
  metadata?: Record<string, unknown>;
}
