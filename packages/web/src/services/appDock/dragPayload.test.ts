/**
 * dragPayload.test.ts — Plan fix-01 (v1.0.29) · ADR-039 · W3
 *
 * Verifies the encode / decode round-trip and the strict
 * validation that keeps a malformed payload from being inserted
 * into the chat prompt.
 */
import { describe, expect, test } from 'vitest';
import {
  CLAWDAO_FILE_MIME,
  CLAWDAO_FILE_VERSION,
  decodeDragPayload,
  encodeDragPayload,
  makeDragPayload,
} from './dragPayload';
import type { FsEntry } from '../../store/slices/file.slice';

const fileEntry: FsEntry = {
  name: 'README.md',
  path: 'README.md',
  is_dir: false,
  size: 1024,
  modified_at: '2026-09-10T00:00:00Z',
  extension: 'md',
};

const dirEntry: FsEntry = {
  name: 'docs',
  path: 'docs',
  is_dir: true,
  size: 0,
  modified_at: '2026-09-10T00:00:00Z',
  extension: null,
};

describe('dragPayload', () => {
  test('MIME constant is the documented value', () => {
    expect(CLAWDAO_FILE_MIME).toBe('application/x-clawdao-file');
    expect(CLAWDAO_FILE_VERSION).toBe(1);
  });

  test('makeDragPayload includes scope, rootPath, entry fields', () => {
    const p = makeDragPayload('space', '/Users/me/space', fileEntry);
    expect(p).toEqual({
      version: CLAWDAO_FILE_VERSION,
      source: 'space',
      rootPath: '/Users/me/space',
      path: 'README.md',
      name: 'README.md',
      isDir: false,
    });
  });

  test('makeDragPayload carries isDir=true for directories', () => {
    const p = makeDragPayload('current-app', '/Users/me/app', dirEntry);
    expect(p.isDir).toBe(true);
    expect(p.source).toBe('current-app');
  });

  test('encode → decode round-trips a single payload', () => {
    const encoded = encodeDragPayload([
      makeDragPayload('space', '/A', fileEntry),
    ]);
    const decoded = decodeDragPayload(encoded);
    expect(decoded).toHaveLength(1);
    expect(decoded![0].name).toBe('README.md');
  });

  test('encode always emits an array, even for one entry', () => {
    const encoded = encodeDragPayload([makeDragPayload('space', '/A', fileEntry)]);
    expect(JSON.parse(encoded)).toBeInstanceOf(Array);
  });

  test('decode accepts a multi-entry array', () => {
    const encoded = encodeDragPayload([
      makeDragPayload('space', '/A', fileEntry),
      makeDragPayload('space', '/A', dirEntry),
    ]);
    const decoded = decodeDragPayload(encoded);
    expect(decoded).toHaveLength(2);
    expect(decoded![0].isDir).toBe(false);
    expect(decoded![1].isDir).toBe(true);
  });

  test('decode returns null on bad JSON', () => {
    expect(decodeDragPayload('not json')).toBeNull();
  });

  test('decode returns null on empty / null / undefined', () => {
    expect(decodeDragPayload(null)).toBeNull();
    expect(decodeDragPayload(undefined)).toBeNull();
    expect(decodeDragPayload('')).toBeNull();
  });

  test('decode returns null when payload is not an array', () => {
    expect(decodeDragPayload(JSON.stringify({ version: 1 }))).toBeNull();
  });

  test('decode returns null on version mismatch', () => {
    const bad = JSON.stringify([{ version: 999, source: 'space', rootPath: '/A', path: 'x', name: 'x', isDir: false }]);
    expect(decodeDragPayload(bad)).toBeNull();
  });

  test('decode returns null on source out of enum', () => {
    const bad = JSON.stringify([{ version: 1, source: 'browser', rootPath: '/A', path: 'x', name: 'x', isDir: false }]);
    expect(decodeDragPayload(bad)).toBeNull();
  });

  test('decode returns null on missing required field', () => {
    const noName = JSON.stringify([{ version: 1, source: 'space', rootPath: '/A', path: 'x', isDir: false }]);
    expect(decodeDragPayload(noName)).toBeNull();
    const noPath = JSON.stringify([{ version: 1, source: 'space', rootPath: '/A', name: 'x', isDir: false }]);
    expect(decodeDragPayload(noPath)).toBeNull();
    const noIsDir = JSON.stringify([{ version: 1, source: 'space', rootPath: '/A', path: 'x', name: 'x' }]);
    expect(decodeDragPayload(noIsDir)).toBeNull();
  });

  test('decode returns null on the legacy text/plain+JSON shape (no `version` field)', () => {
    const legacy = JSON.stringify({ targetPath: 'foo', fileName: 'foo', sourceStatus: 'filelist' });
    expect(decodeDragPayload(legacy)).toBeNull();
  });
});
