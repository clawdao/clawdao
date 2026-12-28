/** Stage mode — replaces the legacy SceneType union */
export type StageMode = 'chat' | 'live' | 'dev' | 'meeting' | 'focus' | 'custom';

/** Backward-compatible alias for code that still references SceneType */
export type SceneType = StageMode;

/** A single item inside a Scene gallery */
export interface SceneGalleryItem {
  id: string;
  name: string;
  imageUrl?: string;
  filePath?: string;
  isDefault?: boolean;
}

/**
 * Scene — pure visual configuration entity.
 * Persisted in the `scenes` table. Owns background, lighting, and gallery.
 */
export interface Scene {
  id: string;
  name?: string;
  background?: string;
  lighting?: string;
  sceneGallery?: SceneGalleryItem[];
  activeSceneItemId?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Stage — persisted entity, backed by the `stages` table.
 * Holds the current stage mode, active scene reference, employee layout,
 * and timestamps.
 */
export interface StageEntity {
  id: string;
  stageMode?: StageMode;
  activeSceneId?: string;
  employeeIds?: string[];
  employeePositions?: Record<string, { x: number; y: number; scale: number }>;
  createdAt: string;
  updatedAt: string;
}

/**
 * StageRuntimeState — transient, in-memory only (Redux slice).
 * Not persisted to the database.
 */
export interface StageRuntimeState {
  spotlightEmployeeId: string | null;
  pipEmployeeIds: string[];
  subtitles: SubtitleLine[];
  isRecording: boolean;
  isLive: boolean;
  isExpanded: boolean;
}

export interface SubtitleLine {
  id: string;
  employeeId: string;
  employeeName: string;
  text: string;
  timestamp: number;
}

export type TurnState =
  | 'IDLE'
  | 'LISTENING'
  | 'TRANSCRIBING'
  | 'PROCESSING'
  | 'SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR';
