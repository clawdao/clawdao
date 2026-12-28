import { describe, it, expect, vi, beforeEach } from 'vitest';
import { modelRunner, type ModelDescriptor } from './modelRunner';

// ── Mocks ──

const mockInvoke = vi.fn();

vi.mock('./tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Shared mutable state for store mocks
let mockAigcState: Record<string, unknown> = { packages: [], instances: [] };

let storeListeners: Array<() => void> = [];
vi.mock('../store', () => ({
  store: {
    getState: () => ({ aigc: mockAigcState }),
    subscribe: (fn: () => void) => {
      storeListeners.push(fn);
      return () => {
        storeListeners = storeListeners.filter((f) => f !== fn);
      };
    },
  },
}));

// ── Helpers ──

function makeTtsDescriptor(overrides?: Partial<ModelDescriptor>): ModelDescriptor {
  return {
    id: 'tts-model-1',
    name: 'Test TTS Model',
    capabilities: [{ type: 'tts', endpoints: { synthesize: '/tts', clone: '/voice_clone' } }],
    modelType: 'local',
    runtimeMode: 'persistent-http',
    ...overrides,
  };
}

// ── Tests ──

describe('ModelRunner', () => {
  beforeEach(() => {
    modelRunner.destroy();
    mockInvoke.mockReset();
    mockAigcState = { packages: [], instances: [] };
    storeListeners = [];
  });

  describe('registerModel / findModel', () => {
    it('should find a model by capability after registration', () => {
      modelRunner.registerModel(makeTtsDescriptor());
      const found = modelRunner.findModel('tts');
      expect(found).not.toBeNull();
      expect(found!.id).toBe('tts-model-1');
    });

    it('should return null for unregistered capability', () => {
      const found = modelRunner.findModel('videoGen');
      expect(found).toBeNull();
    });

    it('should handle multiple models with same capability', () => {
      modelRunner.registerModel(makeTtsDescriptor({ id: 'tts-1' }));
      modelRunner.registerModel(makeTtsDescriptor({ id: 'tts-2' }));
      const found = modelRunner.findModel('tts');
      expect(found).not.toBeNull();
      expect(found!.id).toBe('tts-1');
    });

    it('should update descriptor on re-registration', () => {
      modelRunner.registerModel(makeTtsDescriptor({ gpuMemory: 1024 }));
      modelRunner.registerModel(makeTtsDescriptor({ id: 'tts-model-1', gpuMemory: 2048 }));
      const cap = modelRunner.findModel('tts');
      expect(cap!.gpuMemory).toBe(2048);
    });
  });

  describe('onStatusChange', () => {
    it('should notify listeners on model start failure', async () => {
      // Set up store state with a matching package so start() reaches invoke
      mockAigcState = {
        packages: [{ id: 'tts-model-1', name: 'Test TTS Model', path: '', version: '1.0', title: '', description: '', functions: ['soundTTS'], config: {} }],
        instances: [],
      };
      modelRunner.syncFromStore(); // also register via store sync
      modelRunner.registerModel(makeTtsDescriptor());
      const listener = vi.fn();
      modelRunner.onStatusChange(listener);

      mockInvoke.mockRejectedValueOnce(new Error('not installed'));

      await expect(modelRunner.start('tts-model-1')).rejects.toThrow();

      expect(listener).toHaveBeenCalledWith('tts-model-1', 'starting');
      expect(listener).toHaveBeenCalledWith('tts-model-1', 'error');
    });

    it('should return unsubscribe function', () => {
      const listener = vi.fn();
      const unsubscribe = modelRunner.onStatusChange(listener);
      unsubscribe();
      modelRunner.destroy();
      expect(storeListeners.length).toBe(0);
    });
  });

  describe('status', () => {
    it('should return idle for nonexistent model', () => {
      const result = modelRunner.status('nonexistent');
      expect(result).toBeDefined();
      expect((result as { status: string }).status).toBe('idle');
    });
  });

  describe('syncFromStore', () => {
    it('should register models from aigcSlice packages', () => {
      mockAigcState = {
        packages: [
          { id: 'pkg-tts', name: 'TTS Model', functions: ['soundTTS'], config: { settings: [] } },
          { id: 'pkg-asr', name: 'ASR Model', functions: ['asr'], config: { settings: [] } },
        ],
        instances: [],
      };

      modelRunner.syncFromStore();

      expect(modelRunner.findModel('tts')).not.toBeNull();
      expect(modelRunner.findModel('asr')).not.toBeNull();
      expect(modelRunner.findModel('videoGen')).toBeNull();
    });
  });
});
