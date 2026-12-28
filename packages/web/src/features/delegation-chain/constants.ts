import type { DelegationTrigger, DelegationNodeAction, TaskPriority } from './types';

export const DELEGATION_TRIGGERS: { value: DelegationTrigger; label: string }[] = [
  { value: 'manual', label: 'delegationChain.triggers.manual' },
  { value: 'event', label: 'delegationChain.triggers.event' },
  { value: 'schedule', label: 'delegationChain.triggers.schedule' },
];

export const NODE_ACTIONS: { value: DelegationNodeAction; label: string }[] = [
  { value: 'process', label: 'Process' },
  { value: 'approve', label: 'Approve' },
  { value: 'review', label: 'Review' },
  { value: 'forward', label: 'Forward' },
];

export const TASK_PRIORITIES: { value: TaskPriority; label: string; color: string }[] = [
  { value: 'low', label: 'runtimeMonitor.queue.priorities.low', color: '#10B981' },
  { value: 'medium', label: 'runtimeMonitor.queue.priorities.medium', color: '#F59E0B' },
  { value: 'high', label: 'runtimeMonitor.queue.priorities.high', color: '#EF4444' },
];

export const DEFAULT_TIMEOUT = 3600000;

export const SHEET_WIDTH = 480;
