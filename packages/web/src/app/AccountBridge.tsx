// AccountBridge.tsx - Account/觉知岛 integration
// Extracted from App.tsx

import { useState, useEffect } from 'react';
import { invoke } from '../services/tauri';
import { accountBridgeService } from '../services/accountBridge';
import { checkForAppUpdate } from '../services/appUpdate';

export interface UseAccountBridgeResult {
  accountSession: unknown | null;
  setAccountSession: (session: unknown | null) => void;
  updateInfo: unknown | null;
  latestVersion: string | null;
  checkForUpdate: () => Promise<void>;
}

export function useAccountBridge(
  onSessionChange?: (session: unknown | null) => void
): UseAccountBridgeResult {
  const [accountSession, setAccountSession] = useState<unknown | null>(null);
  const [updateInfo, setUpdateInfo] = useState<unknown | null>(null);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);

  // Load account session on mount
  useEffect(() => {
    accountBridgeService.getSession().then((session) => {
      setAccountSession(session);
      onSessionChange?.(session);
    }).catch(() => {
      setAccountSession(null);
      onSessionChange?.(null);
    });
  }, []);

  // Check for updates (kept for backward compatibility — main flow
  // lives in App.tsx via the Tauri updater state machine).
  const checkForUpdate = async () => {
    try {
      const info = await checkForAppUpdate();
      setUpdateInfo(info);
      if (info?.available && info.version) {
        setLatestVersion(info.version);
      } else {
        setLatestVersion(null);
      }
    } catch (e) {
      console.error('[Update] Check failed:', e);
    }
  };

  return {
    accountSession,
    setAccountSession,
    updateInfo,
    latestVersion,
    checkForUpdate,
  };
}