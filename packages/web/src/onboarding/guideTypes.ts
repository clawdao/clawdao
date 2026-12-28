/**
 * Guide / onboarding tour data contract.
 *
 * The shape intentionally mirrors ddn-hub's `sys_guides` records
 * (`client` / `pagePath` / `featureKey` / `priority` / `frequency` /
 * `content` / `steps`). ClawDao keeps the contract local-first: the same
 * JSON files can later be replaced by a remote `GET /guides/active`
 * response without touching the renderer.
 */

export type GuideType = 'tour' | 'notice' | 'promotion';
export type GuideFrequencyMode = 'once' | 'always' | 'daily' | 'oncePerVersion';

export interface GuideAudience {
  /** true = only show right after the first-run wizard completes. */
  newUser?: boolean;
  /** Optional login gate. Omitted = both states are eligible. */
  loggedIn?: boolean;
}

export interface GuideFrequency {
  mode?: GuideFrequencyMode;
  cooldownHours?: number;
  maxPerSession?: number;
}

export interface GuideStepTarget {
  kind?: 'selector' | 'dataGuideId';
  value: string;
}

export interface GuideStep {
  title: string;
  description?: string;
  placement?: string;
  target?: GuideStepTarget;
}

export interface GuideAction {
  text: string;
  action?: 'navigate' | 'openUrl' | 'close' | string;
  url?: string;
}

export interface GuideContent {
  title?: string;
  body?: string;
  imageUrl?: string;
  closeable?: boolean;
  primaryAction?: GuideAction;
  secondaryAction?: GuideAction;
}

export interface GuideDefinition {
  uuid: string;
  name: string;
  type: GuideType;
  /** "desktop" / "pc" / "app" — informational today, kept for remote parity. */
  client?: string;
  /** Path glob. `*` matches everything; `*` inside a segment is a prefix match. */
  pagePath?: string;
  featureKey?: string;
  /** `manual` guides only open from `requestGuide()`; default is auto. */
  trigger?: 'auto' | 'manual';
  enabled?: boolean;
  status?: string;
  priority?: number;
  audience?: GuideAudience;
  frequency?: GuideFrequency;
  content?: GuideContent;
  steps?: GuideStep[];
  tracking?: Record<string, unknown>;
}

const GUIDE_TYPES: readonly GuideType[] = ['tour', 'notice', 'promotion'];
const FREQUENCY_MODES: readonly GuideFrequencyMode[] = [
  'once',
  'always',
  'daily',
  'oncePerVersion',
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeAction(value: unknown): GuideAction | undefined {
  const record = asRecord(value);
  const text = asString(record?.text);
  if (!record || !text) return undefined;
  return {
    text,
    action: asString(record.action),
    url: asString(record.url),
  };
}

function normalizeStep(value: unknown): GuideStep | null {
  const record = asRecord(value);
  const title = asString(record?.title);
  if (!record || !title) return null;

  const targetRecord = asRecord(record.target);
  const targetValue = asString(targetRecord?.value);
  const target = targetValue
    ? {
        kind: targetRecord?.kind === 'dataGuideId' ? ('dataGuideId' as const) : ('selector' as const),
        value: targetValue,
      }
    : undefined;

  return {
    title,
    description: asString(record.description),
    placement: asString(record.placement),
    target,
  };
}

/**
 * Runtime validator. Invalid files are dropped instead of crashing the
 * renderer — a bad remote payload should never take down the app shell.
 */
export function normalizeGuide(input: unknown): GuideDefinition | null {
  const record = asRecord(input);
  if (!record) return null;

  const uuid = asString(record.uuid);
  const name = asString(record.name);
  const type = asString(record.type) as GuideType | undefined;
  if (!uuid || !name || !type || !GUIDE_TYPES.includes(type)) return null;

  const audience: GuideAudience = {};
  const audienceRecord = asRecord(record.audience);
  if (audienceRecord) {
    const newUser = asBoolean(audienceRecord.newUser);
    const loggedIn = asBoolean(audienceRecord.loggedIn);
    if (newUser !== undefined) audience.newUser = newUser;
    if (loggedIn !== undefined) audience.loggedIn = loggedIn;
  }

  const frequency: GuideFrequency = {};
  const frequencyRecord = asRecord(record.frequency);
  if (frequencyRecord) {
    const mode = asString(frequencyRecord.mode) as GuideFrequencyMode | undefined;
    if (mode && FREQUENCY_MODES.includes(mode)) frequency.mode = mode;
    const cooldownHours = asNumber(frequencyRecord.cooldownHours);
    const maxPerSession = asNumber(frequencyRecord.maxPerSession);
    if (cooldownHours !== undefined) frequency.cooldownHours = cooldownHours;
    if (maxPerSession !== undefined) frequency.maxPerSession = maxPerSession;
  }

  const contentRecord = asRecord(record.content);
  const content: GuideContent | undefined = contentRecord
    ? {
        title: asString(contentRecord.title),
        body: asString(contentRecord.body),
        imageUrl: asString(contentRecord.imageUrl),
        closeable: asBoolean(contentRecord.closeable),
        primaryAction: normalizeAction(contentRecord.primaryAction),
        secondaryAction: normalizeAction(contentRecord.secondaryAction),
      }
    : undefined;

  const steps = Array.isArray(record.steps)
    ? record.steps.map(normalizeStep).filter((step): step is GuideStep => step !== null)
    : undefined;

  return {
    uuid,
    name,
    type,
    client: asString(record.client),
    pagePath: asString(record.pagePath) ?? '*',
    featureKey: asString(record.featureKey),
    trigger: record.trigger === 'manual' ? 'manual' : 'auto',
    enabled: asBoolean(record.enabled) ?? true,
    status: asString(record.status) ?? 'published',
    priority: asNumber(record.priority) ?? 0,
    audience,
    frequency,
    content,
    steps,
    tracking: asRecord(record.tracking) ?? undefined,
  };
}
