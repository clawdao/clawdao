/**
 * Frequency capping + first-run markers for the guide host.
 *
 * Kept as pure functions with injectable storage so the behavior is
 * unit-testable and does not depend on the renderer being mounted.
 */

import type { GuideDefinition } from './guideTypes';

export const ONBOARDING_COMPLETED_KEY = 'clawdao:onboarding-completed';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface GuideStorageOptions {
  storage?: StorageLike | null;
  session?: StorageLike | null;
  /** Runtime app version. Used by `oncePerVersion`. */
  version?: string;
  /** Injectable clock for tests. */
  now?: number;
  /** Manual trigger: bypass frequency caps (but not enabled/audience). */
  force?: boolean;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function defaultSession(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function read(storage: StorageLike | null | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: StorageLike | null | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Private mode / quota exceeded — failing open is better than blocking
    // the whole onboarding flow.
  }
}

export function guideBaseKey(uuid: string): string {
  return `guide:${uuid}`;
}

export function guideSessionCountKey(uuid: string): string {
  return `guide:session:${uuid}`;
}

export function getGuideSessionCount(
  uuid: string,
  options: GuideStorageOptions = {},
): number {
  const raw = read(options.session ?? defaultSession(), guideSessionCountKey(uuid));
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function canShowGuide(
  guide: Pick<GuideDefinition, 'uuid' | 'frequency'>,
  options: GuideStorageOptions = {},
): boolean {
  if (options.force) return true;

  const storage = options.storage ?? defaultStorage();
  const session = options.session ?? defaultSession();
  const frequency = guide.frequency ?? {};
  const mode = frequency.mode ?? 'once';
  const baseKey = guideBaseKey(guide.uuid);
  const now = options.now ?? Date.now();

  const maxPerSession = Number(frequency.maxPerSession ?? 0);
  if (maxPerSession > 0 && getGuideSessionCount(guide.uuid, { session }) >= maxPerSession) {
    return false;
  }

  const cooldownHours = Number(frequency.cooldownHours ?? 0);
  if (cooldownHours > 0) {
    const lastShown = Number(read(storage, `${baseKey}:lastShown`) ?? 0);
    if (lastShown && now - lastShown < cooldownHours * 3_600_000) {
      return false;
    }
  }

  if (mode === 'always') return true;
  if (mode === 'once') return !read(storage, `${baseKey}:once`);
  if (mode === 'daily') {
    const today = new Date(now).toISOString().slice(0, 10);
    return read(storage, `${baseKey}:daily`) !== today;
  }
  if (mode === 'oncePerVersion') {
    const version = options.version || 'dev';
    return !read(storage, `${baseKey}:oncePerVersion:${version}`);
  }

  return true;
}

export function markGuideShown(
  guide: Pick<GuideDefinition, 'uuid' | 'frequency'>,
  options: GuideStorageOptions = {},
): void {
  const storage = options.storage ?? defaultStorage();
  const session = options.session ?? defaultSession();
  const frequency = guide.frequency ?? {};
  const mode = frequency.mode ?? 'once';
  const baseKey = guideBaseKey(guide.uuid);
  const now = options.now ?? Date.now();

  write(storage, `${baseKey}:lastShown`, String(now));
  if (mode === 'once') write(storage, `${baseKey}:once`, 'true');
  if (mode === 'daily') {
    write(storage, `${baseKey}:daily`, new Date(now).toISOString().slice(0, 10));
  }
  if (mode === 'oncePerVersion') {
    const version = options.version || 'dev';
    write(storage, `${baseKey}:oncePerVersion:${version}`, 'true');
  }

  write(session, guideSessionCountKey(guide.uuid), String(getGuideSessionCount(guide.uuid, { session }) + 1));
}

export function markOnboardingCompleted(): void {
  const storage = defaultStorage();
  write(storage, ONBOARDING_COMPLETED_KEY, '1');
}

export function hasCompletedOnboarding(): boolean {
  return read(defaultStorage(), ONBOARDING_COMPLETED_KEY) === '1';
}

/** Path matcher: `*` matches everything, `*` inside a pattern is a prefix match. */
export function matchPagePath(pattern: string | undefined, pagePath: string): boolean {
  const normalizedPattern = pattern?.trim() || '*';
  if (normalizedPattern === '*') return true;
  if (normalizedPattern.endsWith('*')) {
    return pagePath.startsWith(normalizedPattern.slice(0, -1));
  }
  return normalizedPattern === pagePath;
}
