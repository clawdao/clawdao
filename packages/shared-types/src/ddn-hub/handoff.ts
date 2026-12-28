import type { DdnHubDaoContext, DdnHubToolIntent, DdnHubToolKind } from './blueprint.js';

export type DdnHubProviderTemplateId = 'ddn-hub';

export type DdnHubProviderReadinessState =
  | 'not-logged-in'
  | 'no-dao'
  | 'session-expired'
  | 'forbidden'
  | 'ready';

export type DdnHubSessionTransportMode = 'bearer' | 'cookie' | 'handoff-session';

export interface DdnHubProviderBindingRef {
  providerTemplateId: DdnHubProviderTemplateId;
  baseUrl: string;
  authConfigured: boolean;
  daoId?: string;
  requestTimeoutMs?: number;
  transportMode: DdnHubSessionTransportMode;
}

export interface DdnHubProviderReadinessSummary {
  state: DdnHubProviderReadinessState;
  message?: string;
  missingFields: string[];
  binding: DdnHubProviderBindingRef;
}

export type DdnHubHandoffState =
  | 'idle'
  | 'requested'
  | 'active'
  | 'returned'
  | 'expired'
  | 'failed';

export interface DdnHubHandoffRequest {
  toolKind: DdnHubToolKind;
  toolIntent?: DdnHubToolIntent;
  daoContext?: Pick<DdnHubDaoContext, 'daoId' | 'daoName'>;
  artifactRef?: string;
  targetRef?: string;
  returnTo?: string;
  summary?: string;
}

export interface DdnHubHandoffSessionRef {
  handoffId: string;
  redirectUrl: string;
  expiresAt: string;
  returnTo?: string;
}

export interface DdnHubHandoffStatus {
  state: DdnHubHandoffState;
  toolKind: DdnHubToolKind;
  handoffId?: string;
  redirectUrl?: string;
  expiresAt?: string;
  returnTo?: string;
  sourceArtifactRef?: string;
  message?: string;
}