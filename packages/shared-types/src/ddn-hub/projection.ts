import type { DdnHubToolKind } from './blueprint.js';
import type { DdnHubHandoffStatus } from './handoff.js';
import type {
  DdnHubAuditMetadata,
  DdnHubDraftRef,
  DdnHubPublishedVersionRef,
  DdnHubToolBlocker,
  DdnHubWorkflowInstanceRef,
} from './truth.js';

export type DdnHubHandoffEntryKey = 'article-editor' | 'auto-collect' | 'site-design' | 'cms-posts';

export const DDN_HUB_HANDOFF_SOURCE = 'ddn-hub-handoff';

export type DdnHubHandoffSource = typeof DDN_HUB_HANDOFF_SOURCE;

export const isDdnHubHandoffSource = (
  value: unknown,
): value is DdnHubHandoffSource => {
  return value === DDN_HUB_HANDOFF_SOURCE;
};

export type DdnHubArtifactSource = 'current-workspace' | 'skill-pack' | 'agent' | 'manual';

export interface DdnHubHandoffArtifact {
  id: string;
  sourceEntryKey: DdnHubHandoffEntryKey;
  title: string;
  summary: string;
  launchUrl?: string;
  fileName: string;
  content: string;
  verificationChecklist: string[];
  warnings: string[];
  generatedAt: string;
  artifactRef?: DdnHubArtifactRef;
  draftRef?: DdnHubDraftRef;
  workflowInstanceRef?: DdnHubWorkflowInstanceRef;
  publishedVersionRef?: DdnHubPublishedVersionRef;
  handoffStatus?: DdnHubHandoffStatus;
  blockers?: DdnHubToolBlocker[];
  audit?: DdnHubAuditMetadata;
  projectionState?: DdnHubProjectionState;
}

export interface DdnHubArtifactRef {
  artifactRef: string;
  toolKind: DdnHubToolKind;
  source: DdnHubArtifactSource;
  title?: string;
  description?: string;
  generatedAt?: string;
}

export type DdnHubProjectionState =
  | 'artifact-ready'
  | 'provider-write-pending'
  | 'draft-ready'
  | 'handoff-active'
  | 'workflow-running'
  | 'awaiting-visual-check'
  | 'needs-rework'
  | 'published-pending-verification'
  | 'verified-published';

export type DdnHubVerificationChecklistItemStatus = 'pending' | 'passed' | 'failed';

export interface DdnHubVerificationChecklistItem {
  id: string;
  label: string;
  status: DdnHubVerificationChecklistItemStatus;
  detail?: string;
  evidenceRef?: string;
}

export interface DdnHubVerificationChecklist {
  checklistId?: string;
  toolKind: DdnHubToolKind;
  items: DdnHubVerificationChecklistItem[];
  updatedAt?: string;
}

export interface DdnHubProjectionEnvelope {
  artifactRef?: DdnHubArtifactRef;
  draftRef?: DdnHubDraftRef;
  workflowInstanceRef?: DdnHubWorkflowInstanceRef;
  publishedVersionRef?: DdnHubPublishedVersionRef;
  handoffStatus?: DdnHubHandoffStatus;
  verificationChecklist?: DdnHubVerificationChecklist;
  blockers: DdnHubToolBlocker[];
  projectionState: DdnHubProjectionState;
  lastSyncedAt?: string;
}