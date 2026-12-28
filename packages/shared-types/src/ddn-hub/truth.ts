import type { DdnHubToolKind } from './blueprint.js';
import type { DdnHubHandoffStatus } from './handoff.js';

export type DdnHubRecordId = string | number;

export type DdnHubBlockerSeverity = 'info' | 'warning' | 'error';

export interface DdnHubToolBlocker {
  code: string;
  message: string;
  severity: DdnHubBlockerSeverity;
  toolKind: DdnHubToolKind;
  fieldPath?: string;
  retryable?: boolean;
  metadata?: Record<string, unknown>;
}

export type DdnHubAuditSource = 'provider' | 'handoff' | 'automation' | 'agent';

export interface DdnHubAuditMetadata {
  source: DdnHubAuditSource;
  actorId?: string;
  actorDisplayName?: string;
  daoId?: string;
  updatedAt?: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

export interface DdnHubDraftRef {
  toolKind: DdnHubToolKind;
  entityType: string;
  id: DdnHubRecordId;
  status?: string;
  title?: string;
  manageUrl?: string;
  previewUrl?: string;
  updatedAt?: string;
}

export interface DdnHubWorkflowInstanceRef {
  toolKind: DdnHubToolKind;
  workflowKey: string;
  instanceId: DdnHubRecordId;
  status: string;
  manageUrl?: string;
  updatedAt?: string;
}

export interface DdnHubPublishedVersionRef {
  toolKind: DdnHubToolKind;
  entityType: string;
  versionId: DdnHubRecordId;
  publishedAt?: string;
  publishedBy?: string;
  manageUrl?: string;
}

export interface DdnHubToolResultEnvelope<TData = Record<string, unknown>> {
  toolKind: DdnHubToolKind;
  data?: TData;
  blockers: DdnHubToolBlocker[];
  audit: DdnHubAuditMetadata;
  draftRef?: DdnHubDraftRef;
  workflowInstanceRef?: DdnHubWorkflowInstanceRef;
  publishedVersionRef?: DdnHubPublishedVersionRef;
  handoffStatus?: DdnHubHandoffStatus;
}