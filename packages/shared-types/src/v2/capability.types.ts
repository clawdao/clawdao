export type CapabilityKind = 'mcp' | 'skill' | 'tool' | 'pipeline' | 'integration';
export type CapabilityOrigin = 'built-in' | 'plugin' | 'marketplace' | 'custom';
export type CapabilityVisibility = 'public' | 'org' | 'private';
export type PermissionLevel = 'basic' | 'advanced' | 'system';

export interface CapabilityDescriptor {
  id: string;
  kind: CapabilityKind;
  origin: CapabilityOrigin;
  namespace: string;
  displayName: string;
  version: string;
  visibility: CapabilityVisibility;
  permissionProfile: PermissionLevel;
  metadata: Record<string, unknown>;

  // Lifecycle hooks
  onActivate?: () => Promise<void>;
  onDeactivate?: () => Promise<void>;
  onUninstall?: () => Promise<void>;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  type: string;
  entry: string;
  permissions: PermissionLevel;
  depends?: string[];
  provides?: string[];
}

export interface CapabilityBinding {
  employeeId: string;
  capabilityId: string;
  config: Record<string, unknown>;
  enabled: boolean;
  boundAt: string;
}
