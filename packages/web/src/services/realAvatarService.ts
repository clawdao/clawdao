/**
 * Real Avatar Service
 * Bridges frontend to Tauri backend for Duix-Avatar integration.
 */

import { invoke } from './tauri';
import type { RealAvatarModel } from './character';

/** Prerequisites check result */
export interface RealAvatarPrerequisites {
  dockerInstalled: boolean;
  dockerRunning: boolean;
  nvidiaGpuAvailable: boolean;
  nvidiaDriverInstalled: boolean;
  duixServiceRunning: boolean;
  duixApiReachable: boolean;
  allReady: boolean;
  details?: Record<string, string>;
}

/** Service status */
export interface RealAvatarServiceStatus {
  state: 'stopped' | 'starting' | 'running' | 'error';
  message?: string;
  port?: number;
}

/** Training input */
export interface RealAvatarTrainInput {
  name: string;
  sourceType: 'photo' | 'video';
  sourceFilePath: string;
}

/** Training result */
export interface RealAvatarTrainResult {
  modelId: string;
  duixModelId: string;
  status: 'success' | 'fail';
  message?: string;
}

/** Synthesis input */
export interface RealAvatarSynthesisInput {
  modelId: string;
  audioFilePath: string;
  text?: string;
}

/** Synthesis result */
export interface RealAvatarSynthesisResult {
  taskCode: string;
  status: 'pending' | 'running' | 'success' | 'fail';
  videoUrl?: string;
  progress?: number;
  message?: string;
}

const SERVICE_NAME = 'duix-avatar';

/**
 * Check if all prerequisites are met for real avatar functionality.
 */
export async function checkRealAvatarPrerequisites(): Promise<RealAvatarPrerequisites> {
  return await invoke<RealAvatarPrerequisites>('get_real_avatar_prerequisites');
}

/**
 * Start the Duix-Avatar Docker service.
 */
export async function startRealAvatarService(): Promise<RealAvatarServiceStatus> {
  return await invoke<RealAvatarServiceStatus>('start_real_avatar_service', { serviceName: SERVICE_NAME });
}

/**
 * Stop the Duix-Avatar Docker service.
 */
export async function stopRealAvatarService(): Promise<RealAvatarServiceStatus> {
  return await invoke<RealAvatarServiceStatus>('stop_real_avatar_service', { serviceName: SERVICE_NAME });
}

/**
 * Get current service status.
 */
export async function getRealAvatarServiceStatus(): Promise<RealAvatarServiceStatus> {
  return await invoke<RealAvatarServiceStatus>('get_real_avatar_service_status', { serviceName: SERVICE_NAME });
}

/**
 * Submit a model training task.
 */
export async function trainRealAvatarModel(input: RealAvatarTrainInput): Promise<RealAvatarTrainResult> {
  return await invoke<RealAvatarTrainResult>('train_real_avatar_model', { input });
}

/**
 * Submit a video synthesis task.
 */
export async function synthesizeRealAvatarVideo(input: RealAvatarSynthesisInput): Promise<RealAvatarSynthesisResult> {
  return await invoke<RealAvatarSynthesisResult>('synthesize_real_avatar_video', { input });
}

/**
 * Query synthesis task progress.
 */
export async function querySynthesisProgress(taskCode: string): Promise<RealAvatarSynthesisResult> {
  return await invoke<RealAvatarSynthesisResult>('query_real_avatar_synthesis', { taskCode });
}

/**
 * List all real avatar models from local database.
 */
export async function listRealAvatarModels(): Promise<RealAvatarModel[]> {
  return await invoke<RealAvatarModel[]>('db_list_real_avatar_models');
}

/**
 * Save a real avatar model to local database.
 */
export async function saveRealAvatarModel(model: RealAvatarModel): Promise<void> {
  await invoke('db_save_real_avatar_model', { model });
}

/**
 * Delete a real avatar model from local database.
 */
export async function deleteRealAvatarModel(modelId: string): Promise<void> {
  await invoke('db_delete_real_avatar_model', { modelId });
}

/**
 * Get a real avatar model by ID.
 */
export async function getRealAvatarModel(modelId: string): Promise<RealAvatarModel | null> {
  return await invoke<RealAvatarModel | null>('db_get_real_avatar_model', { modelId });
}
