import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { collectFixArtifact, createDraftMr } from '../issue-agent/artifact';

let tmp: string;
let repo: string;
let bare: string;

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'clawdao-artifact-git-'));
  repo = join(tmp, 'repo');
  bare = join(tmp, 'remote.git');
  execFileSync('git', [ 'init', '--bare', bare ]);
  execFileSync('git', [ 'init', repo ]);
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', bare);
  process.env.CLAWDAO_CONFIG_HOME = join(tmp, 'config');
});

afterEach(() => {
  delete process.env.CLAWDAO_CONFIG_HOME;
  rmSync(tmp, { recursive: true, force: true });
});

describe('artifact with real git', () => {
  test('collects a real diff and writes a patch', async () => {
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    const artifact = await collectFixArtifact({ repoPath: repo, publicNo: 'CL-9' });
    expect(artifact?.changedFiles).toContain('a.txt');
    expect(artifact?.patch).toContain('-one');
    expect(artifact?.patch).toContain('+two');
  });

  test('draft MR creates branch/commit and pushes to a real remote', async () => {
    writeFileSync(join(repo, 'a.txt'), 'three\n');
    let request: any = null;
    const fetchImpl = (async (url: string, init: any) => {
      request = { url, body: JSON.parse(init.body) };
      return { ok: true, status: 201, json: async () => ({ web_url: 'https://git/mr/9', iid: 9 }) } as any;
    }) as any;
    const mr = await createDraftMr({
      repoPath: repo,
      publicNo: 'CL-9',
      title: 'CL-9 fix',
      description: 'fixed',
      fetchImpl,
      env: {
        CLAWDAO_ISSUE_DRAFT_PR: '1',
        CLAWDAO_ISSUE_GITLAB_TOKEN: 't',
        CLAWDAO_ISSUE_GITLAB_PROJECT: 'ai/clawdao',
        CLAWDAO_ISSUE_GITLAB_API: 'https://git.test/api/v4',
      },
    });
    expect(mr?.webUrl).toBe('https://git/mr/9');
    expect(request.body.source_branch.startsWith('issue/CL-9-')).toBe(true);
    const branches = git(bare, 'branch', '--list').toString();
    expect(branches).toContain('issue/CL-9-');
  });
});
