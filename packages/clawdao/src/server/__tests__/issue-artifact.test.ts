import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { collectFixArtifact, createDraftMr } from '../issue-agent/artifact';

let tmpHome: string;
let savedHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-artifact-'));
  savedHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

function gitStub(map: (args: string[]) => string) {
  return async (args: string[]) => ({ stdout: map(args), stderr: '', code: 0 });
}

describe('fix artifact', () => {
  test('collects changed files/diff and writes a 0600 patch', async () => {
    const calls: string[][] = [];
    const git = async (args: string[]) => {
      calls.push(args);
      const key = args.join(' ');
      if (key === 'status --porcelain') return { stdout: ' M src/a.ts\n?? src/new.ts\n', stderr: '', code: 0 };
      if (key === 'rev-parse HEAD') return { stdout: 'abc123\n', stderr: '', code: 0 };
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'dev\n', stderr: '', code: 0 };
      if (key === 'diff HEAD --stat') return { stdout: ' src/a.ts | 1 +\n', stderr: '', code: 0 };
      if (key === 'diff HEAD') return { stdout: 'diff --git a/src/a.ts b/src/a.ts\n', stderr: '', code: 0 };
      return { stdout: '', stderr: '', code: 0 };
    };
    const artifact = await collectFixArtifact({ repoPath: '/repo', publicNo: 'CL-1', git });
    expect(artifact?.changedFiles).toEqual([ 'src/a.ts', 'src/new.ts' ]);
    expect(artifact?.branch).toBe('dev');
    expect(artifact?.head).toBe('abc123');
    expect(readFileSync(artifact!.patchPath, 'utf-8')).toContain('diff --git');
    expect(calls.some(c => c.join(' ') === 'diff HEAD')).toBe(true);
  });

  test('returns null when the repo is clean', async () => {
    const git = gitStub(args => (args.join(' ') === 'status --porcelain' ? '' : ''));
    expect(await collectFixArtifact({ repoPath: '/repo', publicNo: 'CL-1', git })).toBeNull();
  });
});

describe('draft MR', () => {
  test('is disabled unless explicitly enabled', async () => {
    let called = false;
    const git = async () => { called = true; return { stdout: '', stderr: '', code: 0 }; };
    const result = await createDraftMr({
      repoPath: '/repo', publicNo: 'CL-1', title: 'x', description: 'y',
      git, env: {}, fetchImpl: (async () => { throw new Error('should not fetch'); }) as any,
    });
    expect(result).toBeNull();
    expect(called).toBe(false);
  });

  test('creates branch/commit/push and a Draft MR when enabled', async () => {
    const calls: string[][] = [];
    const git = async (args: string[]) => {
      calls.push(args);
      if (args.join(' ') === 'status --porcelain') return { stdout: ' M src/a.ts\n', stderr: '', code: 0 };
      return { stdout: '', stderr: '', code: 0 };
    };
    let request: any = null;
    const fetchImpl = (async (url: string, init: any) => {
      request = { url, init, body: JSON.parse(init.body) };
      return { ok: true, status: 201, json: async () => ({ web_url: 'https://git/mr/1', iid: 1 }) } as any;
    }) as any;
    const mr = await createDraftMr({
      repoPath: '/repo', publicNo: 'CL-1', title: 'CL-1 bug', description: 'fixed',
      git, fetchImpl,
      env: {
        CLAWDAO_ISSUE_DRAFT_PR: '1',
        CLAWDAO_ISSUE_GITLAB_TOKEN: 't',
        CLAWDAO_ISSUE_GITLAB_PROJECT: 'ai/clawdao',
      },
    });
    expect(mr?.webUrl).toBe('https://git/mr/1');
    expect(calls.some(c => c[0] === 'checkout' && c[1] === '-B')).toBe(true);
    expect(calls.some(c => c[0] === 'push')).toBe(true);
    expect(request.body.title.startsWith('Draft:')).toBe(true);
    expect(request.body.source_branch.startsWith('issue/CL-1-')).toBe(true);
  });
});
