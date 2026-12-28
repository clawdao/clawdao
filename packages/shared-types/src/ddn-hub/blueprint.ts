export type DdnHubToolKind =
  | 'site'
  | 'mobile'
  | 'writing'
  | 'poster'
  | 'collect'
  | 'topics'
  | 'templates'
  | 'wechat-distribution'
  | 'project'
  | 'task';

export type DdnHubTargetAction =
  | 'list'
  | 'read'
  | 'create'
  | 'update'
  | 'configure'
  | 'lock'
  | 'publish'
  | 'handoff'
  | 'start-workflow';

export type DdnHubWritingPostType =
  | 'article'
  | 'news'
  | 'proposal'
  | 'accounting'
  | 'idea'
  | 'info'
  | 'demo';

export type DdnHubAccessType = 'public' | 'private' | 'paid';

export interface DdnHubDaoContext {
  daoId: string;
  daoName?: string;
  actorId?: string;
  actorDisplayName?: string;
  roleLabel?: string;
}

export interface DdnHubToolIntent {
  toolKind: DdnHubToolKind;
  targetAction: DdnHubTargetAction;
  summary: string;
  targetRef?: string;
  sourceArtifactRefs?: string[];
  handoffRequested?: boolean;
}

export interface DdnHubContentBlueprint {
  title: string;
  description?: string;
  content?: string;
  contentMarkdown?: string;
  postType: DdnHubWritingPostType;
  author?: string;
  daoId?: string;
  accessType?: DdnHubAccessType;
  price?: number;
  parentId?: number;
  relatedIds?: number[];
  tags?: string[];
  category?: string;
  isFeatured?: boolean;
  isRecommended?: boolean;
  extraData?: Record<string, unknown>;
}

export interface DdnHubPosterBlueprint {
  name: string;
  type?: 'draft' | 'finished';
  config: Record<string, unknown>;
  engine?: string;
  templateId?: string | null;
}

export interface DdnHubSiteBlueprint {
  decoration: Record<string, unknown>;
}

export interface DdnHubPortalBlueprint {
  schemaVersion?: string;
  tabs: Record<string, unknown>;
}

export interface DdnHubCollectPlan {
  sourceName?: string;
  triggerMode?: 'manual' | 'scheduled' | 'webhook';
  query?: string;
  config?: Record<string, unknown>;
}

export interface DdnHubDistributionPlan {
  channel: 'wechat-distribution';
  workflowKey?: string;
  audienceSummary?: string;
  config?: Record<string, unknown>;
}

export interface DdnHubBlueprintEnvelope {
  daoContext?: DdnHubDaoContext;
  toolIntent: DdnHubToolIntent;
  contentBlueprint?: DdnHubContentBlueprint;
  posterBlueprint?: DdnHubPosterBlueprint;
  siteBlueprint?: DdnHubSiteBlueprint;
  portalBlueprint?: DdnHubPortalBlueprint;
  collectPlan?: DdnHubCollectPlan;
  distributionPlan?: DdnHubDistributionPlan;
  metadata?: Record<string, unknown>;
}