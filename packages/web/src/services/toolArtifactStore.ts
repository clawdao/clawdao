// @ts-nocheck
import type { DdnHubHandoffArtifact, DdnHubHandoffEntryKey } from '@clawdao/shared-types';
import { CONFIG_KEYS } from '../config';
import { localStore } from './store';

interface StoredToolArtifactState {
  latestHandoffArtifact: DdnHubHandoffArtifact | null;
}

const HANDOFF_ENTRY_KEYS = new Set<DdnHubHandoffEntryKey>([
  'article-editor',
  'auto-collect',
  'site-design',
  'cms-posts',
]);

const normalizeString = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim();
};

const normalizeStringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeString(item))
    .filter(Boolean);
};

const normalizeRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  return value as Record<string, unknown>;
};

const normalizeRecordList = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item));
};

const normalizeHandoffEntryKey = (value: unknown): DdnHubHandoffEntryKey | null => {
  const normalized = normalizeString(value);
  if (!HANDOFF_ENTRY_KEYS.has(normalized as DdnHubHandoffEntryKey)) {
    return null;
  }

  return normalized as DdnHubHandoffEntryKey;
};

const normalizeArtifact = (value: unknown): DdnHubHandoffArtifact | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const id = normalizeString(record.id);
  const sourceEntryKey = normalizeHandoffEntryKey(record.sourceEntryKey ?? record.actionKey);
  const title = normalizeString(record.title ?? record.actionName);
  const summary = normalizeString(record.summary);
  const launchUrl = normalizeString(record.launchUrl);
  const fileName = normalizeString(record.fileName);
  const content = normalizeString(record.content);
  const generatedAt = normalizeString(record.generatedAt);
  const artifactRef = normalizeRecord(record.artifactRef);
  const draftRef = normalizeRecord(record.draftRef);
  const workflowInstanceRef = normalizeRecord(record.workflowInstanceRef);
  const handoffStatus = normalizeRecord(record.handoffStatus);
  const publishedVersionRef = normalizeRecord(record.publishedVersionRef);
  const blockers = normalizeRecordList(record.blockers);
  const audit = normalizeRecord(record.audit);
  const projectionState = normalizeString(record.projectionState);

  if (!id || !sourceEntryKey || !title || !fileName || !content || !generatedAt) {
    return null;
  }

  return {
    id,
    sourceEntryKey,
    title,
    summary,
    launchUrl: launchUrl || undefined,
    fileName,
    content,
    verificationChecklist: normalizeStringList(record.verificationChecklist ?? record.checklist),
    warnings: normalizeStringList(record.warnings),
    generatedAt,
    ...(artifactRef ? { artifactRef: artifactRef as unknown as DdnHubHandoffArtifact['artifactRef'] } : {}),
    ...(draftRef ? { draftRef: draftRef as unknown as DdnHubHandoffArtifact['draftRef'] } : {}),
    ...(workflowInstanceRef ? { workflowInstanceRef: workflowInstanceRef as unknown as DdnHubHandoffArtifact['workflowInstanceRef'] } : {}),
    ...(handoffStatus ? { handoffStatus: handoffStatus as unknown as DdnHubHandoffArtifact['handoffStatus'] } : {}),
    ...(publishedVersionRef ? { publishedVersionRef: publishedVersionRef as unknown as DdnHubHandoffArtifact['publishedVersionRef'] } : {}),
    ...(blockers.length > 0 ? { blockers: blockers as unknown as DdnHubHandoffArtifact['blockers'] } : {}),
    ...(audit ? { audit: audit as unknown as DdnHubHandoffArtifact['audit'] } : {}),
    ...(projectionState ? { projectionState: projectionState as DdnHubHandoffArtifact['projectionState'] } : {}),
  };
};

const readStoredArtifact = (value: unknown): DdnHubHandoffArtifact | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  return normalizeArtifact(record.latestHandoffArtifact ?? record.latestPackage);
};

class ToolArtifactStoreService {
  async getLatestHandoffArtifact(): Promise<DdnHubHandoffArtifact | null> {
    const storedArtifact = await localStore.getItem<StoredToolArtifactState>(CONFIG_KEYS.TOOL_HANDOFF_ARTIFACT);
    const normalizedArtifact = readStoredArtifact(storedArtifact);
    if (normalizedArtifact) {
      return normalizedArtifact;
    }

    const legacyArtifact = await localStore.getItem<{ latestPackage: unknown }>(CONFIG_KEYS.PUBLISH_BRIDGE_PACKAGE);
    return readStoredArtifact(legacyArtifact);
  }

  async saveLatestHandoffArtifact(nextArtifact: DdnHubHandoffArtifact): Promise<void> {
    await Promise.all([
      localStore.setItem<StoredToolArtifactState>(CONFIG_KEYS.TOOL_HANDOFF_ARTIFACT, {
        latestHandoffArtifact: nextArtifact,
      }),
      localStore.removeItem(CONFIG_KEYS.PUBLISH_BRIDGE_PACKAGE),
    ]);
  }

  async clearLatestHandoffArtifact(): Promise<void> {
    await Promise.all([
      localStore.removeItem(CONFIG_KEYS.TOOL_HANDOFF_ARTIFACT),
      localStore.removeItem(CONFIG_KEYS.PUBLISH_BRIDGE_PACKAGE),
    ]);
  }
}

export const toolArtifactStoreService = new ToolArtifactStoreService();