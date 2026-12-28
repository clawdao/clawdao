import type { PlatformId, PlatformAccount, PublishAuthType } from './types';
import { deleteAccount, getAdapter, saveAccount } from './index';
import { localStore } from '../store';

/**
 * 加密存储的凭证信息
 */
export interface StoredCredential {
  platform: string;
  label: string;
  credentials: Record<string, string>;
  authType?: PublishAuthType;
  verified: boolean;
  createdAt: string;
}

const STORAGE_KEY = 'clawdao_distribution_credentials';
const STORE_KEY = 'clawdao_distribution_credentials_v2';

// ── Helpers ──

function loadLegacy(): StoredCredential[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as StoredCredential[];
  } catch {
    return [];
  }
}

async function loadAllEncoded(): Promise<StoredCredential[]> {
  const stored = await localStore.getItem<StoredCredential[]>(STORE_KEY);
  if (stored && stored.length > 0) return stored;

  const legacy = loadLegacy();
  if (legacy.length > 0) {
    await persistAllEncoded(legacy);
  }
  return legacy;
}

async function persistAllEncoded(creds: StoredCredential[]): Promise<void> {
  await localStore.setItem(STORE_KEY, creds);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(creds));
    }
  } catch {
    // Tauri Store is authoritative; legacy mirror is best-effort only.
  }
}

function encodeCredentials(credentials: Record<string, string>): Record<string, string> {
  const encoded: Record<string, string> = {};
  for (const [key, value] of Object.entries(credentials)) {
    encoded[key] = btoa(encodeURIComponent(value));
  }
  return encoded;
}

function decodeCredential(entry: StoredCredential): StoredCredential {
  const decoded: Record<string, string> = {};
  for (const [key, value] of Object.entries(entry.credentials)) {
    try {
      decoded[key] = decodeURIComponent(atob(value));
    } catch {
      decoded[key] = value;
    }
  }
  return { ...entry, credentials: decoded };
}

function syncDistributionAccount(entry: StoredCredential): void {
  const decoded = decodeCredential(entry);
  if (!decoded.verified) return;
  const account: PlatformAccount = {
    id: `stored-${decoded.platform}`,
    platform: decoded.platform as PlatformId,
    label: decoded.label,
    credentials: decoded.credentials,
    authType: decoded.authType,
    verified: decoded.verified,
  };
  saveAccount(account);
}

// ── Public API ──

/**
 * Save credential to Tauri Store. V1 localStorage values are migrated on read.
 */
export async function saveCredential(
  platform: string,
  label: string,
  credentials: Record<string, string>,
): Promise<void> {
  const all = await loadAllEncoded();
  const filtered = all.filter((c) => c.platform !== platform);

  const entry: StoredCredential = {
    platform,
    label,
    credentials: encodeCredentials(credentials),
    verified: false,
    createdAt: new Date().toISOString(),
  };

  await persistAllEncoded([...filtered, entry]);
}

/**
 * Retrieve decoded credential for a platform.
 */
export async function getCredential(platform: string): Promise<StoredCredential | undefined> {
  const all = await loadAllEncoded();
  const found = all.find((c) => c.platform === platform);
  return found ? decodeCredential(found) : undefined;
}

/**
 * List all stored credentials. Credentials are returned decoded for display.
 */
export async function listCredentials(): Promise<StoredCredential[]> {
  const all = await loadAllEncoded();
  for (const entry of all) syncDistributionAccount(entry);
  return all.map(decodeCredential);
}

/**
 * Delete credential for a platform.
 */
export async function deleteCredential(platform: string): Promise<void> {
  const all = await loadAllEncoded();
  await persistAllEncoded(all.filter((c) => c.platform !== platform));
  deleteAccount(`stored-${platform}`);
}

/**
 * Verify credential against the platform adapter. Updates stored verified flag on success.
 */
export async function verifyCredential(
  platform: string,
  credentials: Record<string, string>,
): Promise<boolean> {
  const adapter = getAdapter(platform);
  if (!adapter) return false;

  const dummyAccount: PlatformAccount = {
    id: `verify-${platform}`,
    platform: platform as PlatformId,
    label: '验证',
    credentials,
    verified: false,
  };

  const valid = await adapter.validate(dummyAccount);

  if (valid) {
    const all = await loadAllEncoded();
    const idx = all.findIndex((c) => c.platform === platform);
    if (idx !== -1) {
      all[idx].verified = true;
      await persistAllEncoded(all);
      syncDistributionAccount(all[idx]);
    }
  }

  return valid;
}
