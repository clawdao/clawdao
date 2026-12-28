/**
 * Tests for backfill service (Plan 24 stage 6).
 *
 * We mock projectMeta + manifestSniffer so backfill's batching, timeout,
 * and budget logic can be exercised without touching the filesystem.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./projectMeta', () => ({
  projectMetaExists: vi.fn(),
  writeProjectMeta: vi.fn(),
}));

vi.mock('./manifestSniffer', () => ({
  sniffManifests: vi.fn(),
  buildProjectMeta: vi.fn(),
}));

import { projectMetaExists, writeProjectMeta } from './projectMeta';
import { sniffManifests, buildProjectMeta } from './manifestSniffer';
import { backfillAllProjectMeta } from './backfill';
import type { Project } from '../types';

const mockExists = projectMetaExists as unknown as ReturnType<typeof vi.fn>;
const mockWrite = writeProjectMeta as unknown as ReturnType<typeof vi.fn>;
const mockSniff = sniffManifests as unknown as ReturnType<typeof vi.fn>;
const mockBuild = buildProjectMeta as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockExists.mockReset();
  mockWrite.mockReset();
  mockSniff.mockReset();
  mockBuild.mockReset();
});

function makeProject(id: string, path: string): Project {
  return {
    id,
    name: id,
    description: '',
    path,
    sourceType: 'local',
    tags: [],
    version: '1.0.0',
    createdAt: '2026-07-20T00:00:00Z',
    updatedAt: '2026-07-20T00:00:00Z',
    pinned: false,
    status: 'active',
  };
}

describe('backfillAllProjectMeta', () => {
  it('skips projects whose .clawdao/project.json already exists', async () => {
    mockExists.mockResolvedValue(true);

    const report = await backfillAllProjectMeta([
      makeProject('p1', '/tmp/p1'),
      makeProject('p2', '/tmp/p2'),
    ]);

    expect(report).toEqual({ total: 2, created: 0, skipped: 2, failed: 0 });
    expect(mockSniff).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('creates project.json for missing entries and reports counts', async () => {
    mockExists.mockImplementation(async (p: string) => p.endsWith('existing'));
    mockSniff.mockResolvedValue({
      kind: 'node',
      meta: { version: '1.0.0' },
      rawManifests: [],
    });
    mockBuild.mockImplementation((sniff, overrides) => ({
      schemaVersion: 1,
      description: '',
      tags: [],
      version: sniff.meta.version || '1.0.0',
      kind: sniff.kind,
      sourceManifests: sniff.rawManifests,
      generatedAt: '2026-07-20T00:00:00Z',
      generatorVersion: '1.0.30-pi',
      ...overrides,
    }));
    mockWrite.mockResolvedValue(true);

    const report = await backfillAllProjectMeta([
      makeProject('existing', '/tmp/existing'),
      makeProject('fresh1', '/tmp/fresh1'),
      makeProject('fresh2', '/tmp/fresh2'),
    ]);

    expect(report).toEqual({ total: 3, created: 2, skipped: 1, failed: 0 });
    expect(mockWrite).toHaveBeenCalledTimes(2);
  });

  it('counts failures without aborting the whole batch', async () => {
    mockExists.mockResolvedValue(false);
    mockSniff.mockRejectedValue(new Error('manifest read failed'));
    mockBuild.mockImplementation(() => ({}) as any);
    mockWrite.mockResolvedValue(true);

    const report = await backfillAllProjectMeta([
      makeProject('p1', '/tmp/p1'),
      makeProject('p2', '/tmp/p2'),
    ]);

    expect(report.total).toBe(2);
    expect(report.failed).toBe(2);
    expect(report.created).toBe(0);
  });

  it('ignores archived projects', async () => {
    const archived = { ...makeProject('archived', '/tmp/archived'), status: 'archived' as const };

    const report = await backfillAllProjectMeta([archived]);

    expect(report.total).toBe(0);
    expect(mockExists).not.toHaveBeenCalled();
  });

  it('ignores projects with no path', async () => {
    const noPath = { ...makeProject('noPath', ''), path: '' };

    const report = await backfillAllProjectMeta([noPath]);

    expect(report.total).toBe(0);
    expect(mockExists).not.toHaveBeenCalled();
  });

  it('writeProjectMeta returning false counts as failed', async () => {
    mockExists.mockResolvedValue(false);
    mockSniff.mockResolvedValue({ kind: 'unknown', meta: {}, rawManifests: [] });
    mockBuild.mockReturnValue({} as any);
    mockWrite.mockResolvedValue(false);

    const report = await backfillAllProjectMeta([makeProject('p1', '/tmp/p1')]);

    expect(report.failed).toBe(1);
    expect(report.created).toBe(0);
  });
});